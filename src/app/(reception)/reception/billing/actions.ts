// ============================================================================
// app/(reception)/reception/billing/actions.ts
// Billing, Payments & ZATCA Invoices: server actions & queries (Mjdital Reception Portal)
//
// Placement: this file lives next to Billing.tsx in `app/(reception)/reception/billing/`. It reuses
// the Front Desk pipeline through the sibling module `../dashboard/actions` (types and the
// settlement / claim-retry actions) so that there is ONE implementation of the ZATCA Phase 2 and
// NPHIES claim logic.
//
// Data model (schema.prisma needs no change):
//   - Invoice            : amounts only (subTotal = patient share, vat, grandTotal, vatExempt).
//   - ZatcaTransmission  : the ZATCA outcome per invoice. `messages` holds
//                            * REPORTED rows : { receipt, signedXmlBase64, invoiceHash, paymentMethod, ... }
//                              (the receipt snapshot written by the Front Desk settlement and by the
//                              direct invoices below, including payment method and claim state);
//                            * failed rows   : the ZATCA message array the Admin "ZATCA Transmission Log"
//                              understands. Invoices created from this page append ONE extra
//                              `type: "BILLING_RETRY"` element carrying the signed XML + receipt, which is
//                              what makes "Retry Sync" possible without re-signing the invoice.
//   - NphiesTransaction  : insurance claims (type CLAIM), submitted through `@/lib/nphies`
//                          (`NPHIES_MODE` = simulation | production selects the adapter).
//
// Tenant isolation:
//   - Every query carries organizationId. Visits, patients, doctors and services also carry
//     `clinicId IN (tenant clinics)`. Invoices are never read through a top-level Invoice query (the
//     tenant guard demands a scalar clinicId on every Invoice operation); they are reached through
//     `zatcaTransmission.invoice` / `appointment.invoices`, and the invoice counter is aggregated with
//     one scalar clinicId per clinic (see maxInvoiceCounter), exactly like the Front Desk.
//
// Payment lifecycle on this page:
//   1. COLLECT & ISSUE (visit awaiting payment) -> delegated to the Front Desk settlement
//      (`settleCheckInPaymentAction`): fee -> coverage -> VAT -> signed ZATCA invoice -> visit WAITING
//      -> automatic NPHIES claim for the insurer share (a claim failure never undoes the payment).
//   2. DIRECT INVOICE (no visit) -> `createDirectInvoiceAction`: cash-basis Simplified Tax Invoice for a
//      patient + service (+ doctor). Saudi patients on a service flagged CITIZEN_MEDICAL_EXEMPT are 0% VAT,
//      everyone else pays the configured rate (15% by default). The server recalculates and refuses a
//      stale total.
//   3. RETRY SYNC -> `retryZatcaSyncAction` re-reports the stored signed XML (identical bytes, so the
//      hash chain stays intact); `syncBillingAction` runs every retry that is possible, re-sends FAILED
//      claims and polls claims that NPHIES left under review.
//   Clinic logo: resolved by `@/lib/branding/logo` (bucket `center-branding`, folder
//   `<organizationId>/`), never read raw from the DB column.
// ============================================================================
"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import {
    AppointmentStatus,
    AuditActionType,
    NphiesTransactionStatus,
    NphiesTransactionType,
    Prisma,
    ZatcaResponseStatus,
} from "@prisma/client";
import type { DoctorProfessionalRank, VatCategory } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requirePortalSession } from "@/lib/auth/guard";
import { getSession } from "@/lib/auth/session";
import { resolveOrganizationLogoUrl } from "@/lib/branding/logo";
import {
    NphiesConfigurationError,
    nphies,
    resolveNphiesMode,
    type NphiesMode,
} from "@/lib/nphies";
import { ZatcaFlowError } from "@/lib/zatca/crypto";
import {
    ZATCA_GENESIS_PIH,
    buildSignedSimplifiedInvoice,
    checkReportingCredential,
    inspectZatcaReadiness,
    loadSigningMaterial,
    reportSimplifiedInvoice,
    resolveZatcaEnvironment,
    withCertificateVat,
    type ZatcaBuyerIdentification,
    type ZatcaEnvironmentName,
    type ZatcaSellerProfile,
} from "@/lib/zatca/zatca-service";
import {
    getCheckInQuoteAction,
    retryClaimSubmissionAction,
    settleCheckInPaymentAction,
    type CheckInQuote,
    type ClaimStatusValue,
    type ClaimSummary,
    type PaymentMethod,
    type SettleCheckInInput,
    type SettlementReceipt,
    type ZatcaStatusValue,
} from "../dashboard/actions";

/* -------------------------------------------------------------------------- */
/* Constants (module-private: "use server" files may only export async fns)   */
/* -------------------------------------------------------------------------- */

const PORTAL = "reception" as const;
const DEFAULT_TIMEZONE = "Asia/Riyadh";
const BILLING_PATH = "/reception/billing";
const REVALIDATE_PATHS = [BILLING_PATH, "/reception", "/reception/appointments"] as const;
const ROW_CAP = 2000;
/** Days loaded per snapshot (ending on the anchor date). Day switching inside it is instant on the client. */
const WINDOW_DAYS = 31;
const PATIENT_SEARCH_LIMIT = 8;
const OPTIONS_CAP = 500;
const VAT_RATE_STANDARD = 15;

/** A PENDING ZATCA transmission older than this is shown as an error (needs a retry). */
const ZATCA_STALE_PENDING_MS = 120_000;
const SYNC_ZATCA_BATCH = 10;
const SYNC_CLAIM_BATCH = 5;

const CLAIM_POLL_MIN_AGE_MS = 20_000;
const CLAIM_POLL_COOLDOWN_MS = 60_000;
const CLAIM_POLL_BATCH = 3;
const CLAIM_POLL_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
const CLAIM_POLL_BUDGET_MS = 4_000;

const PAYMENT_METHODS = ["CASH", "MADA"] as const;
const RETRY_MESSAGE_TYPE = "BILLING_RETRY";

const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const VAT_NUMBER_PATTERN = /^3\d{13}3$/;

/** Visits awaiting arrival: the only ones the payment gate can settle. */
const AWAITING_CHECK_IN_STATUSES: AppointmentStatus[] = ["SCHEDULED", "CONFIRMED"];

/** A settled invoice: legacy (no ZATCA transmission) or reported / cleared. */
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

const CONSULTATION_ITEMS: Record<DoctorProfessionalRank, { en: string; ar: string }> = {
    CONSULTANT: { ar: "كشفية استشاري", en: "Consultant Consultation" },
    SPECIALIST: { ar: "كشفية أخصائي", en: "Specialist Consultation" },
    RESIDENT: { ar: "كشفية طبيب مقيم", en: "Resident Consultation" },
    GENERAL_PRACTITIONER: { ar: "كشفية طبيب عام", en: "General Practitioner Consultation" },
    REGISTRAR: { ar: "كشفية طبيب مسجّل", en: "Registrar Consultation" },
};

/** Invoices being re-reported right now (module-private, per server instance). */
const zatcaRetryLocks = new Set<string>();

/* -------------------------------------------------------------------------- */
/* Public types                                                               */
/* -------------------------------------------------------------------------- */

export interface BillingActionResult<T> {
    success: boolean;
    data?: T;
    error?: string;
    code?: string;
}

export type BillingRowKind = "INVOICE" | "UNPAID_VISIT";

/**
 *  - PAID_REPORTED  : paid and reported / cleared by ZATCA.
 *  - PENDING_PAYMENT: a visit awaiting check-in whose fee is not collected yet.
 *  - ZATCA_ERROR    : ZATCA rejected the invoice, or it has been pending for too long.
 *  - ZATCA_SYNCING  : sent to ZATCA a moment ago, the answer has not arrived yet.
 */
export type BillingDisplayStatus =
    | "PAID_REPORTED"
    | "PENDING_PAYMENT"
    | "ZATCA_ERROR"
    | "ZATCA_SYNCING";

export interface BillingRow {
    rowKey: string;
    kind: BillingRowKind;
    invoiceId: string | null;
    invoiceNumber: string | null;
    appointmentId: string | null;
    /** Invoice issue time, or the scheduled time for an unpaid visit. */
    at: string;
    /** Day of `at` in the organization's timezone (YYYY-MM-DD); the client filters by it. */
    day: string;
    patientNameEn: string;
    patientNameAr: string;
    nationalIdMasked: string;
    fileNumber: string;
    isSaudi: boolean;
    serviceNameEn: string;
    serviceNameAr: string;
    doctorNameEn: string;
    doctorNameAr: string;
    /** Service value before insurance and VAT. */
    gross: number;
    insuranceShare: number;
    patientShare: number;
    vatRate: number;
    vatAmount: number;
    /** What the patient pays: patientShare + VAT. */
    patientNet: number;
    /** True for unpaid visits: the figures come from the contract on file, not from NPHIES. */
    estimated: boolean;
    billingMode: "CASH" | "INSURED";
    paymentMethod: PaymentMethod | null;
    zatcaStatus: ZatcaStatusValue | null;
    zatcaMessage: string | null;
    displayStatus: BillingDisplayStatus;
    canRetryZatca: boolean;
    claimStatus: ClaimStatusValue | null;
    claimReference: string | null;
    searchText: string;
}

export interface BillingSnapshot {
    organizationId: string;
    timezone: string;
    /** Today in the organization's timezone (YYYY-MM-DD). */
    today: string;
    /** Anchor of the loaded window (the last day it covers). */
    date: string;
    /** First day of the loaded window (YYYY-MM-DD). */
    rangeFrom: string;
    /** Last day of the loaded window (YYYY-MM-DD), equal to `date`. */
    rangeTo: string;
    generatedAt: string;
    nphiesMode: NphiesMode;
    zatca: { ready: boolean; environment: ZatcaEnvironmentName };
    rows: BillingRow[];
    /** True when more than ROW_CAP rows existed for the day. */
    truncated: boolean;
}

export interface BillingPatientRow {
    id: string;
    fileNumber: string;
    nationalIdMasked: string;
    fullNameEn: string;
    fullNameAr: string;
    phone: string | null;
    isSaudi: boolean;
}

export interface DirectServiceOption {
    id: string;
    clinicId: string;
    clinicNameEn: string;
    clinicNameAr: string;
    code: string;
    nameEn: string;
    nameAr: string;
    /** Price before VAT (SAR). */
    priceExVat: number;
    vatCategory: VatCategory;
    vatRate: number;
}

export interface DirectDoctorOption {
    id: string;
    clinicId: string;
    fullNameEn: string;
    fullNameAr: string;
    specialtyEn: string;
    specialtyAr: string;
}

export interface DirectInvoiceOptions {
    services: DirectServiceOption[];
    doctors: DirectDoctorOption[];
    zatcaReady: boolean;
    zatcaEnvironment: ZatcaEnvironmentName;
}

export interface CreateDirectInvoiceInput {
    patientId: string;
    serviceId: string;
    doctorId: string;
    paymentMethod: PaymentMethod;
    /** The total the cashier saw; the server rejects the call when the recalculated total differs. */
    expectedTotalDue: number;
}

export interface ZatcaRetryResult {
    invoiceId: string;
    invoiceNumber: string;
    status: ZatcaStatusValue;
}

export interface BillingSyncResult {
    zatcaAttempted: number;
    zatcaReported: number;
    zatcaFailed: number;
    /** Failed invoices that cannot be re-sent automatically (no stored signed XML). */
    zatcaUnavailable: number;
    claimsAttempted: number;
    claimsSent: number;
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

function invalid<T>(error: string, code = "INVALID_INPUT"): BillingActionResult<T> {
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

function failure<T>(action: string, error: unknown): BillingActionResult<T> {
    if (error instanceof ActionFailure) {
        return invalid(error.message, error.code);
    }

    if (error instanceof ZatcaFlowError) {
        console.error(`[${action}]`, error);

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
                    "A selected patient, doctor or service is no longer available.",
                    "INVALID_RELATION",
                );
            case "P2025":
                return invalid(
                    "The requested record could not be found. Refresh and try again.",
                    "RECORD_NOT_FOUND",
                );
            case "P2034":
                return invalid("The data changed while saving. Please try again.", "CONFLICT");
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
    handler: (ctx: Ctx) => Promise<BillingActionResult<T>>,
): Promise<BillingActionResult<T>> {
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
        console.error("[billing audit]", error);
    }
}

function revalidateBilling(): void {
    for (const path of REVALIDATE_PATHS) {
        try {
            revalidatePath(path);
        } catch {
            // Best-effort: the client always re-reads through server actions.
        }
    }
}

/**
 * Invoice numbering is a per-organization counter (unique [organizationId, invoiceCounter]), so a
 * concurrent settlement can lose the race with a serialization failure (P2034) or a unique
 * violation (P2002). Both are safe to retry because the reservation is one transaction.
 */
async function withInvoiceRetry<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await run();
        } catch (error) {
            if (
                attempt < 5 &&
                error instanceof Prisma.PrismaClientKnownRequestError &&
                (error.code === "P2034" || error.code === "P2002")
            ) {
                continue;
            }

            throw error;
        }
    }
}

function toJson(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function isJsonObject(value: Prisma.JsonValue | undefined): value is Prisma.JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/* -------------------------------------------------------------------------- */
/* Time-zone helpers                                                          */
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

function dayRange(
    parsed: { y: number; m: number; d: number },
    timeZone: string,
): { start: Date; end: Date } {
    return {
        start: wallTimeToUtc(parsed.y, parsed.m, parsed.d, 0, timeZone),
        end: wallTimeToUtc(parsed.y, parsed.m, parsed.d + 1, 0, timeZone),
    };
}

function addDaysToDateString(value: string, days: number): string {
    const parsed = parseDateString(value);

    if (!parsed) return value;

    return new Date(Date.UTC(parsed.y, parsed.m - 1, parsed.d + days)).toISOString().slice(0, 10);
}

/* -------------------------------------------------------------------------- */
/* Money helpers (integer halalas)                                            */
/* -------------------------------------------------------------------------- */

function toCents(value: Prisma.Decimal | number | string): number {
    return Math.round(Number(value.toString()) * 100);
}

function fromCents(cents: number): number {
    return cents / 100;
}

function centsToDecimal(cents: number): string {
    return (cents / 100).toFixed(2);
}

function maskNationalId(value: string): string {
    const id = value.trim();

    return id.length >= 8 ? `${id.slice(0, 4)}****${id.slice(-2)}` : id;
}

function currentNphiesMode(): NphiesMode {
    try {
        return resolveNphiesMode();
    } catch {
        return "SIMULATOR";
    }
}

interface CopayRule {
    type: "PERCENTAGE" | "FIXED_AMOUNT";
    value: number;
    cap: number | null;
}

function patientShareCents(feeC: number, copay: CopayRule): number {
    const raw =
        copay.type === "PERCENTAGE"
            ? Math.round((feeC * Math.min(100, Math.max(0, copay.value))) / 100)
            : toCents(copay.value);

    const capped = copay.cap !== null ? Math.min(raw, toCents(copay.cap)) : raw;

    return Math.max(0, Math.min(feeC, capped));
}

/* -------------------------------------------------------------------------- */
/* Transmission message parsing                                               */
/* -------------------------------------------------------------------------- */

interface RetryEnvelope {
    signedXmlBase64: string;
    invoiceHash: string;
    receipt: SettlementReceipt;
    paymentMethod: PaymentMethod;
}

interface ParsedMessages {
    receipt: SettlementReceipt | null;
    envelope: RetryEnvelope | null;
    paymentMethod: PaymentMethod | null;
    errorText: string | null;
}

function asPaymentMethod(value: Prisma.JsonValue | undefined): PaymentMethod | null {
    return typeof value === "string" && (PAYMENT_METHODS as readonly string[]).includes(value)
        ? (value as PaymentMethod)
        : null;
}

function asReceipt(value: Prisma.JsonValue | undefined): SettlementReceipt | null {
    if (!isJsonObject(value)) return null;

    const required = ["invoiceNumber", "invoiceUuid", "qrPayload", "sellerNameAr", "issuedAt"];

    if (!required.every((key) => typeof value[key] === "string")) return null;
    if (typeof value["totalPaid"] !== "number") return null;

    return value as unknown as SettlementReceipt;
}

function parseTransmissionMessages(value: Prisma.JsonValue | null): ParsedMessages {
    const out: ParsedMessages = {
        receipt: null,
        envelope: null,
        paymentMethod: null,
        errorText: null,
    };

    if (value === null) return out;

    if (Array.isArray(value)) {
        for (const item of value) {
            if (!isJsonObject(item)) continue;

            if (item["type"] === RETRY_MESSAGE_TYPE) {
                const payload = item["payload"];

                if (
                    isJsonObject(payload) &&
                    typeof payload["signedXmlBase64"] === "string" &&
                    typeof payload["invoiceHash"] === "string"
                ) {
                    const receipt = asReceipt(payload["receipt"]);
                    const method = asPaymentMethod(payload["paymentMethod"]);

                    if (receipt && method) {
                        out.envelope = {
                            signedXmlBase64: payload["signedXmlBase64"],
                            invoiceHash: payload["invoiceHash"],
                            receipt,
                            paymentMethod: method,
                        };
                        out.receipt = receipt;
                        out.paymentMethod = method;
                    }
                }

                continue;
            }

            if (out.errorText === null && typeof item["message"] === "string") {
                const level = item["level"];

                if (level === "INFO") continue;

                const code = typeof item["code"] === "string" ? `${item["code"]}: ` : "";

                out.errorText = `${code}${item["message"]}`.slice(0, 240);
            }
        }

        return out;
    }

    if (isJsonObject(value)) {
        out.receipt = asReceipt(value["receipt"]);
        out.paymentMethod = asPaymentMethod(value["paymentMethod"]) ?? out.receipt?.paymentMethod ?? null;
    }

    return out;
}

function retryElement(envelope: RetryEnvelope): Prisma.InputJsonObject {
    return {
        level: "INFO",
        type: RETRY_MESSAGE_TYPE,
        code: "BILLING_RETRY_PAYLOAD",
        category: "BILLING",
        message: "Signed invoice kept for a manual retry from the Billing page.",
        payload: toJson(envelope),
    };
}

/* -------------------------------------------------------------------------- */
/* NPHIES claim polling & status                                              */
/* -------------------------------------------------------------------------- */

function queueClaimStatus(status: NphiesTransactionStatus): ClaimStatusValue {
    switch (status) {
        case "COMPLETE":
            return "APPROVED";
        case "QUEUED":
            return "UNDER_REVIEW";
        case "PARTIAL":
            return "PARTIALLY_APPROVED";
        case "ERROR":
            return "FAILED";
    }
}

/**
 * Claims that NPHIES left `QUEUED` are polled (Task / status check) so they move to accepted /
 * rejected without any manual action. Bounded in count, rate and time; never throws.
 */
async function pollPendingClaims(ctx: Ctx): Promise<number> {
    let polled = 0;

    try {
        const now = Date.now();

        const pending = await prisma.nphiesTransaction.findMany({
            where: {
                organizationId: ctx.organizationId,
                transactionType: NphiesTransactionType.CLAIM,
                status: NphiesTransactionStatus.QUEUED,
                createdAt: {
                    gte: new Date(now - CLAIM_POLL_WINDOW_MS),
                    lte: new Date(now - CLAIM_POLL_MIN_AGE_MS),
                },
                requestPayload: { path: ["fhirBundle", "resourceType"], equals: "Bundle" },
            },
            orderBy: { createdAt: "asc" },
            take: CLAIM_POLL_BATCH,
            select: { referenceNumber: true },
        });

        for (const row of pending) {
            const recentPoll = await prisma.nphiesTransaction.findFirst({
                where: {
                    organizationId: ctx.organizationId,
                    transactionType: NphiesTransactionType.POLL,
                    referenceNumber: row.referenceNumber,
                    createdAt: { gte: new Date(now - CLAIM_POLL_COOLDOWN_MS) },
                },
                select: { id: true },
            });

            if (recentPoll) continue;

            await nphies.pollStatus({
                organizationId: ctx.organizationId,
                referenceNumber: row.referenceNumber,
            });
            polled++;
        }
    } catch (error) {
        console.error("[billing pollPendingClaims]", error);
    }

    return polled;
}

async function pollWithinBudget(ctx: Ctx): Promise<number> {
    return Promise.race([
        pollPendingClaims(ctx),
        new Promise<number>((resolve) => setTimeout(() => resolve(0), CLAIM_POLL_BUDGET_MS)),
    ]);
}

async function loadClaimStatuses(
    ctx: Ctx,
    references: string[],
): Promise<Map<string, NphiesTransactionStatus>> {
    const result = new Map<string, NphiesTransactionStatus>();

    if (references.length === 0) return result;

    const rows = await prisma.nphiesTransaction.findMany({
        where: {
            organizationId: ctx.organizationId,
            transactionType: NphiesTransactionType.CLAIM,
            referenceNumber: { in: references },
        },
        orderBy: { createdAt: "desc" },
        take: references.length * 3,
        select: { referenceNumber: true, status: true },
    });

    // Newest first: the first row seen per reference is the current one.
    for (const row of rows) {
        if (!result.has(row.referenceNumber)) result.set(row.referenceNumber, row.status);
    }

    return result;
}

function resolveClaimStatus(
    stored: ClaimStatusValue | null,
    live: NphiesTransactionStatus | undefined,
): ClaimStatusValue | null {
    if (live === undefined) return stored;

    if (live === NphiesTransactionStatus.ERROR) {
        return stored === "REJECTED" ? "REJECTED" : "FAILED";
    }

    return queueClaimStatus(live);
}

/* -------------------------------------------------------------------------- */
/* Seller profile & receipt helpers (same rules as the Front Desk)            */
/* -------------------------------------------------------------------------- */

async function loadSellerProfile(ctx: Ctx): Promise<ZatcaSellerProfile> {
    const [settings, organization] = await Promise.all([
        prisma.centerSettings.findUnique({
            where: { organizationId: ctx.organizationId },
            select: {
                tradeNameAr: true,
                tradeNameEn: true,
                taxRegistrationNumber: true,
                logoUrl: true,
                phone: true,
                streetName: true,
                district: true,
                city: true,
                postalCode: true,
                buildingNumber: true,
                additionalNumber: true,
            },
        }),
        prisma.organization.findUnique({
            where: { id: ctx.organizationId },
            select: { nameAr: true, nameEn: true, vatNumber: true, crNumber: true, city: true },
        }),
    ]);

    if (!organization) {
        throw new ActionFailure("Your session has expired. Sign in and try again.", "UNAUTHORIZED");
    }

    const vatNumber = (settings?.taxRegistrationNumber ?? organization.vatNumber ?? "").trim();
    const streetName = settings?.streetName?.trim() ?? "";
    const district = settings?.district?.trim() ?? "";
    const city = (settings?.city ?? organization.city ?? "").trim();
    const postalCode = settings?.postalCode?.trim() ?? "";
    const buildingNumber = settings?.buildingNumber?.trim() ?? "";
    const additionalNumber = settings?.additionalNumber?.trim() || null;

    if (
        !VAT_NUMBER_PATTERN.test(vatNumber) ||
        streetName === "" ||
        district === "" ||
        city === "" ||
        !/^\d{5}$/.test(postalCode) ||
        !/^\d{4}$/.test(buildingNumber)
    ) {
        throw new ActionFailure(
            "The center's ZATCA tax profile (VAT number and national address) is incomplete. Complete Center Settings first.",
            "ZATCA_PROFILE_MISSING",
        );
    }

    return {
        nameAr: settings?.tradeNameAr?.trim() || organization.nameAr,
        nameEn: settings?.tradeNameEn?.trim() || organization.nameEn,
        vatNumber,
        crNumber: organization.crNumber?.trim() || null,
        logoUrl: settings?.logoUrl?.trim() || null,
        phone: settings?.phone?.trim() || null,
        streetName,
        district,
        city,
        postalCode,
        buildingNumber,
        additionalNumber,
    };
}

function sellerAddress(seller: ZatcaSellerProfile): { ar: string; en: string } {
    const extraEn = seller.additionalNumber ? ` – Additional no. ${seller.additionalNumber}` : "";
    const extraAr = seller.additionalNumber ? ` – الرقم الإضافي ${seller.additionalNumber}` : "";

    return {
        en: `Building ${seller.buildingNumber}, ${seller.streetName}, ${seller.district}, ${seller.city} ${seller.postalCode}${extraEn}`,
        ar: `مبنى ${seller.buildingNumber}، ${seller.streetName}، ${seller.district}، ${seller.city} ${seller.postalCode}${extraAr}`,
    };
}

/** Clinic logo from `center-branding/<organizationId>/`; never throws (monogram fallback). */
async function safeLogoUrl(ctx: Ctx): Promise<string | null> {
    try {
        return await resolveOrganizationLogoUrl(ctx.organizationId);
    } catch (error) {
        console.error("[billing safeLogoUrl]", error);

        return null;
    }
}

async function safeReadiness(
    ctx: Ctx,
): Promise<{ ready: boolean; environment: ZatcaEnvironmentName }> {
    try {
        const readiness = await inspectZatcaReadiness(ctx.organizationId);

        return { ready: readiness.ready, environment: readiness.environment };
    } catch (error) {
        console.error("[billing inspectZatcaReadiness]", error);

        return { ready: false, environment: resolveZatcaEnvironment() };
    }
}

type InvoiceAggregateClient = { invoice: Pick<typeof prisma.invoice, "aggregate"> };

/**
 * Highest invoice counter of the organization. Invoice.aggregate is guarded by the tenant filter
 * (it must carry a clinicId), so the maximum is taken per clinic with a scalar clinicId.
 */
async function maxInvoiceCounter(tx: InvoiceAggregateClient, ctx: Ctx): Promise<number> {
    const maxima = await Promise.all(
        ctx.clinicIds.map((clinicId) =>
            tx.invoice.aggregate({
                where: { organizationId: ctx.organizationId, clinicId },
                _max: { invoiceCounter: true },
            }),
        ),
    );

    return maxima.reduce((highest, row) => Math.max(highest, row._max.invoiceCounter ?? 0), 0);
}

/* -------------------------------------------------------------------------- */
/* Row building                                                               */
/* -------------------------------------------------------------------------- */

const transmissionSelect = {
    id: true,
    invoiceId: true,
    invoiceRef: true,
    status: true,
    messages: true,
    submittedAt: true,
    invoice: {
        select: {
            id: true,
            clinicId: true,
            subTotal: true,
            vatRate: true,
            vatAmount: true,
            grandTotal: true,
            vatExempt: true,
            createdAt: true,
            appointmentId: true,
            patient: {
                select: {
                    fileNumber: true,
                    nationalId: true,
                    identityType: true,
                    fullNameEn: true,
                    fullNameAr: true,
                },
            },
            appointment: {
                select: {
                    doctor: {
                        select: { fullNameEn: true, fullNameAr: true, professionalRank: true },
                    },
                },
            },
        },
    },
} satisfies Prisma.ZatcaTransmissionSelect;

const unpaidVisitSelect = {
    id: true,
    scheduledAt: true,
    patient: {
        select: {
            fileNumber: true,
            nationalId: true,
            identityType: true,
            fullNameEn: true,
            fullNameAr: true,
            phone: true,
            insuranceProviderId: true,
            insuranceMemberId: true,
            copayPercentage: true,
            copayFixedCap: true,
            insuranceProvider: { select: { isActive: true, nameEn: true, nameAr: true } },
            insurancePolicy: {
                select: {
                    copayType: true,
                    copayValue: true,
                    maxPatientShare: true,
                    expiryDate: true,
                    isActive: true,
                },
            },
        },
    },
    doctor: {
        select: {
            fullNameEn: true,
            fullNameAr: true,
            professionalRank: true,
            consultationFee: true,
        },
    },
    clinic: { select: { nameEn: true, nameAr: true } },
} satisfies Prisma.AppointmentSelect;

type UnpaidVisit = Prisma.AppointmentGetPayload<{ select: typeof unpaidVisitSelect }>;

/**
 * Estimated patient share for an unpaid visit, from the contract / policy on file. The live NPHIES
 * check only runs when the cashier opens "Collect & Issue", so this is flagged `estimated`.
 */
function estimatePatientShareCents(visit: UnpaidVisit, feeC: number, today: string): number {
    const patient = visit.patient;
    const provider = patient.insuranceProvider;

    const insured =
        patient.insuranceProviderId !== null &&
        provider !== null &&
        provider.isActive &&
        (patient.insuranceMemberId?.trim() ?? "") !== "";

    if (!insured) return feeC;

    let copay: CopayRule | null = null;
    const policy = patient.insurancePolicy;

    if (policy) {
        if (!policy.isActive) return feeC;
        if (policy.expiryDate && policy.expiryDate.toISOString().slice(0, 10) < today) return feeC;

        const value = Number(policy.copayValue.toString());

        if (Number.isFinite(value) && value >= 0) {
            copay = {
                type: policy.copayType,
                value,
                cap: policy.maxPatientShare !== null ? Number(policy.maxPatientShare.toString()) : null,
            };
        }
    }

    if (!copay && patient.copayPercentage !== null) {
        copay = {
            type: "PERCENTAGE",
            value: Number(patient.copayPercentage.toString()),
            cap: patient.copayFixedCap !== null ? Number(patient.copayFixedCap.toString()) : null,
        };
    }

    return copay ? patientShareCents(feeC, copay) : feeC;
}

function round2(value: number): number {
    return Math.round(value * 100) / 100;
}

async function buildRows(
    ctx: Ctx,
    date: string,
    today: string,
): Promise<{ rows: BillingRow[]; truncated: boolean; rangeFrom: string; rangeTo: string }> {
    const rangeFrom = addDaysToDateString(date, -(WINDOW_DAYS - 1));
    const parsedTo = parseDateString(date);
    const parsedFrom = parseDateString(rangeFrom);
    const parsedToday = parseDateString(today);

    if (!parsedTo || !parsedFrom || !parsedToday) {
        throw new ActionFailure("Select a valid date.", "INVALID_DATE");
    }

    const start = dayRange(parsedFrom, ctx.timezone).start;
    const end = dayRange(parsedTo, ctx.timezone).end;
    const todayWindow = dayRange(parsedToday, ctx.timezone);
    const nowMs = Date.now();

    // Unpaid visits only exist for today (the payment gate only settles today's visits).
    const unpaidPromise: Promise<UnpaidVisit[]> =
        date === today
            ? prisma.appointment.findMany({
                where: {
                    organizationId: ctx.organizationId,
                    clinicId: { in: ctx.clinicIds },
                    scheduledAt: { gte: todayWindow.start, lt: todayWindow.end },
                    status: { in: AWAITING_CHECK_IN_STATUSES },
                    invoices: { none: SETTLED_INVOICE_FILTER },
                },
                orderBy: [{ scheduledAt: "desc" }, { id: "asc" }],
                take: ROW_CAP + 1,
                select: unpaidVisitSelect,
            })
            : Promise.resolve([]);

    const [transmissions, unpaidVisits] = await Promise.all([
        prisma.zatcaTransmission.findMany({
            where: {
                organizationId: ctx.organizationId,
                invoiceId: { not: null },
                submittedAt: { gte: start, lt: end },
                invoice: { is: { clinicId: { in: ctx.clinicIds } } },
            },
            orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
            take: ROW_CAP + 1,
            select: transmissionSelect,
        }),
        unpaidPromise,
    ]);

    const truncated = transmissions.length > ROW_CAP || unpaidVisits.length > ROW_CAP;

    // One row per invoice: the newest transmission (rows are ordered newest first).
    const seenInvoices = new Set<string>();
    const latest: typeof transmissions = [];

    for (const transmission of transmissions.slice(0, ROW_CAP)) {
        if (!transmission.invoiceId || !transmission.invoice) continue;
        if (seenInvoices.has(transmission.invoiceId)) continue;

        seenInvoices.add(transmission.invoiceId);
        latest.push(transmission);
    }

    const parsedMessages = latest.map((transmission) =>
        parseTransmissionMessages(transmission.messages),
    );

    const claimReferences = [
        ...new Set(
            parsedMessages
                .map((parsedItem) => parsedItem.receipt?.claim?.reference ?? parsedItem.receipt?.claimReference ?? null)
                .filter((reference): reference is string => reference !== null && reference !== ""),
        ),
    ];

    const liveClaims = await loadClaimStatuses(ctx, claimReferences);
    const rows: BillingRow[] = [];

    latest.forEach((transmission, index) => {
        const invoice = transmission.invoice;
        const info = parsedMessages[index];

        if (!invoice || !info) return;

        const receipt = info.receipt;
        const doctor = invoice.appointment?.doctor ?? null;
        const consultation = doctor ? CONSULTATION_ITEMS[doctor.professionalRank] : null;
        const isSaudi = receipt ? receipt.isSaudi : invoice.patient.identityType === "NATIONAL_ID";

        const gross = receipt ? receipt.consultationFee : Number(invoice.subTotal.toString());
        const insuranceShare = receipt ? receipt.insuranceShare : 0;
        const patientShare = receipt ? receipt.patientShare : Number(invoice.subTotal.toString());
        const vatAmount = receipt ? receipt.vatAmount : Number(invoice.vatAmount.toString());
        const patientNet = receipt ? receipt.totalPaid : Number(invoice.grandTotal.toString());
        const vatRate = invoice.vatExempt ? 0 : Number(invoice.vatRate.toString());

        const zatcaStatus: ZatcaStatusValue = transmission.status;
        let displayStatus: BillingDisplayStatus;

        if (zatcaStatus === "REPORTED" || zatcaStatus === "CLEARED") {
            displayStatus = "PAID_REPORTED";
        } else if (zatcaStatus === "REJECTED") {
            displayStatus = "ZATCA_ERROR";
        } else {
            displayStatus =
                nowMs - transmission.submittedAt.getTime() > ZATCA_STALE_PENDING_MS
                    ? "ZATCA_ERROR"
                    : "ZATCA_SYNCING";
        }

        const claimReference = receipt?.claim?.reference ?? receipt?.claimReference ?? null;
        const storedClaim = receipt?.claim?.status ?? null;
        const claimStatus = resolveClaimStatus(
            storedClaim,
            claimReference ? liveClaims.get(claimReference) : undefined,
        );

        const invoiceNumber = receipt?.invoiceNumber ?? transmission.invoiceRef;
        const rowAt = receipt?.issuedAt ?? invoice.createdAt.toISOString();
        const nameEn = receipt?.patientNameEn ?? invoice.patient.fullNameEn;
        const nameAr = receipt?.patientNameAr ?? invoice.patient.fullNameAr;
        const serviceEn = receipt?.itemNameEn ?? consultation?.en ?? "—";
        const serviceAr = receipt?.itemNameAr ?? consultation?.ar ?? "—";
        const doctorEn = receipt?.doctorNameEn || doctor?.fullNameEn || "—";
        const doctorAr = receipt?.doctorNameAr || doctor?.fullNameAr || "—";

        rows.push({
            rowKey: `invoice:${invoice.id}`,
            kind: "INVOICE",
            invoiceId: invoice.id,
            invoiceNumber,
            appointmentId: invoice.appointmentId,
            at: rowAt,
            day: zonedDateString(new Date(rowAt), ctx.timezone),
            patientNameEn: nameEn,
            patientNameAr: nameAr,
            nationalIdMasked: maskNationalId(invoice.patient.nationalId),
            fileNumber: invoice.patient.fileNumber,
            isSaudi,
            serviceNameEn: serviceEn,
            serviceNameAr: serviceAr,
            doctorNameEn: doctorEn,
            doctorNameAr: doctorAr,
            gross: round2(gross),
            insuranceShare: round2(insuranceShare),
            patientShare: round2(patientShare),
            vatRate,
            vatAmount: round2(vatAmount),
            patientNet: round2(patientNet),
            estimated: false,
            billingMode: receipt?.billingMode ?? "CASH",
            paymentMethod: info.paymentMethod,
            zatcaStatus,
            zatcaMessage: displayStatus === "ZATCA_ERROR" ? info.errorText : null,
            displayStatus,
            canRetryZatca: displayStatus === "ZATCA_ERROR" && info.envelope !== null,
            claimStatus,
            claimReference,
            searchText: [
                invoiceNumber,
                nameEn,
                nameAr,
                invoice.patient.nationalId.trim(),
                invoice.patient.fileNumber,
                serviceEn,
                doctorEn,
                doctorAr,
            ]
                .join(" ")
                .toLowerCase(),
        });
    });

    for (const visit of unpaidVisits.slice(0, ROW_CAP)) {
        const patient = visit.patient;
        const feeC = toCents(visit.doctor.consultationFee);
        const patientC = estimatePatientShareCents(visit, feeC, today);
        const isSaudi = patient.identityType === "NATIONAL_ID";
        const vatRate = isSaudi ? 0 : VAT_RATE_STANDARD;
        const vatC = Math.round((patientC * vatRate) / 100);
        const item = CONSULTATION_ITEMS[visit.doctor.professionalRank];

        rows.push({
            rowKey: `visit:${visit.id}`,
            kind: "UNPAID_VISIT",
            invoiceId: null,
            invoiceNumber: null,
            appointmentId: visit.id,
            at: visit.scheduledAt.toISOString(),
            day: zonedDateString(visit.scheduledAt, ctx.timezone),
            patientNameEn: patient.fullNameEn,
            patientNameAr: patient.fullNameAr,
            nationalIdMasked: maskNationalId(patient.nationalId),
            fileNumber: patient.fileNumber,
            isSaudi,
            serviceNameEn: item.en,
            serviceNameAr: item.ar,
            doctorNameEn: visit.doctor.fullNameEn,
            doctorNameAr: visit.doctor.fullNameAr,
            gross: fromCents(feeC),
            insuranceShare: fromCents(feeC - patientC),
            patientShare: fromCents(patientC),
            vatRate,
            vatAmount: fromCents(vatC),
            patientNet: fromCents(patientC + vatC),
            estimated: true,
            billingMode: feeC - patientC > 0 ? "INSURED" : "CASH",
            paymentMethod: null,
            zatcaStatus: null,
            zatcaMessage: null,
            displayStatus: "PENDING_PAYMENT",
            canRetryZatca: false,
            claimStatus: null,
            claimReference: null,
            searchText: [
                patient.fullNameEn,
                patient.fullNameAr,
                patient.nationalId.trim(),
                patient.fileNumber,
                patient.phone ?? "",
                item.en,
                visit.doctor.fullNameEn,
                visit.doctor.fullNameAr,
                visit.clinic.nameEn,
                visit.clinic.nameAr,
            ]
                .join(" ")
                .toLowerCase(),
        });
    }

    rows.sort((a, b) => b.at.localeCompare(a.at) || a.rowKey.localeCompare(b.rowKey));

    return { rows, truncated, rangeFrom, rangeTo: date };
}

function resolveRequestedDate(ctx: Ctx, input: { date?: string } | undefined): {
    today: string;
    date: string;
} {
    const today = zonedDateString(new Date(), ctx.timezone);
    const requested = cleanText(input?.date);
    const date = requested === "" || requested > today ? today : requested;

    if (parseDateString(date) === null) {
        throw new ActionFailure("Select a valid date.", "INVALID_DATE");
    }

    return { today, date };
}

/* -------------------------------------------------------------------------- */
/* Queries                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Everything the Billing page shows for one day: paid invoices (with their ZATCA outcome, payment
 * method and NPHIES claim state) and visits still awaiting payment. KPI totals are derived on the
 * client from these rows so that optimistic updates keep the summary cards consistent.
 */
export async function getBillingSnapshotAction(input?: {
    date?: string;
}): Promise<BillingActionResult<BillingSnapshot>> {
    return withSession("getBillingSnapshotAction", async (ctx) => {
        const { today, date } = resolveRequestedDate(ctx, input);

        // Resolve claims that NPHIES left under review (bounded: never delays the snapshot for long).
        await pollWithinBudget(ctx);

        const [built, readiness] = await Promise.all([
            buildRows(ctx, date, today),
            safeReadiness(ctx),
        ]);

        return {
            success: true,
            data: {
                organizationId: ctx.organizationId,
                timezone: ctx.timezone,
                today,
                date,
                rangeFrom: built.rangeFrom,
                rangeTo: built.rangeTo,
                generatedAt: new Date().toISOString(),
                nphiesMode: currentNphiesMode(),
                zatca: readiness,
                rows: built.rows,
                truncated: built.truncated,
            },
        };
    });
}

export async function searchBillingPatientsAction(
    query: string,
): Promise<BillingActionResult<BillingPatientRow[]>> {
    return withSession("searchBillingPatientsAction", async (ctx) => {
        const term = cleanText(query).slice(0, 80);

        if (term.length < 2) return { success: true, data: [] };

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
            select: {
                id: true,
                fileNumber: true,
                nationalId: true,
                identityType: true,
                fullNameEn: true,
                fullNameAr: true,
                phone: true,
            },
        });

        return {
            success: true,
            data: rows.map((row) => ({
                id: row.id,
                fileNumber: row.fileNumber,
                nationalIdMasked: maskNationalId(row.nationalId),
                fullNameEn: row.fullNameEn,
                fullNameAr: row.fullNameAr,
                phone: row.phone,
                isSaudi: row.identityType === "NATIONAL_ID",
            })),
        };
    });
}

/** Active services + doctors of the tenant for the Direct Invoice modal. */
export async function getDirectInvoiceOptionsAction(): Promise<
    BillingActionResult<DirectInvoiceOptions>
> {
    return withSession("getDirectInvoiceOptionsAction", async (ctx) => {
        const [services, doctors, readiness] = await Promise.all([
            prisma.service.findMany({
                where: {
                    organizationId: ctx.organizationId,
                    clinicId: { in: ctx.clinicIds },
                    isActive: true,
                },
                orderBy: [{ nameEn: "asc" }, { id: "asc" }],
                take: OPTIONS_CAP,
                select: {
                    id: true,
                    clinicId: true,
                    code: true,
                    nameAr: true,
                    nameEn: true,
                    basePrice: true,
                    vatRate: true,
                    vatCategory: true,
                    clinic: { select: { nameEn: true, nameAr: true, isActive: true } },
                },
            }),
            prisma.doctor.findMany({
                where: {
                    organizationId: ctx.organizationId,
                    clinicId: { in: ctx.clinicIds },
                    isActive: true,
                },
                orderBy: [{ fullNameEn: "asc" }, { id: "asc" }],
                take: OPTIONS_CAP,
                select: {
                    id: true,
                    clinicId: true,
                    fullNameAr: true,
                    fullNameEn: true,
                    specialtyAr: true,
                    specialtyEn: true,
                },
            }),
            safeReadiness(ctx),
        ]);

        const serviceOptions: DirectServiceOption[] = services
            .filter((service) => service.clinic.isActive && toCents(service.basePrice) > 0)
            .map((service) => ({
                id: service.id,
                clinicId: service.clinicId,
                clinicNameEn: service.clinic.nameEn,
                clinicNameAr: service.clinic.nameAr,
                code: service.code,
                nameEn: service.nameEn,
                nameAr: service.nameAr,
                priceExVat: Number(service.basePrice.toString()),
                vatCategory: service.vatCategory,
                vatRate: Number(service.vatRate.toString()),
            }));

        const doctorOptions: DirectDoctorOption[] = [];

        for (const doctor of doctors) {
            if (doctor.clinicId === null) continue;

            doctorOptions.push({
                id: doctor.id,
                clinicId: doctor.clinicId,
                fullNameAr: doctor.fullNameAr,
                fullNameEn: doctor.fullNameEn,
                specialtyAr: doctor.specialtyAr,
                specialtyEn: doctor.specialtyEn,
            });
        }

        return {
            success: true,
            data: {
                services: serviceOptions,
                doctors: doctorOptions,
                zatcaReady: readiness.ready,
                zatcaEnvironment: readiness.environment,
            },
        };
    });
}

/* -------------------------------------------------------------------------- */
/* Collect & Issue (delegates to the Front Desk settlement pipeline)          */
/* -------------------------------------------------------------------------- */

/**
 * Fee -> NPHIES / contract coverage -> ZATCA VAT quote for a visit awaiting payment. Read-only: the
 * visit stays SCHEDULED.
 */
export async function getBillingQuoteAction(
    appointmentId: string,
): Promise<BillingActionResult<CheckInQuote>> {
    const result = await getCheckInQuoteAction(cleanText(appointmentId));

    return result;
}

/**
 * Collects the patient's share and issues the invoice: the signed ZATCA Phase 2 Simplified Tax
 * Invoice is reported, the visit enters the waiting room and, for an insured patient, the insurer's
 * share is submitted to NPHIES (`@/lib/nphies`, NPHIES_MODE) as a FHIR R4 claim. A claim failure never
 * undoes the payment: it is stored as a FAILED claim and can be retried (retryClaimAction).
 */
export async function collectAndIssueAction(
    input: SettleCheckInInput,
): Promise<BillingActionResult<SettlementReceipt>> {
    const result = await settleCheckInPaymentAction(input);

    if (result.success) revalidateBilling();

    return result;
}

/** Re-sends the NPHIES claim of a paid, insured invoice whose claim could not be submitted. */
export async function retryClaimAction(
    invoiceId: string,
): Promise<BillingActionResult<ClaimSummary>> {
    const result = await retryClaimSubmissionAction(cleanText(invoiceId));

    if (result.success) revalidateBilling();

    return result;
}

/** Polls claims that NPHIES left under review (Task / status check). */
export async function syncClaimsAction(): Promise<BillingActionResult<{ polled: number }>> {
    return withSession("syncClaimsAction", async (ctx) => {
        const polled = await pollWithinBudget(ctx);

        revalidateBilling();

        return { success: true, data: { polled } };
    });
}

/* -------------------------------------------------------------------------- */
/* Direct invoice                                                             */
/* -------------------------------------------------------------------------- */

interface DirectAmounts {
    feeC: number;
    vatC: number;
    totalC: number;
    vatRate: number;
    exempt: boolean;
}

/**
 * VAT of a direct (cash) invoice, decided by the server:
 *  - Saudi citizen + service flagged CITIZEN_MEDICAL_EXEMPT -> 0% (VATEX-SA-HEA);
 *  - everyone else -> the service's configured rate (15% when unset).
 */
function computeDirectAmounts(
    feeC: number,
    isSaudi: boolean,
    service: { vatCategory: VatCategory; vatRate: Prisma.Decimal },
): DirectAmounts {
    const exempt = isSaudi && service.vatCategory === "CITIZEN_MEDICAL_EXEMPT";
    const configured = Number(service.vatRate.toString());
    const vatRate = exempt ? 0 : configured > 0 ? configured : VAT_RATE_STANDARD;
    const vatC = Math.round((feeC * vatRate) / 100);

    return { feeC, vatC, totalC: feeC + vatC, vatRate, exempt };
}

/**
 * Creates a cash-basis Simplified Tax Invoice without a visit: pre-flight certificate check,
 * tenant-scoped UUID / ICV / PIH reservation, UBL XML + signature + Phase 2 QR, ZATCA reporting and
 * persistence of the receipt snapshot (payment method included). When ZATCA does not accept the
 * invoice, the signed XML is kept so the invoice can be re-sent with "Retry Sync".
 */
export async function createDirectInvoiceAction(
    input: CreateDirectInvoiceInput,
): Promise<BillingActionResult<SettlementReceipt>> {
    return withSession("createDirectInvoiceAction", async (ctx) => {
        const patientId = cleanText(input?.patientId);
        const serviceId = cleanText(input?.serviceId);
        const doctorId = cleanText(input?.doctorId);
        const method = input?.paymentMethod;
        const expectedTotal = Number(input?.expectedTotalDue);

        if (!validUuid(patientId)) return invalid("Select a patient.", "INVALID_PATIENT");
        if (!validUuid(serviceId)) return invalid("Select a service.", "INVALID_SERVICE");
        if (!validUuid(doctorId)) return invalid("Select a doctor.", "INVALID_DOCTOR");

        if (!(PAYMENT_METHODS as readonly string[]).includes(method)) {
            return invalid("Select Cash or Mada / POS.", "INVALID_PAYMENT_METHOD");
        }

        // Pre-flight: a reporting-ready certificate must exist for ZATCA_ENV.
        const environment = resolveZatcaEnvironment();
        const credentialCheck = await checkReportingCredential(ctx.organizationId, environment);

        if (!credentialCheck.ok) {
            throw new ActionFailure(credentialCheck.message, credentialCheck.code);
        }

        const material = await loadSigningMaterial(ctx.organizationId, environment);
        const seller = withCertificateVat(await loadSellerProfile(ctx), material);

        const [patient, service] = await Promise.all([
            prisma.patient.findFirst({
                where: {
                    id: patientId,
                    organizationId: ctx.organizationId,
                    clinicId: { in: ctx.clinicIds },
                },
                select: {
                    id: true,
                    fileNumber: true,
                    nationalId: true,
                    identityType: true,
                    fullNameEn: true,
                    fullNameAr: true,
                },
            }),
            prisma.service.findFirst({
                where: {
                    id: serviceId,
                    organizationId: ctx.organizationId,
                    clinicId: { in: ctx.clinicIds },
                    isActive: true,
                },
                select: {
                    id: true,
                    clinicId: true,
                    code: true,
                    nameAr: true,
                    nameEn: true,
                    basePrice: true,
                    vatRate: true,
                    vatCategory: true,
                    clinic: { select: { nameEn: true, nameAr: true } },
                },
            }),
        ]);

        if (!patient) return invalid("The selected patient was not found.", "PATIENT_NOT_FOUND");
        if (!service) return invalid("The selected service is not available.", "SERVICE_NOT_AVAILABLE");

        const doctor = await prisma.doctor.findFirst({
            where: {
                id: doctorId,
                organizationId: ctx.organizationId,
                clinicId: service.clinicId,
                isActive: true,
            },
            select: {
                id: true,
                fullNameAr: true,
                fullNameEn: true,
                specialtyAr: true,
                specialtyEn: true,
            },
        });

        if (!doctor) return invalid("The selected doctor is not available.", "DOCTOR_NOT_AVAILABLE");

        const feeC = toCents(service.basePrice);

        if (feeC <= 0) {
            return invalid("This service has no price configured.", "FEE_NOT_CONFIGURED");
        }

        const isSaudi = patient.identityType === "NATIONAL_ID";
        const amounts = computeDirectAmounts(feeC, isSaudi, service);

        if (!Number.isFinite(expectedTotal) || toCents(expectedTotal) !== amounts.totalC) {
            return invalid(
                "The amount due changed. Review the updated total and confirm again.",
                "PRICE_CHANGED",
            );
        }

        const buyerName = patient.fullNameAr || patient.fullNameEn;
        const buyerId: ZatcaBuyerIdentification = {
            scheme: isSaudi ? "NAT" : "IQA",
            value: patient.nationalId.trim(),
        };

        // Reserve the tenant-scoped UUID / ICV / PIH and sign the invoice. The invoice exists but
        // is NOT settled yet: its transmission is PENDING until ZATCA answers.
        const reserved = await withInvoiceRetry(() =>
            prisma.$transaction(
                async (tx) => {
                    const [highestCounter, previousTransmission] = await Promise.all([
                        maxInvoiceCounter(tx, ctx),
                        tx.zatcaTransmission.findFirst({
                            where: {
                                organizationId: ctx.organizationId,
                                environment,
                                invoiceHash: { not: null },
                            },
                            orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
                            select: { invoiceHash: true },
                        }),
                    ]);

                    const counter = highestCounter + 1;
                    const previousHash = previousTransmission?.invoiceHash ?? ZATCA_GENESIS_PIH;
                    const invoiceUuid = randomUUID();
                    const issuedAt = new Date();
                    const year = zonedParts(issuedAt, ctx.timezone).year;
                    const invoiceNumber = `INV-${year}-${String(counter).padStart(5, "0")}`;

                    const signed = buildSignedSimplifiedInvoice(
                        {
                            uuid: invoiceUuid,
                            invoiceNumber,
                            icv: counter,
                            pih: previousHash,
                            issuedAt,
                            seller,
                            buyerName,
                            buyerId,
                            paymentMethod: method,
                            itemCode: service.code,
                            itemNameAr: service.nameAr,
                            itemNameEn: service.nameEn,
                            feeC: amounts.feeC,
                            insuranceC: 0,
                            patientC: amounts.feeC,
                            vatC: amounts.vatC,
                            vatRate: amounts.vatRate,
                            vatExempt: amounts.exempt,
                        },
                        material,
                    );

                    const invoice = await tx.invoice.create({
                        data: {
                            organizationId: ctx.organizationId,
                            clinicId: service.clinicId,
                            patientId: patient.id,
                            invoiceUuid,
                            invoiceCounter: counter,
                            previousInvoiceHash: previousHash,
                            subTotal: centsToDecimal(amounts.feeC),
                            vatRate: amounts.vatRate.toFixed(2),
                            vatAmount: centsToDecimal(amounts.vatC),
                            grandTotal: centsToDecimal(amounts.totalC),
                            vatExempt: amounts.exempt,
                        },
                        select: { id: true },
                    });

                    const transmission = await tx.zatcaTransmission.create({
                        data: {
                            organizationId: ctx.organizationId,
                            invoiceId: invoice.id,
                            invoiceRef: invoiceNumber,
                            invoiceUuid,
                            invoiceType: "SIMPLIFIED_B2C",
                            isInsurance: false,
                            payerName: null,
                            environment,
                            status: ZatcaResponseStatus.PENDING,
                            invoiceHash: signed.invoiceHash,
                            messages: [],
                        },
                        select: { id: true },
                    });

                    return {
                        invoiceId: invoice.id,
                        transmissionId: transmission.id,
                        invoiceUuid,
                        invoiceNumber,
                        counter,
                        issuedAt,
                        signed,
                    };
                },
                {
                    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
                    maxWait: 10_000,
                    timeout: 20_000,
                },
            ),
        );

        const address = sellerAddress(seller);

        const buildReceipt = (status: ZatcaStatusValue): SettlementReceipt => ({
            appointmentId: "",
            status: AppointmentStatus.COMPLETED,
            scheduledAt: reserved.issuedAt.toISOString(),
            invoiceId: reserved.invoiceId,
            invoiceNumber: reserved.invoiceNumber,
            invoiceUuid: reserved.invoiceUuid,
            invoiceCounter: reserved.counter,
            issuedAt: reserved.issuedAt.toISOString(),
            paymentMethod: method,
            currency: "SAR",
            zatcaStatus: status,
            zatcaEnvironment: environment,
            sellerNameAr: seller.nameAr,
            sellerNameEn: seller.nameEn,
            sellerVatNumber: seller.vatNumber,
            sellerCrNumber: seller.crNumber,
            sellerLogoUrl: null,
            sellerPhone: seller.phone,
            sellerAddressAr: address.ar,
            sellerAddressEn: address.en,
            patientNameEn: patient.fullNameEn,
            patientNameAr: patient.fullNameAr,
            fileNumber: patient.fileNumber,
            nationalIdMasked: maskNationalId(patient.nationalId),
            isSaudi,
            doctorNameEn: doctor.fullNameEn,
            doctorNameAr: doctor.fullNameAr,
            specialtyEn: doctor.specialtyEn,
            specialtyAr: doctor.specialtyAr,
            clinicNameEn: service.clinic.nameEn,
            clinicNameAr: service.clinic.nameAr,
            billingMode: "CASH",
            insuranceConverted: false,
            payerNameEn: null,
            payerNameAr: null,
            policyNumber: null,
            policyName: null,
            copay: null,
            itemCode: service.code,
            itemNameAr: service.nameAr,
            itemNameEn: service.nameEn,
            consultationFee: fromCents(amounts.feeC),
            insuranceShare: 0,
            patientShare: fromCents(amounts.feeC),
            vatRate: amounts.vatRate,
            vatAmount: fromCents(amounts.vatC),
            totalPaid: fromCents(amounts.totalC),
            vatExempt: amounts.exempt,
            qrPayload: reserved.signed.qrPayload,
            claimReference: null,
            claim: null,
        });

        // Report to ZATCA (outside any database transaction).
        const report = await reportSimplifiedInvoice({
            material,
            uuid: reserved.invoiceUuid,
            invoiceHash: reserved.signed.invoiceHash,
            xmlBase64: reserved.signed.xmlBase64,
        });

        const zatcaMessages: unknown[] = Array.isArray(report.messages) ? report.messages : [];

        if (report.outcome !== "REPORTED") {
            const envelope: RetryEnvelope = {
                signedXmlBase64: reserved.signed.xmlBase64,
                invoiceHash: reserved.signed.invoiceHash,
                receipt: buildReceipt("PENDING"),
                paymentMethod: method,
            };

            try {
                await prisma.zatcaTransmission.updateMany({
                    where: { id: reserved.transmissionId, organizationId: ctx.organizationId },
                    data: {
                        status:
                            report.outcome === "REJECTED"
                                ? ZatcaResponseStatus.REJECTED
                                : ZatcaResponseStatus.PENDING,
                        httpStatus: report.httpStatus,
                        zatcaRequestId: report.requestId,
                        respondedAt: new Date(),
                        messages: toJson([...zatcaMessages, retryElement(envelope)]),
                    },
                });
            } catch (error) {
                console.error("[createDirectInvoiceAction] could not log the failed report", error);
            }

            revalidateBilling();

            throw new ActionFailure(
                report.reason ?? "ZATCA did not accept the invoice.",
                report.outcome === "REJECTED" ? "ZATCA_REJECTED" : "ZATCA_UNREACHABLE",
            );
        }

        const receipt = buildReceipt("REPORTED");

        await prisma.zatcaTransmission.updateMany({
            where: { id: reserved.transmissionId, organizationId: ctx.organizationId },
            data: {
                status: ZatcaResponseStatus.REPORTED,
                httpStatus: report.httpStatus,
                zatcaRequestId: report.requestId,
                respondedAt: new Date(),
                messages: toJson({
                    receipt,
                    signedXmlBase64: reserved.signed.xmlBase64,
                    invoiceHash: reserved.signed.invoiceHash,
                    mock: report.mock,
                    zatcaMessages,
                    paymentMethod: method,
                }),
            },
        });

        await writeAudit(ctx, {
            actionType: AuditActionType.CREATE,
            targetTable: "invoices",
            recordId: reserved.invoiceId,
            clinicId: service.clinicId,
            metadata: {
                source: "billing-direct-invoice",
                invoiceNumber: reserved.invoiceNumber,
                serviceId: service.id,
                doctorId: doctor.id,
                paymentMethod: method,
                totalPaid: centsToDecimal(amounts.totalC),
                zatcaEnvironment: environment,
            },
        });

        const logoUrl = await safeLogoUrl(ctx);

        revalidateBilling();

        return { success: true, data: { ...receipt, sellerLogoUrl: logoUrl } };
    });
}

/* -------------------------------------------------------------------------- */
/* ZATCA retry                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Re-reports a stored signed invoice (identical XML and hash, so the PIH chain is untouched).
 * Only invoices that carry the BILLING_RETRY envelope can be re-sent.
 */
async function retryStoredInvoice(ctx: Ctx, invoiceId: string): Promise<ZatcaRetryResult> {
    const lockKey = `${ctx.organizationId}:${invoiceId}`;

    if (zatcaRetryLocks.has(lockKey)) {
        throw new ActionFailure("This invoice is already being sent. Wait a moment.", "RETRY_IN_PROGRESS");
    }

    zatcaRetryLocks.add(lockKey);

    try {
        const row = await prisma.zatcaTransmission.findFirst({
            where: {
                organizationId: ctx.organizationId,
                invoiceId,
                status: { in: [ZatcaResponseStatus.PENDING, ZatcaResponseStatus.REJECTED] },
            },
            orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
            select: {
                id: true,
                invoiceUuid: true,
                invoiceRef: true,
                environment: true,
                messages: true,
                invoice: { select: { clinicId: true } },
            },
        });

        if (!row || !row.invoice || !ctx.clinicIds.includes(row.invoice.clinicId)) {
            throw new ActionFailure(
                "The requested record could not be found. Refresh and try again.",
                "RECORD_NOT_FOUND",
            );
        }

        const info = parseTransmissionMessages(row.messages);
        const envelope = info.envelope;

        if (!envelope) {
            throw new ActionFailure(
                "This invoice cannot be re-sent automatically. Create a new invoice for the visit.",
                "ZATCA_RETRY_UNAVAILABLE",
            );
        }

        const environment = resolveZatcaEnvironment();

        if (row.environment !== environment) {
            throw new ActionFailure(
                "This invoice was issued for a different ZATCA environment.",
                "ZATCA_ENV_MISMATCH",
            );
        }

        const credentialCheck = await checkReportingCredential(ctx.organizationId, environment);

        if (!credentialCheck.ok) {
            throw new ActionFailure(credentialCheck.message, credentialCheck.code);
        }

        const material = await loadSigningMaterial(ctx.organizationId, environment);

        const report = await reportSimplifiedInvoice({
            material,
            uuid: row.invoiceUuid,
            invoiceHash: envelope.invoiceHash,
            xmlBase64: envelope.signedXmlBase64,
        });

        const zatcaMessages: unknown[] = Array.isArray(report.messages) ? report.messages : [];

        if (report.outcome !== "REPORTED") {
            await prisma.zatcaTransmission.updateMany({
                where: { id: row.id, organizationId: ctx.organizationId },
                data: {
                    status:
                        report.outcome === "REJECTED"
                            ? ZatcaResponseStatus.REJECTED
                            : ZatcaResponseStatus.PENDING,
                    httpStatus: report.httpStatus,
                    zatcaRequestId: report.requestId,
                    respondedAt: new Date(),
                    messages: toJson([...zatcaMessages, retryElement(envelope)]),
                },
            });

            throw new ActionFailure(
                report.reason ?? "ZATCA did not accept the invoice.",
                report.outcome === "REJECTED" ? "ZATCA_REJECTED" : "ZATCA_UNREACHABLE",
            );
        }

        const receipt: SettlementReceipt = {
            ...envelope.receipt,
            zatcaStatus: "REPORTED",
            zatcaEnvironment: environment,
        };

        await prisma.zatcaTransmission.updateMany({
            where: { id: row.id, organizationId: ctx.organizationId },
            data: {
                status: ZatcaResponseStatus.REPORTED,
                httpStatus: report.httpStatus,
                zatcaRequestId: report.requestId,
                respondedAt: new Date(),
                messages: toJson({
                    receipt,
                    signedXmlBase64: envelope.signedXmlBase64,
                    invoiceHash: envelope.invoiceHash,
                    mock: report.mock,
                    zatcaMessages,
                    paymentMethod: envelope.paymentMethod,
                }),
            },
        });

        await writeAudit(ctx, {
            actionType: AuditActionType.UPDATE,
            targetTable: "zatca_transmissions",
            recordId: row.id,
            clinicId: row.invoice.clinicId,
            metadata: {
                source: "billing-zatca-retry",
                invoiceNumber: row.invoiceRef,
                outcome: "REPORTED",
            },
        });

        return { invoiceId, invoiceNumber: row.invoiceRef, status: "REPORTED" };
    } finally {
        zatcaRetryLocks.delete(lockKey);
    }
}

/** "Retry Sync" on one invoice. */
export async function retryZatcaSyncAction(
    invoiceId: string,
): Promise<BillingActionResult<ZatcaRetryResult>> {
    return withSession("retryZatcaSyncAction", async (ctx) => {
        const id = cleanText(invoiceId);

        if (!validUuid(id)) return invalid("The selected invoice is invalid.", "INVALID_INVOICE");

        const data = await retryStoredInvoice(ctx, id);

        revalidateBilling();

        return { success: true, data };
    });
}

/**
 * The ZATCA card's sync button: re-reports every failed invoice that can be re-sent, re-sends FAILED
 * insurance claims and polls claims that NPHIES left under review. Bounded per call.
 */
export async function syncBillingAction(input?: {
    date?: string;
}): Promise<BillingActionResult<BillingSyncResult>> {
    return withSession("syncBillingAction", async (ctx) => {
        const { today, date } = resolveRequestedDate(ctx, input);
        const { rows } = await buildRows(ctx, date, today);

        const retryable = rows
            .filter((row) => row.canRetryZatca && row.invoiceId !== null)
            .slice(0, SYNC_ZATCA_BATCH);
        const unavailable = rows.filter(
            (row) => row.displayStatus === "ZATCA_ERROR" && !row.canRetryZatca,
        ).length;

        const result: BillingSyncResult = {
            zatcaAttempted: retryable.length,
            zatcaReported: 0,
            zatcaFailed: 0,
            zatcaUnavailable: unavailable,
            claimsAttempted: 0,
            claimsSent: 0,
        };

        for (const row of retryable) {
            if (row.invoiceId === null) continue;

            try {
                await retryStoredInvoice(ctx, row.invoiceId);
                result.zatcaReported++;
            } catch (error) {
                result.zatcaFailed++;

                if (!(error instanceof ActionFailure) && !(error instanceof ZatcaFlowError)) {
                    console.error("[syncBillingAction] zatca retry", error);
                }
            }
        }

        const failedClaims = rows
            .filter((row) => row.claimStatus === "FAILED" && row.invoiceId !== null)
            .slice(0, SYNC_CLAIM_BATCH);

        result.claimsAttempted = failedClaims.length;

        for (const row of failedClaims) {
            if (row.invoiceId === null) continue;

            const claim = await retryClaimSubmissionAction(row.invoiceId);

            if (claim.success && claim.data && claim.data.status !== "FAILED") {
                result.claimsSent++;
            }
        }

        await pollWithinBudget(ctx);

        revalidateBilling();

        return { success: true, data: result };
    });
}