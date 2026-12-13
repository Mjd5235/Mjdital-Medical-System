// ============================================================================
// app/(reception)/reception/appointments/actions.ts
// Clinic Appointments & Shift Schedule: server actions & queries (Mjdital Reception Portal)
//
// Conventions (same as app/(reception)/reception/dashboard/actions.ts):
//  - Every query is scoped by organizationId AND `clinicId IN (tenant clinics)` so the tenant
//    middleware used on Doctor / Appointment / Patient / Shift stays happy.
//  - Invoices are never queried at the top level (tenant guard on Invoice demands a clinicId):
//    the "paid" flag of an appointment is read through `appointment._count.invoices`.
//  - NPHIES goes through the unified service in `@/lib/nphies` (`nphies.checkEligibility`);
//    `NPHIES_MODE` selects the simulator / production adapter.
//  - ZATCA: VAT is decided on the server only. Saudi citizens (identityType NATIONAL_ID) are exempt
//    (0%), residents pay 15% on the PATIENT'S OWN SHARE only. Real invoices are issued at check-in
//    (Front Desk -> Check-In & Payment Settlement); the numbers here are an ESTIMATE.
//
// Coverage rules applied to a booking estimate (see the "REQUIRED IN OTHER MODULES" block of
// schema.prisma):
//   - no payer                                   -> cash
//   - payer inactive / contract lapsed           -> cash
//     (autoSuspendOnExpiry AND contractExpiryDate < today in the center timezone)
//   - class inactive                             -> cash
//   - class.rulesConfigured = false              -> cash (the co-pay was never reviewed: NOT 0%)
//   - clinic excluded for the class              -> cash (coverage "EXCLUDED")
//   - patient.eligibilityStatus ACTIVE_NOT_COVERED / NO_ACTIVE_INSURANCE -> cash
//   - NPHIES benefit period ended                -> cash
//   - class.preApprovalConsultation + no approval code -> insured, coverage "PRE_AUTH_PENDING"
//   - otherwise insured with the class co-pay (falls back to the co-pay stored on the patient file)
//   "Verify with NPHIES" runs a LIVE discovery check through @/lib/nphies for the open quote.
//
// Route wrapper (app/(reception)/reception/appointments/page.tsx):
//   import { getLocale } from "@/lib/i18n/get-locale";
//   import Appointments from "./appointments";
//   export default async function ReceptionAppointmentsPage() {
//       const locale = await getLocale();
//       return <Appointments initialLocale={locale} />;
//   }
// ============================================================================
"use server";

import { revalidatePath } from "next/cache";
import {
    AppointmentStatus,
    AppointmentVisitType,
    AuditActionType,
    PatientEligibilityStatus,
    Prisma,
    ZatcaResponseStatus,
} from "@prisma/client";
import type { DoctorPresence, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requirePortalSession } from "@/lib/auth/guard";
import { getSession } from "@/lib/auth/session";
import {
    NphiesConfigurationError,
    nphies,
    type EligibilityCheckRequest,
    type NphiesMode,
    type PortalIdentityType,
} from "@/lib/nphies";

/* -------------------------------------------------------------------------- */
/* Constants (module-private: "use server" files may only export async fns)   */
/* -------------------------------------------------------------------------- */

const PORTAL = "reception" as const;
const DEFAULT_TIMEZONE = "Asia/Riyadh";
const PATIENT_SEARCH_LIMIT = 8;
const MAX_BOOKING_DAYS_AHEAD = 60;
const MAX_VIEW_DAYS_AHEAD = 180;
const MAX_VIEW_DAYS_BACK = 365;
const SCHEDULE_ROW_CAP = 1000;
const REVALIDATE_PATHS = ["/reception", "/reception/billing", "/reception/appointments"] as const;

/** ZATCA standard VAT rate applied to the patient's payable share of non-Saudi patients. */
const VAT_RATE_STANDARD = 15;

const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Status moves the front desk is allowed to make. Check-in (`-> WAITING`) and "In Clinic"
 * (`-> IN_PROGRESS`) are payment-gated below. Completing a consultation is clinical (ADMIN / DOCTOR).
 */
const FRONT_DESK_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
    SCHEDULED: ["CONFIRMED", "WAITING", "IN_PROGRESS", "CANCELLED", "NO_SHOW"],
    CONFIRMED: ["WAITING", "IN_PROGRESS", "CANCELLED", "NO_SHOW"],
    WAITING: ["IN_PROGRESS", "CANCELLED", "NO_SHOW"],
    IN_PROGRESS: [],
    COMPLETED: [],
    CANCELLED: [],
    NO_SHOW: [],
};

const CLINICAL_ROLES: readonly UserRole[] = ["ADMIN", "DOCTOR"];

function isClinicalRole(role: UserRole | null): boolean {
    return role !== null && CLINICAL_ROLES.includes(role);
}

function allowedNextFor(status: AppointmentStatus, role: UserRole | null): AppointmentStatus[] {
    if (status === AppointmentStatus.IN_PROGRESS) {
        return isClinicalRole(role) ? [AppointmentStatus.COMPLETED] : [];
    }

    return [...FRONT_DESK_TRANSITIONS[status]];
}

/** Cancelled / no-show visits free the slot. */
const INACTIVE_STATUSES: AppointmentStatus[] = ["CANCELLED", "NO_SHOW"];
/** Visits still awaiting arrival: the only ones that can be rescheduled. */
const RESCHEDULABLE_STATUSES: AppointmentStatus[] = ["SCHEDULED", "CONFIRMED"];

/**
 * A "settled" invoice counts as payment for the visit: either a legacy invoice with no ZATCA
 * transmission or one whose transmission was reported / cleared.
 */
const SETTLED_INVOICE_FILTER = {
    OR: [
        { zatcaTransmissions: { none: {} } },
        {
            zatcaTransmissions: {
                some: {
                    status: {
                        in: [ZatcaResponseStatus.REPORTED, ZatcaResponseStatus.CLEARED],
                    },
                },
            },
        },
    ],
} satisfies Prisma.InvoiceWhereInput;

/* -------------------------------------------------------------------------- */
/* Public types                                                               */
/* -------------------------------------------------------------------------- */

export interface AppointmentsActionResult<T> {
    success: boolean;
    data?: T;
    error?: string;
    code?: string;
}

export type VisitTypeValue = "NEW_CONSULTATION" | "FOLLOW_UP";

export type CoverageState =
    | "CASH"
    | "ELIGIBLE"
    | "PRE_AUTH_PENDING"
    | "NOT_VERIFIED"
    | "EXCLUDED";

export type CoverageReasonCode =
    | "NO_INSURANCE"
    | "PROVIDER_INACTIVE"
    | "CONTRACT_EXPIRED"
    | "POLICY_MISSING"
    | "POLICY_INACTIVE"
    | "RULES_NOT_CONFIGURED"
    | "CLINIC_EXCLUDED"
    | "MISSING_MEMBER_ID"
    | "BENEFIT_ENDED"
    | "NPHIES_NOT_COVERED"
    | "NPHIES_NO_ACTIVE"
    | "NPHIES_INELIGIBLE"
    | "NPHIES_PENDING"
    | "NOT_VERIFIED"
    | "PRE_APPROVAL_REQUIRED";

export interface CopayRule {
    type: "PERCENTAGE" | "FIXED_AMOUNT";
    value: number;
    cap: number | null;
}

export interface PatientCoverageInfo {
    coverage: CoverageState;
    billingMode: "CASH" | "INSURED";
    /** True when the patient has a payer but the booking is billed as cash. */
    convertedToCash: boolean;
    reasonCode: CoverageReasonCode | null;
    copay: CopayRule | null;
    payerNameEn: string | null;
    payerNameAr: string | null;
    policyName: string | null;
    networkCode: string | null;
    preApprovalRequired: boolean;
}

export interface PatientSummary {
    id: string;
    fileNumber: string;
    nationalIdMasked: string;
    fullNameEn: string;
    fullNameAr: string;
    phone: string | null;
    identityType: "NATIONAL_ID" | "IQAMA";
    /** Saudi citizen: ZATCA medical VAT exemption (0%). */
    isSaudi: boolean;
    vatRate: number;
    coverage: PatientCoverageInfo;
}

export interface ScheduleClinic {
    id: string;
    nameEn: string;
    nameAr: string;
}

export interface ScheduleShiftWindow {
    shiftId: string;
    serviceId: string;
    serviceNameEn: string;
    serviceNameAr: string;
    startMinute: number;
    endMinute: number;
    slotDurationMinutes: number;
}

export interface ScheduleDoctor {
    id: string;
    clinicId: string;
    fullNameEn: string;
    fullNameAr: string;
    specialtyEn: string;
    specialtyAr: string;
    presence: DoctorPresence;
    consultationFee: number;
    hasActiveShifts: boolean;
    /** Shift windows that apply to the requested date (weekday match), sorted by start. */
    shifts: ScheduleShiftWindow[];
}

export interface ScheduleAppointment {
    id: string;
    clinicId: string;
    doctorId: string;
    status: AppointmentStatus;
    visitType: VisitTypeValue;
    scheduledAt: string;
    /** Minutes after local midnight in the center timezone. */
    startMinute: number;
    isLocked: boolean;
    /** A settled (reported) ZATCA invoice exists: the visit is paid. */
    paid: boolean;
    chiefComplaint: string | null;
    patient: PatientSummary;
}

export interface ScheduleSnapshot {
    /** YYYY-MM-DD shown. */
    date: string;
    /** Today in the center timezone. */
    today: string;
    timezone: string;
    /** Current minute of day in the center timezone. */
    nowMinute: number;
    generatedAt: string;
    /** The signed-in staff member may complete consultations (ADMIN / DOCTOR). */
    canComplete: boolean;
    clinics: ScheduleClinic[];
    doctors: ScheduleDoctor[];
    appointments: ScheduleAppointment[];
}

export interface PatientSearchRow extends PatientSummary { }

export interface SlotOption {
    shiftId: string;
    serviceId: string;
    serviceNameEn: string;
    serviceNameAr: string;
    startMinute: number;
    startIso: string;
    durationMinutes: number;
}

export interface AvailableSlotsData {
    date: string;
    slots: SlotOption[];
}

export interface LiveEligibilityCheck {
    status: "ELIGIBLE" | "PRE_AUTH_PENDING" | "PARTIAL" | "INELIGIBLE" | "ERROR";
    referenceNumber: string | null;
    mode: NphiesMode | null;
    checkedAt: string;
    messageEn: string | null;
    messageAr: string | null;
}

export interface BookingQuote {
    patientId: string;
    doctorId: string;
    clinicId: string;
    currency: "SAR";
    consultationFee: number;
    feeConfigured: boolean;
    billingMode: "CASH" | "INSURED";
    coverage: CoverageState;
    convertedToCash: boolean;
    reasonCode: CoverageReasonCode | null;
    payerNameEn: string | null;
    payerNameAr: string | null;
    policyName: string | null;
    networkCode: string | null;
    copay: CopayRule | null;
    isSaudi: boolean;
    insuranceShare: number;
    patientShare: number;
    vatRate: number;
    vatAmount: number;
    /** Estimated patient payable at check-in (patient share + VAT). */
    totalDue: number;
    preApprovalRequired: boolean;
    liveCheck: LiveEligibilityCheck | null;
}

export interface CreateAppointmentInput {
    patientId: string;
    doctorId: string;
    shiftId: string;
    /** YYYY-MM-DD in the organization's timezone. */
    date: string;
    startMinute: number;
    visitType?: VisitTypeValue;
    reason?: string;
}

export interface RescheduleAppointmentInput {
    appointmentId: string;
    shiftId: string;
    date: string;
    startMinute: number;
}

export interface UpdateAppointmentStatusInput {
    appointmentId: string;
    status: AppointmentStatus;
}

export interface AppointmentStatusData {
    id: string;
    status: AppointmentStatus;
    scheduledAt: string;
}

/* -------------------------------------------------------------------------- */
/* Infrastructure helpers                                                     */
/* -------------------------------------------------------------------------- */

class ActionFailure extends Error {
    readonly code: string;

    constructor(message: string, code: string) {
        super(message);
        this.name = "ActionFailure";
        this.code = code;
    }
}

interface Ctx {
    organizationId: string;
    userId: string | null;
    timezone: string;
    clinicIds: string[];
}

type PortalSession = Awaited<ReturnType<typeof requirePortalSession>>;

function invalid<T>(error: string, code = "INVALID_INPUT"): AppointmentsActionResult<T> {
    return { success: false, error, code };
}

function cleanText(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

function validUuid(value: string): boolean {
    return UUID_PATTERN.test(value);
}

function isNextRedirect(error: unknown): boolean {
    const digest = (error as { digest?: unknown } | null)?.digest;

    return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

function actorIdOf(...sources: unknown[]): string | null {
    for (const source of sources) {
        const candidate = source as { userId?: unknown; id?: unknown; sub?: unknown } | null;

        for (const value of [candidate?.userId, candidate?.sub, candidate?.id]) {
            if (typeof value === "string" && validUuid(value)) return value;
        }
    }

    return null;
}

function failure<T>(action: string, error: unknown): AppointmentsActionResult<T> {
    if (error instanceof ActionFailure) {
        return invalid(error.message, error.code);
    }

    if (error instanceof NphiesConfigurationError) {
        console.error(`[${action}]`, error);

        return invalid(
            "NPHIES is not configured correctly for this center. Contact your administrator.",
            "NPHIES_CONFIGURATION",
        );
    }

    console.error(`[${action}]`, error);

    if (error instanceof Prisma.PrismaClientKnownRequestError) {
        switch (error.code) {
            case "P2002":
                return invalid("This record already exists.", "DUPLICATE_RECORD");
            case "P2003":
                return invalid(
                    "A selected patient, doctor or clinic is no longer available.",
                    "INVALID_RELATION",
                );
            case "P2025":
                return invalid(
                    "The requested record could not be found. Refresh and try again.",
                    "RECORD_NOT_FOUND",
                );
            case "P2034":
                return invalid("The schedule changed while saving. Please try again.", "CONFLICT");
        }
    }

    return invalid("The operation could not be completed. Please try again.", "DATABASE_ERROR");
}

async function loadTenant(
    organizationId: string,
): Promise<{ timezone: string; clinicIds: string[] } | null> {
    const [organization, clinics] = await Promise.all([
        prisma.organization.findUnique({
            where: { id: organizationId },
            select: { timezone: true, isActive: true },
        }),
        prisma.clinic.findMany({
            where: { organizationId },
            select: { id: true },
        }),
    ]);

    if (!organization || !organization.isActive) return null;

    return {
        timezone: safeTimeZone(organization.timezone),
        clinicIds: clinics.map((clinic) => clinic.id),
    };
}

/** Authenticates the reception session and runs the handler with a tenant context. */
async function withSession<T>(
    action: string,
    handler: (ctx: Ctx) => Promise<AppointmentsActionResult<T>>,
): Promise<AppointmentsActionResult<T>> {
    let ctx: Ctx;

    try {
        const cookieSession = await getSession();

        if (!cookieSession?.organizationId) {
            // Redirects to the login page when the session is gone.
            await requirePortalSession(PORTAL);

            return invalid("Your session has expired. Sign in and try again.", "UNAUTHORIZED");
        }

        const [session, tenant]: [PortalSession, Awaited<ReturnType<typeof loadTenant>>] =
            await Promise.all([
                requirePortalSession(PORTAL),
                loadTenant(cookieSession.organizationId),
            ]);

        if (!tenant || session.organizationId !== cookieSession.organizationId) {
            return invalid("Your session has expired. Sign in and try again.", "UNAUTHORIZED");
        }

        ctx = {
            organizationId: session.organizationId,
            userId: actorIdOf(session, cookieSession),
            timezone: tenant.timezone,
            clinicIds: tenant.clinicIds,
        };
    } catch (error) {
        if (isNextRedirect(error)) throw error;

        console.error(`[${action}] authorization failed`, error);

        return invalid("Your session has expired. Sign in and try again.", "UNAUTHORIZED");
    }

    try {
        return await handler(ctx);
    } catch (error) {
        if (isNextRedirect(error)) throw error;

        return failure<T>(action, error);
    }
}

/** Role of the signed-in staff member (tenant-scoped lookup); null when it cannot be resolved. */
async function loadActorRole(ctx: Ctx): Promise<UserRole | null> {
    if (!ctx.userId) return null;

    try {
        const user = await prisma.user.findFirst({
            where: { id: ctx.userId, organizationId: ctx.organizationId, isActive: true },
            select: { role: true },
        });

        return user?.role ?? null;
    } catch (error) {
        console.error("[loadActorRole]", error);

        return null;
    }
}

async function writeAudit(
    ctx: Ctx,
    input: {
        actionType: AuditActionType;
        targetTable: string;
        recordId: string;
        clinicId?: string | null;
        metadata?: Prisma.InputJsonObject;
    },
): Promise<void> {
    if (!ctx.userId) return;

    try {
        await prisma.auditLog.create({
            data: {
                organizationId: ctx.organizationId,
                clinicId: input.clinicId ?? null,
                userId: ctx.userId,
                actionType: input.actionType,
                targetTable: input.targetTable,
                recordId: input.recordId,
                metadata: input.metadata,
            },
        });
    } catch (error) {
        console.error("[appointments audit]", error);
    }
}

function revalidateAppointments(): void {
    for (const path of REVALIDATE_PATHS) {
        try {
            revalidatePath(path);
        } catch {
            // Best-effort: the client always re-reads through server actions.
        }
    }
}

async function withSerializableRetry<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await run();
        } catch (error) {
            if (
                attempt < 3 &&
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === "P2034"
            ) {
                continue;
            }

            throw error;
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Time helpers (all wall-clock math happens in the organization timezone)    */
/* -------------------------------------------------------------------------- */

function safeTimeZone(value: string | null | undefined): string {
    const candidate = value && value.trim() ? value.trim() : DEFAULT_TIMEZONE;

    try {
        new Intl.DateTimeFormat("en-US", { timeZone: candidate });

        return candidate;
    } catch {
        return DEFAULT_TIMEZONE;
    }
}

function zonedParts(date: Date, timeZone: string) {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
    }).formatToParts(date);

    const read = (type: Intl.DateTimeFormatPartTypes): number =>
        Number(parts.find((part) => part.type === type)?.value ?? 0);

    return {
        year: read("year"),
        month: read("month"),
        day: read("day"),
        hour: read("hour") % 24,
        minute: read("minute"),
        second: read("second"),
    };
}

function tzOffsetMs(date: Date, timeZone: string): number {
    const p = zonedParts(date, timeZone);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);

    return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Converts a wall-clock time in `timeZone` (minutes after local midnight) to a UTC instant. */
function wallTimeToUtc(
    year: number,
    month: number,
    day: number,
    minutes: number,
    timeZone: string,
): Date {
    const guess = Date.UTC(year, month - 1, day, 0, minutes);
    const firstOffset = tzOffsetMs(new Date(guess), timeZone);
    let result = guess - firstOffset;
    const secondOffset = tzOffsetMs(new Date(result), timeZone);

    if (secondOffset !== firstOffset) result = guess - secondOffset;

    return new Date(result);
}

function pad2(value: number): string {
    return String(value).padStart(2, "0");
}

function zonedDateString(date: Date, timeZone: string): string {
    const p = zonedParts(date, timeZone);

    return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

function zonedMinuteOfDay(date: Date, timeZone: string): number {
    const p = zonedParts(date, timeZone);

    return p.hour * 60 + p.minute;
}

function parseDateString(value: string): { y: number; m: number; d: number } | null {
    if (!DATE_PATTERN.test(value)) return null;

    const [yearText, monthText, dayText] = value.split("-");
    const y = Number(yearText);
    const m = Number(monthText);
    const d = Number(dayText);
    const check = new Date(Date.UTC(y, m - 1, d));

    if (
        check.getUTCFullYear() !== y ||
        check.getUTCMonth() !== m - 1 ||
        check.getUTCDate() !== d
    ) {
        return null;
    }

    return { y, m, d };
}

function addDaysToDateString(value: string, days: number): string {
    const parsed = parseDateString(value);

    if (!parsed) return value;

    return new Date(Date.UTC(parsed.y, parsed.m - 1, parsed.d + days)).toISOString().slice(0, 10);
}

function dayRange(
    parsed: { y: number; m: number; d: number },
    timeZone: string,
): { start: Date; end: Date } {
    return {
        start: wallTimeToUtc(parsed.y, parsed.m, parsed.d, 0, timeZone),
        end: wallTimeToUtc(parsed.y, parsed.m, parsed.d + 1, 0, timeZone),
    };
}

function maskNationalId(value: string): string {
    const id = value.trim();

    return id.length >= 8 ? `${id.slice(0, 4)}****${id.slice(-2)}` : id;
}

/* -------------------------------------------------------------------------- */
/* Money (integer halalas) + coverage evaluation                              */
/* -------------------------------------------------------------------------- */

function toCents(value: Prisma.Decimal | number | string): number {
    return Math.round(Number(value.toString()) * 100);
}

function fromCents(cents: number): number {
    return cents / 100;
}

function patientShareCents(feeC: number, copay: CopayRule): number {
    const raw =
        copay.type === "PERCENTAGE"
            ? Math.round((feeC * Math.min(100, Math.max(0, copay.value))) / 100)
            : toCents(copay.value);

    const capped = copay.cap !== null ? Math.min(raw, toCents(copay.cap)) : raw;

    return Math.max(0, Math.min(feeC, capped));
}

function computeAmounts(
    feeC: number,
    billingMode: "CASH" | "INSURED",
    copay: CopayRule | null,
    isSaudi: boolean,
) {
    const patientC =
        billingMode === "INSURED" && copay !== null ? patientShareCents(feeC, copay) : feeC;
    const insuranceC = feeC - patientC;
    // ZATCA: Saudi citizens are exempt (0%); residents pay 15% on their own share only.
    const vatRate = isSaudi ? 0 : VAT_RATE_STANDARD;
    const vatC = Math.round((patientC * vatRate) / 100);

    return { insuranceC, patientC, vatC, totalC: patientC + vatC, vatRate };
}

const bookingPatientSelect = {
    id: true,
    clinicId: true,
    fileNumber: true,
    nationalId: true,
    identityType: true,
    fullNameEn: true,
    fullNameAr: true,
    phone: true,
    insuranceProviderId: true,
    insuranceMemberId: true,
    insuranceApprovalCode: true,
    copayPercentage: true,
    copayFixedCap: true,
    eligibilityStatus: true,
    eligibilityNetworkCode: true,
    eligibilityBenefitEnd: true,
    insuranceProvider: {
        select: {
            nameEn: true,
            nameAr: true,
            nphiesPayerId: true,
            isActive: true,
            contractExpiryDate: true,
            autoSuspendOnExpiry: true,
        },
    },
    insurancePolicy: {
        select: {
            nameEn: true,
            nameAr: true,
            policyNumber: true,
            networkName: true,
            rulesConfigured: true,
            copayType: true,
            copayValue: true,
            maxPatientShare: true,
            isActive: true,
            preApprovalConsultation: true,
            excludedClinics: { select: { clinicId: true } },
        },
    },
} satisfies Prisma.PatientSelect;

type BookingPatient = Prisma.PatientGetPayload<{ select: typeof bookingPatientSelect }>;

function toIsoDate(value: Date): string {
    return value.toISOString().slice(0, 10);
}

/**
 * Local (database-only) coverage evaluation: the center's contract rules + the saved NPHIES
 * snapshot of the patient. `clinicId = null` skips the clinic-exclusion rule (patient search).
 */
function evaluateCoverage(
    patient: BookingPatient,
    clinicId: string | null,
    today: string,
): PatientCoverageInfo {
    const provider = patient.insuranceProvider;
    const policy = patient.insurancePolicy;
    const base = {
        payerNameEn: provider?.nameEn ?? null,
        payerNameAr: provider?.nameAr ?? null,
        policyName: policy?.nameEn ?? null,
        networkCode: patient.eligibilityNetworkCode ?? policy?.networkName ?? null,
    };

    const toCash = (
        reasonCode: CoverageReasonCode,
        converted = true,
        coverage: CoverageState = "CASH",
    ): PatientCoverageInfo => ({
        ...base,
        coverage,
        billingMode: "CASH",
        convertedToCash: converted,
        reasonCode,
        copay: null,
        preApprovalRequired: false,
    });

    if (!patient.insuranceProviderId || !provider) return toCash("NO_INSURANCE", false);
    if (!provider.isActive) return toCash("PROVIDER_INACTIVE");

    if (
        provider.autoSuspendOnExpiry &&
        provider.contractExpiryDate !== null &&
        toIsoDate(provider.contractExpiryDate) < today
    ) {
        return toCash("CONTRACT_EXPIRED");
    }

    if ((patient.insuranceMemberId?.trim() ?? "") === "") return toCash("MISSING_MEMBER_ID");

    let copay: CopayRule | null = null;

    if (policy) {
        if (!policy.isActive) return toCash("POLICY_INACTIVE");
        // rulesConfigured = false: the co-pay was never reviewed, it must NOT be treated as 0%.
        if (!policy.rulesConfigured) return toCash("RULES_NOT_CONFIGURED");

        if (clinicId !== null && policy.excludedClinics.some((e) => e.clinicId === clinicId)) {
            return toCash("CLINIC_EXCLUDED", true, "EXCLUDED");
        }

        copay = {
            type: policy.copayType,
            value: Number(policy.copayValue.toString()),
            cap: policy.maxPatientShare !== null ? Number(policy.maxPatientShare.toString()) : null,
        };
    } else if (patient.copayPercentage !== null) {
        copay = {
            type: "PERCENTAGE",
            value: Number(patient.copayPercentage.toString()),
            cap: patient.copayFixedCap !== null ? Number(patient.copayFixedCap.toString()) : null,
        };
    } else {
        return toCash("POLICY_MISSING");
    }

    if (patient.eligibilityStatus === PatientEligibilityStatus.ACTIVE_NOT_COVERED) {
        return toCash("NPHIES_NOT_COVERED");
    }

    if (patient.eligibilityStatus === PatientEligibilityStatus.NO_ACTIVE_INSURANCE) {
        return toCash("NPHIES_NO_ACTIVE");
    }

    if (patient.eligibilityBenefitEnd !== null && toIsoDate(patient.eligibilityBenefitEnd) < today) {
        return toCash("BENEFIT_ENDED");
    }

    const verified = patient.eligibilityStatus === PatientEligibilityStatus.ELIGIBLE_COVERED;
    const preApproval =
        Boolean(policy?.preApprovalConsultation) &&
        (patient.insuranceApprovalCode?.trim() ?? "") === "";

    return {
        ...base,
        coverage: preApproval ? "PRE_AUTH_PENDING" : verified ? "ELIGIBLE" : "NOT_VERIFIED",
        billingMode: "INSURED",
        convertedToCash: false,
        reasonCode: preApproval ? "PRE_APPROVAL_REQUIRED" : verified ? null : "NOT_VERIFIED",
        copay,
        preApprovalRequired: preApproval,
    };
}

/** Merges a live NPHIES discovery result into the local evaluation. */
function applyLiveCheck(
    base: PatientCoverageInfo,
    live: LiveEligibilityCheck,
): PatientCoverageInfo {
    if (base.billingMode !== "INSURED") return base;

    switch (live.status) {
        case "ELIGIBLE":
            return {
                ...base,
                coverage: base.preApprovalRequired ? "PRE_AUTH_PENDING" : "ELIGIBLE",
                reasonCode: base.preApprovalRequired ? "PRE_APPROVAL_REQUIRED" : null,
            };
        case "PRE_AUTH_PENDING":
            return {
                ...base,
                coverage: "PRE_AUTH_PENDING",
                billingMode: "CASH",
                convertedToCash: true,
                reasonCode: "NPHIES_PENDING",
                copay: null,
            };
        case "PARTIAL":
        case "INELIGIBLE":
            return {
                ...base,
                coverage: "CASH",
                billingMode: "CASH",
                convertedToCash: true,
                reasonCode: "NPHIES_INELIGIBLE",
                copay: null,
            };
        case "ERROR":
        default:
            // A transport error never changes the estimate: it will be re-checked at check-in.
            return base;
    }
}

function identityTypeOf(nationalId: string): PortalIdentityType {
    return nationalId.startsWith("2") ? "IQAMA" : "NATIONAL_ID";
}

async function runLiveEligibility(
    ctx: Ctx,
    patient: BookingPatient,
    clinicId: string,
    today: string,
): Promise<LiveEligibilityCheck> {
    const provider = patient.insuranceProvider;

    if (!patient.insuranceProviderId || !provider) {
        throw new ActionFailure(
            "This is a cash patient. There is no insurance coverage to verify.",
            "NO_COVERAGE",
        );
    }

    const memberId = patient.insuranceMemberId?.trim() ?? "";
    const nationalId = patient.nationalId.trim();
    const policyNumber = patient.insurancePolicy?.policyNumber;

    const request: EligibilityCheckRequest = {
        organizationId: ctx.organizationId,
        patient: {
            nationalId,
            identityType: identityTypeOf(nationalId),
            fullNameEn: patient.fullNameEn,
            fullNameAr: patient.fullNameAr,
            insuranceMemberId: memberId,
            ...(policyNumber ? { insurancePolicyNumber: policyNumber } : {}),
        },
        payer: {
            ...(provider.nphiesPayerId ? { nphiesPayerId: provider.nphiesPayerId } : {}),
            nameEn: provider.nameEn,
            nameAr: provider.nameAr,
        },
        serviceDate: today,
    };

    let response: Awaited<ReturnType<typeof nphies.checkEligibility>>;

    try {
        // Builds the FHIR bundle, dispatches through the NPHIES_MODE adapter (simulator /
        // production) and writes the `nphies_transactions` audit row.
        response = await nphies.checkEligibility(request);
    } catch (error) {
        if (error instanceof NphiesConfigurationError) throw error;

        console.error("[runLiveEligibility]", error);

        return {
            status: "ERROR",
            referenceNumber: null,
            mode: null,
            checkedAt: new Date().toISOString(),
            messageEn: "NPHIES could not be reached. The estimate is based on the center's contract.",
            messageAr: "تعذّر الوصول إلى نفيس. التقدير مبني على عقد المركز.",
        };
    }

    const result = response.result;
    let status: LiveEligibilityCheck["status"];

    if (!response.success || result === null) {
        status = "ERROR";
    } else if (result.outcome === "queued") {
        status = "PRE_AUTH_PENDING";
    } else if (result.outcome === "partial") {
        status = "PARTIAL";
    } else if (result.outcome === "complete" && result.policyStatus === "active") {
        status = "ELIGIBLE";
    } else {
        status = "INELIGIBLE";
    }

    if (response.transactionId !== null) {
        await writeAudit(ctx, {
            actionType: AuditActionType.CREATE,
            targetTable: "nphies_transactions",
            recordId: response.transactionId,
            clinicId,
            metadata: {
                type: "ELIGIBILITY",
                source: "appointments-booking",
                status: response.status,
                mode: response.mode,
                referenceNumber: response.referenceNumber,
            },
        });
    }

    return {
        status,
        referenceNumber: response.referenceNumber,
        mode: response.mode,
        checkedAt: new Date().toISOString(),
        messageEn: result?.statusMessageEn ?? response.error?.messageEn ?? null,
        messageAr: result?.statusMessageAr ?? response.error?.messageAr ?? null,
    };
}

function toPatientSummary(
    patient: BookingPatient,
    clinicId: string | null,
    today: string,
): PatientSummary {
    const isSaudi = patient.identityType === "NATIONAL_ID";

    return {
        id: patient.id,
        fileNumber: patient.fileNumber,
        nationalIdMasked: maskNationalId(patient.nationalId),
        fullNameEn: patient.fullNameEn,
        fullNameAr: patient.fullNameAr,
        phone: patient.phone,
        identityType: patient.identityType,
        isSaudi,
        vatRate: isSaudi ? 0 : VAT_RATE_STANDARD,
        coverage: evaluateCoverage(patient, clinicId, today),
    };
}

/* -------------------------------------------------------------------------- */
/* Schedule snapshot                                                          */
/* -------------------------------------------------------------------------- */

const scheduleAppointmentSelect = {
    id: true,
    clinicId: true,
    doctorId: true,
    status: true,
    visitType: true,
    scheduledAt: true,
    isLocked: true,
    chiefComplaint: true,
    patient: { select: bookingPatientSelect },
    _count: { select: { invoices: { where: SETTLED_INVOICE_FILTER } } },
} satisfies Prisma.AppointmentSelect;

type ScheduleAppointmentRow = Prisma.AppointmentGetPayload<{
    select: typeof scheduleAppointmentSelect;
}>;

function toScheduleAppointment(
    row: ScheduleAppointmentRow,
    ctx: Ctx,
    today: string,
): ScheduleAppointment {
    return {
        id: row.id,
        clinicId: row.clinicId,
        doctorId: row.doctorId,
        status: row.status,
        visitType: row.visitType,
        scheduledAt: row.scheduledAt.toISOString(),
        startMinute: zonedMinuteOfDay(row.scheduledAt, ctx.timezone),
        isLocked: row.isLocked,
        paid: row._count.invoices > 0,
        chiefComplaint: row.chiefComplaint,
        patient: toPatientSummary(row.patient, row.clinicId, today),
    };
}

async function loadScheduleAppointment(
    ctx: Ctx,
    appointmentId: string,
): Promise<ScheduleAppointment> {
    const row = await prisma.appointment.findFirst({
        where: {
            id: appointmentId,
            organizationId: ctx.organizationId,
            clinicId: { in: ctx.clinicIds },
        },
        select: scheduleAppointmentSelect,
    });

    if (!row) {
        throw new ActionFailure(
            "The requested record could not be found. Refresh and try again.",
            "RECORD_NOT_FOUND",
        );
    }

    return toScheduleAppointment(row, ctx, zonedDateString(new Date(), ctx.timezone));
}

/**
 * Everything the Appointments page needs for one day in ONE round-trip: active clinics, active
 * doctors (with fee and the shift windows of that weekday) and the day's appointments with their
 * coverage state. `date` defaults to today in the center timezone.
 */
export async function getScheduleAction(input?: {
    date?: string;
}): Promise<AppointmentsActionResult<ScheduleSnapshot>> {
    return withSession("getScheduleAction", async (ctx) => {
        const now = new Date();
        const today = zonedDateString(now, ctx.timezone);
        const requested = cleanText(input?.date) || today;
        const parsed = parseDateString(requested);

        if (!parsed) return invalid("Select a valid date.", "INVALID_DATE");

        if (
            requested < addDaysToDateString(today, -MAX_VIEW_DAYS_BACK) ||
            requested > addDaysToDateString(today, MAX_VIEW_DAYS_AHEAD)
        ) {
            return invalid("The selected date is outside the supported range.", "INVALID_DATE");
        }

        const weekday = new Date(Date.UTC(parsed.y, parsed.m - 1, parsed.d)).getUTCDay();
        const { start, end } = dayRange(parsed, ctx.timezone);

        const [clinics, role] = await Promise.all([
            prisma.clinic.findMany({
                where: { organizationId: ctx.organizationId, isActive: true },
                select: { id: true, nameEn: true, nameAr: true },
                orderBy: { nameEn: "asc" },
            }),
            loadActorRole(ctx),
        ]);

        const activeClinicIds = clinics.map((clinic) => clinic.id);

        const [doctorRows, appointmentRows] = await Promise.all([
            activeClinicIds.length === 0
                ? Promise.resolve([])
                : prisma.doctor.findMany({
                    where: {
                        organizationId: ctx.organizationId,
                        clinicId: { in: activeClinicIds },
                        isActive: true,
                    },
                    select: {
                        id: true,
                        clinicId: true,
                        fullNameEn: true,
                        fullNameAr: true,
                        specialtyEn: true,
                        specialtyAr: true,
                        presence: true,
                        consultationFee: true,
                        _count: { select: { shifts: { where: { isActive: true } } } },
                        shifts: {
                            where: {
                                isActive: true,
                                daysOfWeek: { has: weekday },
                                service: { is: { isActive: true } },
                            },
                            select: {
                                id: true,
                                serviceId: true,
                                startMinute: true,
                                endMinute: true,
                                slotDurationMinutes: true,
                                service: { select: { nameEn: true, nameAr: true } },
                            },
                            orderBy: { startMinute: "asc" },
                        },
                    },
                    orderBy: [{ fullNameEn: "asc" }, { id: "asc" }],
                }),
            prisma.appointment.findMany({
                where: {
                    organizationId: ctx.organizationId,
                    clinicId: { in: ctx.clinicIds },
                    scheduledAt: { gte: start, lt: end },
                },
                select: scheduleAppointmentSelect,
                orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
                take: SCHEDULE_ROW_CAP,
            }),
        ]);

        const doctors: ScheduleDoctor[] = [];

        for (const doctor of doctorRows) {
            if (doctor.clinicId === null) continue;

            doctors.push({
                id: doctor.id,
                clinicId: doctor.clinicId,
                fullNameEn: doctor.fullNameEn,
                fullNameAr: doctor.fullNameAr,
                specialtyEn: doctor.specialtyEn,
                specialtyAr: doctor.specialtyAr,
                presence: doctor.presence,
                consultationFee: Number(doctor.consultationFee.toString()),
                hasActiveShifts: doctor._count.shifts > 0,
                shifts: doctor.shifts
                    .filter((shift) => shift.slotDurationMinutes > 0)
                    .map((shift) => ({
                        shiftId: shift.id,
                        serviceId: shift.serviceId,
                        serviceNameEn: shift.service.nameEn,
                        serviceNameAr: shift.service.nameAr,
                        startMinute: shift.startMinute,
                        endMinute: shift.endMinute,
                        slotDurationMinutes: shift.slotDurationMinutes,
                    })),
            });
        }

        return {
            success: true,
            data: {
                date: requested,
                today,
                timezone: ctx.timezone,
                nowMinute: zonedMinuteOfDay(now, ctx.timezone),
                generatedAt: now.toISOString(),
                canComplete: isClinicalRole(role),
                clinics,
                doctors,
                appointments: appointmentRows.map((row) => toScheduleAppointment(row, ctx, today)),
            },
        };
    });
}

/* -------------------------------------------------------------------------- */
/* Booking: patient search, slots, quote                                      */
/* -------------------------------------------------------------------------- */

export async function searchPatientsAction(
    query: string,
): Promise<AppointmentsActionResult<PatientSearchRow[]>> {
    return withSession("searchPatientsAction", async (ctx) => {
        const term = cleanText(query).slice(0, 80);

        if (term.length < 2) return { success: true, data: [] };

        const today = zonedDateString(new Date(), ctx.timezone);

        const rows = await prisma.patient.findMany({
            where: {
                organizationId: ctx.organizationId,
                clinicId: { in: ctx.clinicIds },
                OR: [
                    { fullNameEn: { contains: term, mode: "insensitive" } },
                    { fullNameAr: { contains: term, mode: "insensitive" } },
                    { fileNumber: { contains: term, mode: "insensitive" } },
                    { nationalId: { contains: term } },
                    { phone: { contains: term } },
                ],
            },
            orderBy: [{ fullNameEn: "asc" }, { id: "asc" }],
            take: PATIENT_SEARCH_LIMIT,
            select: bookingPatientSelect,
        });

        return {
            success: true,
            data: rows.map((row) => toPatientSummary(row, null, today)),
        };
    });
}

export async function getAvailableSlotsAction(input: {
    doctorId: string;
    date: string;
    /** Rescheduling: this appointment does not block its own slot. */
    excludeAppointmentId?: string;
}): Promise<AppointmentsActionResult<AvailableSlotsData>> {
    return withSession("getAvailableSlotsAction", async (ctx) => {
        const doctorId = cleanText(input?.doctorId);
        const date = cleanText(input?.date);
        const excludeId = cleanText(input?.excludeAppointmentId);

        if (!validUuid(doctorId)) return invalid("Select a valid doctor.", "INVALID_DOCTOR");

        const parsed = parseDateString(date);

        if (!parsed) return invalid("Select a valid date.", "INVALID_DATE");

        const today = zonedDateString(new Date(), ctx.timezone);

        if (date < today || date > addDaysToDateString(today, MAX_BOOKING_DAYS_AHEAD)) {
            return invalid("The selected date is outside the booking window.", "INVALID_DATE");
        }

        const doctor = await prisma.doctor.findFirst({
            where: {
                id: doctorId,
                organizationId: ctx.organizationId,
                clinicId: { in: ctx.clinicIds },
                isActive: true,
            },
            select: { id: true, clinicId: true },
        });

        if (!doctor || !doctor.clinicId) {
            return invalid("The selected doctor is not available.", "DOCTOR_NOT_AVAILABLE");
        }

        const weekday = new Date(Date.UTC(parsed.y, parsed.m - 1, parsed.d)).getUTCDay();
        const { start, end } = dayRange(parsed, ctx.timezone);

        const [shifts, booked] = await Promise.all([
            prisma.shift.findMany({
                where: {
                    organizationId: ctx.organizationId,
                    clinicId: doctor.clinicId,
                    doctorId: doctor.id,
                    isActive: true,
                    daysOfWeek: { has: weekday },
                    service: { is: { isActive: true } },
                },
                select: {
                    id: true,
                    serviceId: true,
                    startMinute: true,
                    endMinute: true,
                    slotDurationMinutes: true,
                    service: { select: { nameEn: true, nameAr: true } },
                },
            }),
            prisma.appointment.findMany({
                where: {
                    organizationId: ctx.organizationId,
                    clinicId: { in: ctx.clinicIds },
                    doctorId: doctor.id,
                    scheduledAt: { gte: start, lt: end },
                    status: { notIn: INACTIVE_STATUSES },
                    ...(validUuid(excludeId) ? { id: { not: excludeId } } : {}),
                },
                select: { scheduledAt: true },
            }),
        ]);

        const bookedMs = booked.map((appointment) => appointment.scheduledAt.getTime());
        const nowMs = Date.now();
        const slots: SlotOption[] = [];

        for (const shift of shifts) {
            const duration = shift.slotDurationMinutes;

            if (!Number.isInteger(duration) || duration <= 0) continue;

            for (
                let minute = shift.startMinute;
                minute + duration <= shift.endMinute;
                minute += duration
            ) {
                const instant = wallTimeToUtc(parsed.y, parsed.m, parsed.d, minute, ctx.timezone);
                const startMs = instant.getTime();

                if (startMs <= nowMs) continue;

                const taken = bookedMs.some(
                    (value) => value >= startMs && value < startMs + duration * 60_000,
                );

                if (taken) continue;

                slots.push({
                    shiftId: shift.id,
                    serviceId: shift.serviceId,
                    serviceNameEn: shift.service.nameEn,
                    serviceNameAr: shift.service.nameAr,
                    startMinute: minute,
                    startIso: instant.toISOString(),
                    durationMinutes: duration,
                });
            }
        }

        slots.sort(
            (a, b) =>
                a.startIso.localeCompare(b.startIso) || a.shiftId.localeCompare(b.shiftId),
        );

        return { success: true, data: { date, slots } };
    });
}

/**
 * Real-time estimate for the "Estimated Billing & ZATCA Breakdown" card: doctor fee + center
 * contract rules + saved NPHIES snapshot (+ an optional LIVE NPHIES check) + ZATCA VAT.
 */
export async function getBookingQuoteAction(input: {
    patientId: string;
    doctorId: string;
    /** Run a live NPHIES discovery check (writes an nphies_transactions audit row). */
    verifyLive?: boolean;
}): Promise<AppointmentsActionResult<BookingQuote>> {
    return withSession("getBookingQuoteAction", async (ctx) => {
        const patientId = cleanText(input?.patientId);
        const doctorId = cleanText(input?.doctorId);

        if (!validUuid(patientId)) return invalid("Select a patient.", "INVALID_PATIENT");
        if (!validUuid(doctorId)) return invalid("Select a valid doctor.", "INVALID_DOCTOR");

        const today = zonedDateString(new Date(), ctx.timezone);

        const [patient, doctor] = await Promise.all([
            prisma.patient.findFirst({
                where: {
                    id: patientId,
                    organizationId: ctx.organizationId,
                    clinicId: { in: ctx.clinicIds },
                },
                select: bookingPatientSelect,
            }),
            prisma.doctor.findFirst({
                where: {
                    id: doctorId,
                    organizationId: ctx.organizationId,
                    clinicId: { in: ctx.clinicIds },
                    isActive: true,
                },
                select: { id: true, clinicId: true, consultationFee: true },
            }),
        ]);

        if (!patient) return invalid("The selected patient was not found.", "PATIENT_NOT_FOUND");

        if (!doctor || !doctor.clinicId) {
            return invalid("The selected doctor is not available.", "DOCTOR_NOT_AVAILABLE");
        }

        let coverage = evaluateCoverage(patient, doctor.clinicId, today);
        let liveCheck: LiveEligibilityCheck | null = null;

        if (input?.verifyLive === true) {
            if (coverage.billingMode !== "INSURED") {
                // Nothing to verify (cash / not contracted): answer with the local evaluation.
                if (!patient.insuranceProviderId) {
                    return invalid(
                        "This is a cash patient. There is no insurance coverage to verify.",
                        "NO_COVERAGE",
                    );
                }
            } else {
                liveCheck = await runLiveEligibility(ctx, patient, doctor.clinicId, today);
                coverage = applyLiveCheck(coverage, liveCheck);
            }
        }

        const feeC = toCents(doctor.consultationFee);
        const isSaudi = patient.identityType === "NATIONAL_ID";
        const amounts = computeAmounts(feeC, coverage.billingMode, coverage.copay, isSaudi);

        return {
            success: true,
            data: {
                patientId: patient.id,
                doctorId: doctor.id,
                clinicId: doctor.clinicId,
                currency: "SAR",
                consultationFee: fromCents(feeC),
                feeConfigured: feeC > 0,
                billingMode: coverage.billingMode,
                coverage: coverage.coverage,
                convertedToCash: coverage.convertedToCash,
                reasonCode: coverage.reasonCode,
                payerNameEn: coverage.payerNameEn,
                payerNameAr: coverage.payerNameAr,
                policyName: coverage.policyName,
                networkCode: coverage.networkCode,
                copay: coverage.billingMode === "INSURED" ? coverage.copay : null,
                isSaudi,
                insuranceShare: fromCents(amounts.insuranceC),
                patientShare: fromCents(amounts.patientC),
                vatRate: amounts.vatRate,
                vatAmount: fromCents(amounts.vatC),
                totalDue: fromCents(amounts.totalC),
                preApprovalRequired: coverage.preApprovalRequired,
                liveCheck,
            },
        };
    });
}

/* -------------------------------------------------------------------------- */
/* Mutations: create / reschedule / status                                    */
/* -------------------------------------------------------------------------- */

interface ResolvedSlot {
    clinicId: string;
    scheduledAt: Date;
    slotEnd: Date;
}

/** Validates date / shift / grid alignment and returns the UTC instant of the slot. */
async function resolveSlot(
    ctx: Ctx,
    input: { doctorId: string; shiftId: string; date: string; startMinute: number },
): Promise<ResolvedSlot> {
    const parsed = parseDateString(input.date);

    if (!parsed) throw new ActionFailure("Select a valid date.", "INVALID_DATE");

    const today = zonedDateString(new Date(), ctx.timezone);

    if (input.date < today || input.date > addDaysToDateString(today, MAX_BOOKING_DAYS_AHEAD)) {
        throw new ActionFailure("The selected date is outside the booking window.", "INVALID_DATE");
    }

    const shift = await prisma.shift.findFirst({
        where: {
            id: input.shiftId,
            organizationId: ctx.organizationId,
            clinicId: { in: ctx.clinicIds },
            doctorId: input.doctorId,
            isActive: true,
            service: { is: { isActive: true } },
        },
        select: {
            clinicId: true,
            daysOfWeek: true,
            startMinute: true,
            endMinute: true,
            slotDurationMinutes: true,
        },
    });

    if (!shift) throw new ActionFailure("The selected slot is no longer available.", "SLOT_UNAVAILABLE");

    const weekday = new Date(Date.UTC(parsed.y, parsed.m - 1, parsed.d)).getUTCDay();
    const duration = shift.slotDurationMinutes;

    const onGrid =
        duration > 0 &&
        input.startMinute >= shift.startMinute &&
        input.startMinute + duration <= shift.endMinute &&
        (input.startMinute - shift.startMinute) % duration === 0;

    if (!shift.daysOfWeek.includes(weekday) || !onGrid) {
        throw new ActionFailure("The selected slot is no longer available.", "SLOT_UNAVAILABLE");
    }

    const scheduledAt = wallTimeToUtc(parsed.y, parsed.m, parsed.d, input.startMinute, ctx.timezone);

    if (scheduledAt.getTime() <= Date.now()) {
        throw new ActionFailure("The selected slot is in the past.", "SLOT_IN_PAST");
    }

    return {
        clinicId: shift.clinicId,
        scheduledAt,
        slotEnd: new Date(scheduledAt.getTime() + duration * 60_000),
    };
}

type TransactionClient = Omit<
    typeof prisma,
    "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;

async function assertSlotFree(
    tx: TransactionClient,
    ctx: Ctx,
    input: {
        doctorId: string;
        patientId: string;
        scheduledAt: Date;
        slotEnd: Date;
        excludeAppointmentId?: string;
    },
): Promise<void> {
    const exclude = input.excludeAppointmentId ? { id: { not: input.excludeAppointmentId } } : {};

    const [doctorBusy, patientBusy] = await Promise.all([
        tx.appointment.count({
            where: {
                organizationId: ctx.organizationId,
                clinicId: { in: ctx.clinicIds },
                doctorId: input.doctorId,
                scheduledAt: { gte: input.scheduledAt, lt: input.slotEnd },
                status: { notIn: INACTIVE_STATUSES },
                ...exclude,
            },
        }),
        tx.appointment.count({
            where: {
                organizationId: ctx.organizationId,
                clinicId: { in: ctx.clinicIds },
                patientId: input.patientId,
                scheduledAt: { gte: input.scheduledAt, lt: input.slotEnd },
                status: { notIn: INACTIVE_STATUSES },
                ...exclude,
            },
        }),
    ]);

    if (doctorBusy > 0) {
        throw new ActionFailure("This slot was just taken. Pick another time.", "SLOT_TAKEN");
    }

    if (patientBusy > 0) {
        throw new ActionFailure("This patient already has an appointment at this time.", "PATIENT_BUSY");
    }
}

const SERIALIZABLE_OPTIONS = {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    maxWait: 10_000,
    timeout: 20_000,
} as const;

/**
 * Books a SCHEDULED visit. No payment is taken here: fee, coverage and the ZATCA invoice are
 * settled at check-in. Returns the full card so the client can insert it optimistically.
 */
export async function createAppointmentAction(
    input: CreateAppointmentInput,
): Promise<AppointmentsActionResult<ScheduleAppointment>> {
    return withSession("createAppointmentAction", async (ctx) => {
        const patientId = cleanText(input?.patientId);
        const doctorId = cleanText(input?.doctorId);
        const shiftId = cleanText(input?.shiftId);
        const date = cleanText(input?.date);
        const startMinute = Number(input?.startMinute);
        const reason = cleanText(input?.reason);
        const visitType: AppointmentVisitType =
            input?.visitType === "FOLLOW_UP"
                ? AppointmentVisitType.FOLLOW_UP
                : AppointmentVisitType.NEW_CONSULTATION;

        if (!validUuid(patientId)) return invalid("Select a patient.", "INVALID_PATIENT");
        if (!validUuid(doctorId)) return invalid("Select a valid doctor.", "INVALID_DOCTOR");
        if (!validUuid(shiftId)) return invalid("Select a time slot.", "INVALID_SLOT");

        if (!Number.isInteger(startMinute) || startMinute < 0 || startMinute >= 1440) {
            return invalid("Select a time slot.", "INVALID_SLOT");
        }

        if (reason.length > 500) return invalid("The reason for visit is too long.", "INVALID_REASON");

        const slot = await resolveSlot(ctx, { doctorId, shiftId, date, startMinute });

        const created = await withSerializableRetry(() =>
            prisma.$transaction(async (tx) => {
                const [patient, doctor, clinic] = await Promise.all([
                    tx.patient.findFirst({
                        where: {
                            id: patientId,
                            organizationId: ctx.organizationId,
                            clinicId: { in: ctx.clinicIds },
                        },
                        select: { id: true },
                    }),
                    tx.doctor.findFirst({
                        where: {
                            id: doctorId,
                            organizationId: ctx.organizationId,
                            clinicId: slot.clinicId,
                            isActive: true,
                        },
                        select: { id: true },
                    }),
                    tx.clinic.findFirst({
                        where: {
                            id: slot.clinicId,
                            organizationId: ctx.organizationId,
                            isActive: true,
                        },
                        select: { id: true },
                    }),
                ]);

                if (!patient) throw new ActionFailure("The selected patient was not found.", "PATIENT_NOT_FOUND");
                if (!doctor) throw new ActionFailure("The selected doctor is not available.", "DOCTOR_NOT_AVAILABLE");
                if (!clinic) throw new ActionFailure("The selected clinic is inactive.", "CLINIC_NOT_AVAILABLE");

                await assertSlotFree(tx, ctx, {
                    doctorId: doctor.id,
                    patientId: patient.id,
                    scheduledAt: slot.scheduledAt,
                    slotEnd: slot.slotEnd,
                });

                return tx.appointment.create({
                    data: {
                        organizationId: ctx.organizationId,
                        clinicId: clinic.id,
                        doctorId: doctor.id,
                        patientId: patient.id,
                        createdByUserId: ctx.userId,
                        status: AppointmentStatus.SCHEDULED,
                        visitType,
                        scheduledAt: slot.scheduledAt,
                        chiefComplaint: reason || null,
                    },
                    select: { id: true, clinicId: true, scheduledAt: true },
                });
            }, SERIALIZABLE_OPTIONS),
        );

        await writeAudit(ctx, {
            actionType: AuditActionType.CREATE,
            targetTable: "appointments",
            recordId: created.id,
            clinicId: created.clinicId,
            metadata: {
                source: "appointments-schedule",
                visitType,
                scheduledAt: created.scheduledAt.toISOString(),
            },
        });

        revalidateAppointments();

        return { success: true, data: await loadScheduleAppointment(ctx, created.id) };
    });
}

/** Moves a Scheduled / Confirmed visit of the same doctor to another free slot. */
export async function rescheduleAppointmentAction(
    input: RescheduleAppointmentInput,
): Promise<AppointmentsActionResult<ScheduleAppointment>> {
    return withSession("rescheduleAppointmentAction", async (ctx) => {
        const appointmentId = cleanText(input?.appointmentId);
        const shiftId = cleanText(input?.shiftId);
        const date = cleanText(input?.date);
        const startMinute = Number(input?.startMinute);

        if (!validUuid(appointmentId)) {
            return invalid("The selected appointment is invalid.", "INVALID_APPOINTMENT");
        }

        if (!validUuid(shiftId)) return invalid("Select a time slot.", "INVALID_SLOT");

        if (!Number.isInteger(startMinute) || startMinute < 0 || startMinute >= 1440) {
            return invalid("Select a time slot.", "INVALID_SLOT");
        }

        const current = await prisma.appointment.findFirst({
            where: {
                id: appointmentId,
                organizationId: ctx.organizationId,
                clinicId: { in: ctx.clinicIds },
            },
            select: {
                id: true,
                clinicId: true,
                doctorId: true,
                patientId: true,
                status: true,
                isLocked: true,
                scheduledAt: true,
            },
        });

        if (!current) {
            return invalid(
                "The requested record could not be found. Refresh and try again.",
                "RECORD_NOT_FOUND",
            );
        }

        if (current.isLocked) {
            return invalid("This appointment is locked and cannot be changed.", "LOCKED");
        }

        if (!RESCHEDULABLE_STATUSES.includes(current.status)) {
            return invalid(
                "Only scheduled or confirmed visits can be rescheduled.",
                "NOT_RESCHEDULABLE",
            );
        }

        const slot = await resolveSlot(ctx, {
            doctorId: current.doctorId,
            shiftId,
            date,
            startMinute,
        });

        await withSerializableRetry(() =>
            prisma.$transaction(async (tx) => {
                await assertSlotFree(tx, ctx, {
                    doctorId: current.doctorId,
                    patientId: current.patientId,
                    scheduledAt: slot.scheduledAt,
                    slotEnd: slot.slotEnd,
                    excludeAppointmentId: current.id,
                });

                const result = await tx.appointment.updateMany({
                    where: {
                        id: current.id,
                        organizationId: ctx.organizationId,
                        clinicId: { in: ctx.clinicIds },
                        status: current.status,
                        isLocked: false,
                    },
                    data: { scheduledAt: slot.scheduledAt },
                });

                if (result.count === 0) {
                    throw new ActionFailure(
                        "This visit was just updated by someone else. The schedule has been refreshed.",
                        "CONFLICT",
                    );
                }
            }, SERIALIZABLE_OPTIONS),
        );

        await writeAudit(ctx, {
            actionType: AuditActionType.UPDATE,
            targetTable: "appointments",
            recordId: current.id,
            clinicId: current.clinicId,
            metadata: {
                source: "appointments-schedule",
                action: "reschedule",
                from: current.scheduledAt.toISOString(),
                to: slot.scheduledAt.toISOString(),
            },
        });

        revalidateAppointments();

        return { success: true, data: await loadScheduleAppointment(ctx, current.id) };
    });
}

/**
 * Status updates (Scheduled -> Confirmed / Checked in (Waiting) / In Clinic / Completed /
 * Cancelled / No-show). Role rules and the payment gate match the Front Desk page:
 * `-> WAITING` and `-> IN_PROGRESS` require a settled ZATCA invoice, and completing a consultation
 * is reserved for ADMIN / DOCTOR.
 */
export async function updateAppointmentStatusAction(
    input: UpdateAppointmentStatusInput,
): Promise<AppointmentsActionResult<AppointmentStatusData>> {
    return withSession("updateAppointmentStatusAction", async (ctx) => {
        const appointmentId = cleanText(input?.appointmentId);
        const next = input?.status;

        if (!validUuid(appointmentId)) {
            return invalid("The selected appointment is invalid.", "INVALID_APPOINTMENT");
        }

        if (!(Object.values(AppointmentStatus) as string[]).includes(next)) {
            return invalid("The requested status is invalid.", "INVALID_STATUS");
        }

        const [current, role] = await Promise.all([
            prisma.appointment.findFirst({
                where: {
                    id: appointmentId,
                    organizationId: ctx.organizationId,
                    clinicId: { in: ctx.clinicIds },
                },
                select: {
                    id: true,
                    clinicId: true,
                    status: true,
                    isLocked: true,
                    scheduledAt: true,
                    startedAt: true,
                },
            }),
            loadActorRole(ctx),
        ]);

        if (!current) {
            return invalid(
                "The requested record could not be found. Refresh and try again.",
                "RECORD_NOT_FOUND",
            );
        }

        if (current.isLocked) {
            return invalid("This appointment is locked and cannot be changed.", "LOCKED");
        }

        if (!allowedNextFor(current.status, role).includes(next)) {
            if (
                current.status === AppointmentStatus.IN_PROGRESS &&
                next === AppointmentStatus.COMPLETED
            ) {
                return invalid(
                    "Only the doctor or an administrator can complete a consultation.",
                    "CLINICAL_ROLE_REQUIRED",
                );
            }

            return invalid(
                "This status change is not allowed for the current visit state.",
                "INVALID_TRANSITION",
            );
        }

        if (next === AppointmentStatus.WAITING || next === AppointmentStatus.IN_PROGRESS) {
            const settled = await prisma.appointment.count({
                where: {
                    id: current.id,
                    organizationId: ctx.organizationId,
                    clinicId: current.clinicId,
                    invoices: { some: SETTLED_INVOICE_FILTER },
                },
            });

            if (settled === 0) {
                return invalid(
                    next === AppointmentStatus.IN_PROGRESS
                        ? "Payment and a ZATCA invoice are required before the patient can be marked In Clinic."
                        : "Payment and a ZATCA invoice are required before the patient can enter the waiting room.",
                    "PAYMENT_REQUIRED",
                );
            }
        }

        const now = new Date();

        // Optimistic concurrency: only update if nobody changed the status meanwhile.
        const result = await prisma.appointment.updateMany({
            where: {
                id: current.id,
                organizationId: ctx.organizationId,
                clinicId: { in: ctx.clinicIds },
                status: current.status,
                isLocked: false,
            },
            data: {
                status: next,
                ...(next === AppointmentStatus.IN_PROGRESS
                    ? { startedAt: current.startedAt ?? now }
                    : {}),
                ...(next === AppointmentStatus.COMPLETED
                    ? { startedAt: current.startedAt ?? now, completedAt: now }
                    : {}),
            },
        });

        if (result.count === 0) {
            return invalid(
                "This visit was just updated by someone else. The schedule has been refreshed.",
                "CONFLICT",
            );
        }

        await writeAudit(ctx, {
            actionType: AuditActionType.UPDATE,
            targetTable: "appointments",
            recordId: current.id,
            clinicId: current.clinicId,
            metadata: {
                from: current.status,
                to: next,
                source: "appointments-schedule",
                role: role ?? "UNKNOWN",
            },
        });

        revalidateAppointments();

        return {
            success: true,
            data: { id: current.id, status: next, scheduledAt: current.scheduledAt.toISOString() },
        };
    });
}

/** Cancels a visit (frees the slot). Same rules as updateAppointmentStatusAction. */
export async function cancelAppointmentAction(
    appointmentId: string,
): Promise<AppointmentsActionResult<AppointmentStatusData>> {
    return updateAppointmentStatusAction({ appointmentId, status: AppointmentStatus.CANCELLED });
}