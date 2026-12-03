// app/admin/insurance/payers/actions.ts
// schema.prisma: no changes are required. providerCode and contractExpiryDate are already nullable.
//
// STATUS: this file has NOT been compiled or run. Run `npx tsc --noEmit` and `npm run build` before deploying.
// NOT REVIEWED: the classes/policies, reception and shared insurance modules were not supplied. Check that none of
// them requires providerCode or contractExpiryDate on an active payer. A null expiry date means "never lapsed".
//
// ACTIVATION RULES
// - Activation needs only a NPHIES Payer ID. Provider Code and Contract Expiry Date are optional.
// - Auto-suspend applies only when an expiry date exists AND has passed AND autoSuspendOnExpiry is true.
// - A lapsed contract with auto-suspend on stays blocked until the date is extended, cleared,
//   or auto-suspend is turned off in Contract Settings.
"use server";

import { AuditActionType, PolicyCopayType, Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { prisma } from "@/lib/db/prisma";
import { requirePortalSession } from "@/lib/auth/guard";

/* ------------------------------------------------------------------ */
/* types                                                               */
/* ------------------------------------------------------------------ */

export type PayerField = "nameAr" | "nameEn" | "nphiesPayerId" | "taxNumber";
export type PayerFieldErrors = Partial<Record<PayerField, string>>;

export interface PayerActionResult<T> {
    success: boolean;
    data?: T;
    error?: string;
    code?: string;
    fieldErrors?: PayerFieldErrors;
}

export interface PayerRow {
    id: string;
    nameAr: string;
    nameEn: string;
    nphiesPayerId: string | null;
    taxNumber: string | null;
    isActive: boolean;
    providerCode: string | null;
    contractExpiryDate: string | null;
    autoSuspendOnExpiry: boolean;
    contractFileName: string | null;
    classCount: number;
    /** Always 0 while the payer is inactive or suspended, so the card can never contradict the contract state. */
    activeClassCount: number;
    patientCount: number;
    /** Pre-seeded official NPHIES payer: master data is read-only. */
    isOfficial: boolean;
    createdAt: string;
}

export interface PayerFormInput {
    nameAr: string;
    nameEn: string;
    nphiesPayerId: string;
    taxNumber: string;
}

export interface ContractInput {
    payerId: string;
    /** Optional: null or empty clears the stored code. */
    providerCode: string | null;
    /** Optional (YYYY-MM-DD): null or empty means an open-ended contract. */
    contractExpiryDate: string | null;
    autoSuspendOnExpiry: boolean;
}

export interface GetPayersData {
    payers: PayerRow[];
    missingDirectoryCount: number;
}

/* ------------------------------------------------------------------ */
/* NPHIES directory (transcribed from the supplied list)               */
/* The "*" markers in the source sheet are omitted from the names.     */
/* ------------------------------------------------------------------ */

const NPHIES_DIRECTORY: ReadonlyArray<readonly [string, string, string]> = [
    ["7001571327", "Bupa Arabia for Cooperative Insurance", "شركة بوبا العربية للتأمين التعاوني"],
    ["7000911508", "The Cooperative Company for Cooperative Insurance", "الشركة التعاونية للتأمين التعاوني"],
    ["7001593321", "Al-Rajhi Company for Cooperative Insurance", "شركة الراجحي للتأمين التعاوني"],
    ["7001548317", "The Mediterranean and Gulf Cooperative Insurance and Reinsurance Company (Medgulf)", "شركة المتوسط والخليج للتأمين وإعادة التأمين التعاوني (ميدغلف)"],
    ["7001539720", "Saudi Arabian Cooperative Insurance Company (SAICO)", "الشركة العربية السعوديه للتامين التعاوني (سايكو)"],
    ["7001532279", "Gulf Union Cooperative Insurance Company", "شركة إتحاد الخليج للتأمين التعاوني"],
    ["7001607683", "AXA Cooperative Insurance Company", "شركة اكسا للتأمين التعاوني"],
    ["7001519912", "Malath Cooperative Insurance and Reinsurance Company", "شركة ملاذ للتأمين وإعادة التأمين التعاوني"],
    ["7001527667", "Arabia Insurance Cooperative Company", "شركة التأمين العربية التعاونية"],
    ["7001523724", "Salama Cooperative Insurance Company", "شركة سلامة للتأمين التعاوني"],
    ["7001703672", "Saudi Enaya Cooperative Insurance Company", "شركة عنايه السعوديه للتامين التعاوني"],
    ["7001625891", "Solidarity Saudi Takaful Company", "شركة سوليدرتي السعودية للتكافل"],
    ["7001626717", "Amana Cooperative Insurance Company", "شركة أمانة للتأمين التعاوني"],
    ["7001534275", "The National Company for Cooperative Insurance", "الشركة الاهلية للتأمين التعاوني"],
    ["7001537161", "Allianz Saudi Fransi Cooperative Insurance Company", "شركة اليانز السعودي الفرنسي للتأمين التعاوني"],
    ["7001526578", "Saudi United Cooperative Insurance Company (Walaa)", "الشركة السعودية المتحدة للتأمين التعاوني (ولاء)"],
    ["7001535694", "Allied Cooperative Insurance Group (ACIG)", "شركة المجموعة المتحدة للتأمين التعاوني (اسيج)"],
    ["7001609481", "Global Company for Cooperative Insurance", "الشركة العالمية للتأمين التعاوني"],
    ["7001641419", "Gulf General Company for Cooperative Insurance", "الشركة الخليجية العامة للتامين التعاوني"],
    ["7001544472", "Al Sagr Cooperative Insurance Company", "شركة الصقر للتأمين التعاوني"],
    ["7001549059", "Trade Union Cooperative Insurance Company", "شركة الاتحاد التجاري للتأمين التعاوني"],
    ["7001617724", "Buruj Cooperative Insurance Company", "شركة بروج للتأمين التعاوني"],
    ["7001527816", "Arabian Shield Cooperative Insurance Company", "شركة الدرع العربي للتأمين التعاوني"],
    ["7001559389", "United Cooperative Insurance Company", "الشركة المتحدة للتأمين التعاوني"],
    ["7001727200", "Tokyo Marine Development Corporation", "شركة الأنماء طوكيو مارين"],
];
const DIRECTORY_IDS = new Set(NPHIES_DIRECTORY.map(([id]) => id));

/* ------------------------------------------------------------------ */
/* standardized Saudi network classes (seeded on activation)           */
/* ------------------------------------------------------------------ */

const STANDARD_CLASSES = [
    { standardTier: "VIP", networkName: "VIP", nameEn: "VIP", nameAr: "VIP" },
    { standardTier: "NW1", networkName: "NW1", nameEn: "Class A / Gold", nameAr: "الفئة أ / الذهبية" },
    { standardTier: "NW2", networkName: "NW2", nameEn: "Class B / Silver", nameAr: "الفئة ب / الفضية" },
    { standardTier: "NW3", networkName: "NW3", nameEn: "Class C / Bronze", nameAr: "الفئة ج / البرونزية" },
] as const;

/* ------------------------------------------------------------------ */
/* constants & helpers                                                 */
/* ------------------------------------------------------------------ */

/** Legacy private bucket: only used to clean up contract files that were uploaded before uploads were removed. */
const BUCKET = "insurance-contracts";
const TAX_PATTERN = /^3\d{13}3$/;
const NPHIES_PATTERN = /^[A-Z0-9][A-Z0-9._-]{1,39}$/;
const PROVIDER_CODE_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{1,39}$/;
const EXPIRY_PATTERN = /^20\d{2}-\d{2}-\d{2}$/;
const NAME_PATTERN = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}\s.,&'’()\-/]*$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OFFICIAL_LOCKED_MESSAGE = "Official NPHIES master data cannot be modified.";
const OFFICIAL_ID_MESSAGE = "This NPHIES Payer ID belongs to an official payer. Import the NPHIES directory instead.";
const NPHIES_REQUIRED_MESSAGE = "Add the NPHIES Payer ID before activating.";
const CONTRACT_EXPIRED_MESSAGE =
    "This contract has expired. Extend or clear the expiry date, or turn off auto-suspend.";

/** Both routes render payer/class data (cards show "x of y classes active"), so every mutation refreshes both. */
const PAYERS_PATH = "/admin/insurance/payers";
const POLICIES_PATH = "/admin/insurance/policies";

function revalidateInsurance(): void {
    try {
        revalidatePath(PAYERS_PATH);
        revalidatePath(POLICIES_PATH);
    } catch (error) {
        // Cache invalidation must never turn a committed mutation into a reported failure.
        console.error("[payers] revalidatePath failed", error);
    }
}

const payerSelect = {
    id: true,
    nameAr: true,
    nameEn: true,
    nphiesPayerId: true,
    taxNumber: true,
    isActive: true,
    providerCode: true,
    contractExpiryDate: true,
    autoSuspendOnExpiry: true,
    contractFilePath: true,
    contractFileName: true,
    createdAt: true,
    policies: { select: { isActive: true } },
    _count: { select: { patients: true } },
} satisfies Prisma.InsuranceProviderSelect;

type PayerRecord = Prisma.InsuranceProviderGetPayload<{ select: typeof payerSelect }>;
type Session = Awaited<ReturnType<typeof requirePortalSession>>;

function text(value: unknown): string {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function normalizeDigits(value: string): string {
    return value
        .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function todayInRiyadh(): string {
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Riyadh",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(new Date());
}

function fail<T>(error: string, code = "INVALID_INPUT", fieldErrors?: PayerFieldErrors): PayerActionResult<T> {
    return { success: false, error, code, ...(fieldErrors ? { fieldErrors } : {}) };
}

function notFound<T>(): PayerActionResult<T> {
    return fail("The requested payer could not be found. Refresh and try again.", "RECORD_NOT_FOUND");
}

function isOfficialPayer(nphiesPayerId: string | null): boolean {
    return nphiesPayerId !== null && DIRECTORY_IDS.has(nphiesPayerId);
}

/** A contract without an expiry date is open-ended: it is never expired and never auto-suspended. */
function isLapsed(record: { autoSuspendOnExpiry: boolean; contractExpiryDate: Date | null }): boolean {
    if (!record.contractExpiryDate || !record.autoSuspendOnExpiry) return false;
    return record.contractExpiryDate.toISOString().slice(0, 10) < todayInRiyadh();
}

function mapPayer(record: PayerRecord): PayerRow {
    const operational = record.isActive && !isLapsed(record);

    return {
        id: record.id,
        nameAr: record.nameAr,
        nameEn: record.nameEn,
        nphiesPayerId: record.nphiesPayerId,
        taxNumber: record.taxNumber,
        isActive: record.isActive,
        providerCode: record.providerCode,
        contractExpiryDate: record.contractExpiryDate?.toISOString().slice(0, 10) ?? null,
        autoSuspendOnExpiry: record.autoSuspendOnExpiry,
        contractFileName: record.contractFileName,
        classCount: record.policies.length,
        activeClassCount: operational ? record.policies.filter((item) => item.isActive).length : 0,
        patientCount: record._count.patients,
        isOfficial: isOfficialPayer(record.nphiesPayerId),
        createdAt: record.createdAt.toISOString(),
    };
}

function databaseError<T>(action: string, error: unknown): PayerActionResult<T> {
    console.error(`[${action}]`, error);

    if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === "P2002") {
            return fail("A payer with the same name, NPHIES ID or tax number already exists.", "DUPLICATE_RECORD");
        }
        if (error.code === "P2003") return fail("This payer is still referenced by other records.", "HAS_RELATED_RECORDS");
        if (error.code === "P2025") return notFound();
    }

    return fail("The operation could not be completed. Please try again.", "DATABASE_ERROR");
}

async function withAdmin<T>(
    action: string,
    task: (session: Session) => Promise<PayerActionResult<T>>,
): Promise<PayerActionResult<T>> {
    let session: Session;

    try {
        session = await requirePortalSession("admin");
    } catch (error) {
        console.error(`[${action}] Authorization failed`, error);
        return fail("Your session has expired. Sign in and try again.", "UNAUTHORIZED");
    }

    try {
        return await task(session);
    } catch (error) {
        return databaseError(action, error);
    }
}

/**
 * AuditLog is clinic-scoped by the tenant guard, so a clinic that belongs to the organization is resolved first.
 * Prefers the clinic on the session; otherwise falls back to the organization's first (active) clinic.
 */
async function resolveAuditClinicId(session: Session): Promise<string | null> {
    const { organizationId } = session;
    const sessionClinicId = (session as unknown as { clinicId?: string | null }).clinicId;

    if (typeof sessionClinicId === "string" && UUID_PATTERN.test(sessionClinicId)) {
        const owned = await prisma.clinic.findFirst({
            where: { id: sessionClinicId, organizationId },
            select: { id: true },
        });
        if (owned) return owned.id;
    }

    const fallback = await prisma.clinic.findFirst({
        where: { organizationId },
        select: { id: true },
        orderBy: [{ isActive: "desc" }, { id: "asc" }],
    });

    return fallback?.id ?? null;
}

/** Best-effort audit trail; a logging failure never fails (or falsely reports a failure of) the user's action. */
async function writeAudit(
    session: Session,
    actionType: AuditActionType,
    recordId: string,
    metadata: Prisma.InputJsonValue,
): Promise<void> {
    try {
        const userId = (session as unknown as { userId?: string }).userId;
        if (!userId || !UUID_PATTERN.test(userId)) return;

        const [requestHeaders, clinicId] = await Promise.all([headers(), resolveAuditClinicId(session)]);

        await prisma.auditLog.create({
            data: {
                organizationId: session.organizationId,
                ...(clinicId ? { clinicId } : {}),
                userId,
                actionType,
                targetTable: "insurance_providers",
                recordId,
                ipAddress: requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
                userAgent: requestHeaders.get("user-agent"),
                metadata,
            },
        });
    } catch (error) {
        console.error("[payers] audit log failed", error);
    }
}

function findOwned(organizationId: string, id: string) {
    return UUID_PATTERN.test(id)
        ? prisma.insuranceProvider.findFirst({ where: { id, organizationId }, select: payerSelect })
        : Promise.resolve(null);
}

type Tx = Omit<typeof prisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">;

/** Creates the four standard network classes (inactive, rules not configured). Existing tiers are kept. */
async function seedStandardClasses(
    tx: Tx,
    organizationId: string,
    providerId: string,
): Promise<number> {
    const result = await tx.insurancePolicy.createMany({
        data: STANDARD_CLASSES.map((item) => ({
            organizationId,
            providerId,
            nameEn: item.nameEn,
            nameAr: item.nameAr,
            networkName: item.networkName,
            standardTier: item.standardTier,
            rulesConfigured: false,
            copayType: PolicyCopayType.PERCENTAGE,
            copayValue: new Prisma.Decimal(0),
            isActive: false,
            preApprovalConsultation: false,
            preApprovalServices: false,
        })),
        skipDuplicates: true,
    });

    return result.count;
}

function parsePayer(input: PayerFormInput) {
    const errors: PayerFieldErrors = {};
    let nameAr = text(input?.nameAr).slice(0, 160);
    let nameEn = text(input?.nameEn).slice(0, 160);

    if (!nameAr && !nameEn) {
        errors.nameAr = errors.nameEn = "Enter the insurance company name.";
    } else {
        nameAr ||= nameEn;
        nameEn ||= nameAr;
        if (!NAME_PATTERN.test(nameAr)) errors.nameAr = "The Arabic name contains invalid characters.";
        if (!NAME_PATTERN.test(nameEn)) errors.nameEn = "The English name contains invalid characters.";
    }

    const nphiesPayerId = normalizeDigits(text(input?.nphiesPayerId)).replace(/\s/g, "").toUpperCase();
    if (!NPHIES_PATTERN.test(nphiesPayerId)) errors.nphiesPayerId = "Enter a valid NPHIES Payer ID.";
    else if (DIRECTORY_IDS.has(nphiesPayerId)) errors.nphiesPayerId = OFFICIAL_ID_MESSAGE;

    const taxNumber = normalizeDigits(text(input?.taxNumber)).replace(/[\s-]/g, "");
    if (taxNumber && !TAX_PATTERN.test(taxNumber)) {
        errors.taxNumber = "Enter a valid 15-digit ZATCA number starting and ending with 3.";
    }

    return {
        errors,
        data: { nameAr, nameEn, nphiesPayerId, taxNumber: taxNumber || null },
    };
}

async function findConflicts(
    organizationId: string,
    data: ReturnType<typeof parsePayer>["data"],
    excludeId?: string,
): Promise<PayerFieldErrors> {
    const rows = await prisma.insuranceProvider.findMany({
        where: {
            organizationId,
            ...(excludeId ? { id: { not: excludeId } } : {}),
            OR: [
                { nameEn: { equals: data.nameEn, mode: "insensitive" } },
                { nphiesPayerId: data.nphiesPayerId },
                ...(data.taxNumber ? [{ taxNumber: data.taxNumber }] : []),
            ],
        },
        select: { nameEn: true, nphiesPayerId: true, taxNumber: true },
    });
    const errors: PayerFieldErrors = {};

    for (const row of rows) {
        if (row.nameEn.toLowerCase() === data.nameEn.toLowerCase()) errors.nameEn = "A payer with this English name already exists.";
        if (row.nphiesPayerId === data.nphiesPayerId) errors.nphiesPayerId = "This NPHIES Payer ID is already registered.";
        if (data.taxNumber && row.taxNumber === data.taxNumber) errors.taxNumber = "This tax number is already registered.";
    }

    return errors;
}

function validationFailure<T>(errors: PayerFieldErrors): PayerActionResult<T> {
    const reserved = errors.nphiesPayerId === OFFICIAL_ID_MESSAGE;
    return fail(Object.values(errors)[0]!, reserved ? "OFFICIAL_ID_RESERVED" : "VALIDATION_FAILED", errors);
}

/* ------------------------------------------------------------------ */
/* Supabase Storage (REST, server-side service key only)               */
/* ------------------------------------------------------------------ */

function storage() {
    const url = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL)?.replace(/\/+$/, "");
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

    return url && key
        ? { base: `${url}/storage/v1`, headers: { Authorization: `Bearer ${key}`, apikey: key } }
        : null;
}

async function removeObject(path: string): Promise<void> {
    const config = storage();
    if (!config) return;

    try {
        await fetch(`${config.base}/object/${BUCKET}/${path}`, { method: "DELETE", headers: config.headers });
    } catch (error) {
        console.error("[payers] contract cleanup failed", error);
    }
}

/* ------------------------------------------------------------------ */
/* actions                                                             */
/* ------------------------------------------------------------------ */

export async function getPayersAction(): Promise<PayerActionResult<GetPayersData>> {
    return withAdmin("getPayersAction", async (session) => {
        const rows = await prisma.insuranceProvider.findMany({
            where: { organizationId: session.organizationId },
            select: payerSelect,
            orderBy: [{ isActive: "desc" }, { createdAt: "asc" }, { id: "asc" }],
        });
        const known = new Set(rows.map((row) => row.nphiesPayerId));

        return {
            success: true,
            data: {
                payers: rows.map(mapPayer),
                missingDirectoryCount: NPHIES_DIRECTORY.filter(([id]) => !known.has(id)).length,
            },
        };
    });
}

/** Adds missing directory companies as inactive; existing records are never modified. */
export async function importNphiesDirectoryAction(): Promise<PayerActionResult<{ imported: number }>> {
    return withAdmin("importNphiesDirectoryAction", async (session) => {
        const result = await prisma.insuranceProvider.createMany({
            data: NPHIES_DIRECTORY.map(([nphiesPayerId, nameEn, nameAr]) => ({
                organizationId: session.organizationId,
                nphiesPayerId,
                nameEn,
                nameAr,
                isActive: false,
            })),
            skipDuplicates: true,
        });
        revalidateInsurance();
        await writeAudit(session, AuditActionType.CREATE, session.organizationId, {
            change: "nphies-directory-import",
            imported: result.count,
        });

        return { success: true, data: { imported: result.count } };
    });
}

export async function createPayerAction(
    input: PayerFormInput & { id: string },
): Promise<PayerActionResult<{ payer: PayerRow }>> {
    return withAdmin("createPayerAction", async (session) => {
        if (!UUID_PATTERN.test(text(input?.id))) return fail("The payer identifier is invalid.", "INVALID_ID");

        const { errors, data } = parsePayer(input);
        if (Object.keys(errors).length) return validationFailure(errors);

        const conflicts = await findConflicts(session.organizationId, data);
        if (Object.keys(conflicts).length) return fail(Object.values(conflicts)[0]!, "DUPLICATE_RECORD", conflicts);

        const created = await prisma.insuranceProvider.create({
            data: { ...data, id: input.id, organizationId: session.organizationId, isActive: false },
            select: payerSelect,
        });
        revalidateInsurance();
        await writeAudit(session, AuditActionType.CREATE, created.id, { nameEn: created.nameEn });

        return { success: true, data: { payer: mapPayer(created) } };
    });
}

/** Official NPHIES payers are read-only; only custom companies can be edited. */
export async function updatePayerAction(
    payerId: string,
    input: PayerFormInput,
): Promise<PayerActionResult<{ payer: PayerRow }>> {
    return withAdmin("updatePayerAction", async (session) => {
        const existing = await findOwned(session.organizationId, text(payerId));
        if (!existing) return notFound();
        if (isOfficialPayer(existing.nphiesPayerId)) return fail(OFFICIAL_LOCKED_MESSAGE, "OFFICIAL_LOCKED");

        const { errors, data } = parsePayer(input);
        if (Object.keys(errors).length) return validationFailure(errors);

        const conflicts = await findConflicts(session.organizationId, data, existing.id);
        if (Object.keys(conflicts).length) return fail(Object.values(conflicts)[0]!, "DUPLICATE_RECORD", conflicts);

        const updated = await prisma.insuranceProvider.update({
            where: { id: existing.id, organizationId: session.organizationId },
            data,
            select: payerSelect,
        });
        revalidateInsurance();
        await writeAudit(session, AuditActionType.UPDATE, updated.id, { change: "details" });

        return { success: true, data: { payer: mapPayer(updated) } };
    });
}

/**
 * Saves the optional contract metadata, activates the company and seeds the four standard classes
 * (never overwriting existing ones).
 */
export async function saveContractAction(input: ContractInput): Promise<PayerActionResult<{ payer: PayerRow }>> {
    return withAdmin("saveContractAction", async (session) => {
        const { organizationId } = session;
        const existing = await findOwned(organizationId, text(input?.payerId));
        if (!existing) return notFound();
        if (!existing.nphiesPayerId) return fail(NPHIES_REQUIRED_MESSAGE, "NPHIES_REQUIRED");

        const providerCode = text(input.providerCode).toUpperCase() || null;
        if (providerCode && !PROVIDER_CODE_PATTERN.test(providerCode)) {
            return fail("Enter a valid provider code or leave it empty.", "INVALID_PROVIDER_CODE");
        }

        const expiryText = text(input.contractExpiryDate) || null;
        let expiry: Date | null = null;
        if (expiryText) {
            expiry = new Date(`${expiryText}T00:00:00.000Z`);
            if (
                !EXPIRY_PATTERN.test(expiryText) ||
                Number.isNaN(expiry.getTime()) ||
                expiry.toISOString().slice(0, 10) !== expiryText
            ) {
                return fail("Enter a valid contract expiry date or leave it empty.", "INVALID_EXPIRY");
            }
        }

        if (typeof input.autoSuspendOnExpiry !== "boolean") return fail("The request is invalid.");
        if (isLapsed({ autoSuspendOnExpiry: input.autoSuspendOnExpiry, contractExpiryDate: expiry })) {
            return fail(CONTRACT_EXPIRED_MESSAGE, "CONTRACT_EXPIRED");
        }

        const updated = await prisma.$transaction(async (tx) => {
            await tx.insuranceProvider.update({
                where: { id: existing.id, organizationId },
                data: {
                    providerCode,
                    contractExpiryDate: expiry,
                    autoSuspendOnExpiry: input.autoSuspendOnExpiry,
                    isActive: true,
                },
            });
            await seedStandardClasses(tx, organizationId, existing.id);

            return tx.insuranceProvider.findFirstOrThrow({
                where: { id: existing.id, organizationId },
                select: payerSelect,
            });
        });
        revalidateInsurance();
        await writeAudit(session, AuditActionType.UPDATE, updated.id, {
            change: "contract",
            providerCode,
            contractExpiryDate: expiryText,
            autoSuspendOnExpiry: input.autoSuspendOnExpiry,
        });

        return { success: true, data: { payer: mapPayer(updated) } };
    });
}

/**
 * One-click activation: no contract metadata is required.
 * Activating seeds the standard classes; deactivating switches every class of the company off.
 */
export async function setPayerActiveStatusAction(
    payerId: string,
    isActive: boolean,
): Promise<PayerActionResult<{ payer: PayerRow }>> {
    return withAdmin("setPayerActiveStatusAction", async (session) => {
        const { organizationId } = session;
        if (typeof isActive !== "boolean") return fail("The requested status is invalid.", "INVALID_STATUS");

        const existing = await findOwned(organizationId, text(payerId));
        if (!existing) return notFound();

        if (isActive) {
            if (!existing.nphiesPayerId) return fail(NPHIES_REQUIRED_MESSAGE, "NPHIES_REQUIRED");
            if (isLapsed(existing)) return fail(CONTRACT_EXPIRED_MESSAGE, "CONTRACT_EXPIRED");
        }

        const updated = await prisma.$transaction(async (tx) => {
            await tx.insuranceProvider.update({
                where: { id: existing.id, organizationId },
                data: { isActive },
            });

            if (isActive) {
                await seedStandardClasses(tx, organizationId, existing.id);
            } else {
                await tx.insurancePolicy.updateMany({
                    where: { organizationId, providerId: existing.id, isActive: true },
                    data: { isActive: false },
                });
            }

            return tx.insuranceProvider.findFirstOrThrow({
                where: { id: existing.id, organizationId },
                select: payerSelect,
            });
        });
        revalidateInsurance();
        await writeAudit(session, AuditActionType.UPDATE, updated.id, { change: "status", isActive });

        return { success: true, data: { payer: mapPayer(updated) } };
    });
}

/** Official payers cannot be deleted; custom payers can be deleted when their classes are untouched standard seeds. */
export async function deletePayerAction(payerId: string): Promise<PayerActionResult<{ id: string }>> {
    return withAdmin("deletePayerAction", async (session) => {
        const { organizationId } = session;
        const existing = await findOwned(organizationId, text(payerId));
        if (!existing) return notFound();
        if (isOfficialPayer(existing.nphiesPayerId)) return fail(OFFICIAL_LOCKED_MESSAGE, "OFFICIAL_LOCKED");

        // Patients use ON DELETE SET NULL, so deleting would silently strip their insurance.
        if (existing._count.patients > 0) return fail("This payer has patients. Deactivate it instead.", "HAS_PATIENTS");

        const policies = await prisma.insurancePolicy.findMany({
            where: { organizationId, providerId: existing.id },
            select: {
                id: true,
                isActive: true,
                rulesConfigured: true,
                standardTier: true,
                _count: { select: { patients: true, servicePrices: true } },
            },
        });
        const inUse = policies.some(
            (item) =>
                item.isActive ||
                item.rulesConfigured ||
                item.standardTier === null ||
                item._count.patients > 0 ||
                item._count.servicePrices > 0,
        );
        if (inUse) return fail("Delete this payer's classes first.", "HAS_CLASSES");

        await prisma.$transaction(async (tx) => {
            await tx.insurancePolicy.deleteMany({
                where: { organizationId, providerId: existing.id, id: { in: policies.map((item) => item.id) } },
            });
            await tx.insuranceProvider.delete({ where: { id: existing.id, organizationId } });
        });
        revalidateInsurance();

        // The record is already gone: nothing below may turn this into a failure (the row is read before deleting, never after).
        if (existing.contractFilePath) await removeObject(existing.contractFilePath);
        await writeAudit(session, AuditActionType.DELETE, existing.id, { nameEn: existing.nameEn });

        return { success: true, data: { id: existing.id } };
    });
}