// app/admin/insurance/policies/actions.ts
"use server";

import { AuditActionType, PolicyCopayType, Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { prisma } from "@/lib/db/prisma";
import { requirePortalSession } from "@/lib/auth/guard";

/* ------------------------------------------------------------------ */
/* types                                                               */
/* ------------------------------------------------------------------ */

export type PolicyCopayTypeValue = "PERCENTAGE" | "FIXED_AMOUNT";
export type StandardTierCode = "VIP" | "NW1" | "NW2" | "NW3";

export interface PolicyActionResult<T> {
    success: boolean;
    data?: T;
    error?: string;
    code?: string;
}

export interface PolicyProviderOption {
    id: string;
    nameEn: string;
    nameAr: string;
    nphiesPayerId: string | null;
    providerCode: string | null;
    contractExpiryDate: string | null;
    /** Active and not suspended by an expired contract. */
    isOperational: boolean;
}

export interface PolicyClinicOption {
    id: string;
    nameEn: string;
    nameAr: string;
    isActive: boolean;
}

export interface PolicyRow {
    id: string;
    providerId: string;
    nameEn: string;
    nameAr: string | null;
    /** Internal class code (optional). */
    policyNumber: string | null;
    /** NPHIES network code. */
    networkName: string | null;
    standardTier: StandardTierCode | null;
    /**
     * True only when a local co-pay override (percentage / fixed amount) is saved for the class.
     * False means "no local override": the co-pay is resolved dynamically from the NPHIES eligibility response.
     * It never blocks activating the class.
     */
    rulesConfigured: boolean;
    copayType: PolicyCopayTypeValue;
    copayValue: string;
    maxPatientShare: string | null;
    isActive: boolean;
    preApprovalConsultation: boolean;
    preApprovalServices: boolean;
    excludedClinicIds: string[];
    patientCount: number;
    createdAt: string;
}

export interface GetPoliciesData {
    policies: PolicyRow[];
    providers: PolicyProviderOption[];
    clinics: PolicyClinicOption[];
}

export interface PolicyMutationData {
    policy: PolicyRow;
    /** Rows of the tiers above a standard class (VIP / NW1 / ...) after the change, for the same payer. */
    higherTiers: PolicyRow[];
}

/** Empty strings mean "not set". `copayValue` and `maxPatientShare` are optional local overrides. */
export interface PolicyInput {
    providerId: string;
    nameEn: string;
    nameAr: string;
    policyNumber: string;
    networkName: string;
    copayType: PolicyCopayTypeValue;
    copayValue: string;
    maxPatientShare: string;
    isActive: boolean;
    preApprovalConsultation: boolean;
    preApprovalServices: boolean;
    excludedClinicIds: string[];
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const MAX_POLICIES = 1000;
const STANDARD_TIERS: readonly StandardTierCode[] = ["VIP", "NW1", "NW2", "NW3"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NUMBER_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{2,59}$/;
const NETWORK_PATTERN = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}\s._-]{0,39}$/u;
const DUPLICATE_MESSAGE = "This internal class code is already registered for this payer.";
const DUPLICATE_NETWORK_MESSAGE =
    "This NPHIES network code is already assigned to another class for this insurer. NPHIES eligibility responses return network codes such as NW2, so a duplicate makes rule matching ambiguous.";

/** Both routes render class data (the payers cards show "x of y classes active"), so every mutation refreshes both. */
const POLICIES_PATH = "/admin/insurance/policies";
const PAYERS_PATH = "/admin/insurance/payers";

function revalidateInsurance(): void {
    try {
        revalidatePath(POLICIES_PATH);
        revalidatePath(PAYERS_PATH);
    } catch (error) {
        // Cache invalidation must never turn a committed mutation into a reported failure.
        console.error("[policies] revalidatePath failed", error);
    }
}

const policyInclude = {
    excludedClinics: { select: { clinicId: true } },
    _count: { select: { patients: true } },
} satisfies Prisma.InsurancePolicyInclude;

const providerStatusSelect = {
    id: true,
    isActive: true,
    autoSuspendOnExpiry: true,
    contractExpiryDate: true,
} satisfies Prisma.InsuranceProviderSelect;

type PolicyRecord = Prisma.InsurancePolicyGetPayload<{ include: typeof policyInclude }>;
type Session = Awaited<ReturnType<typeof requirePortalSession>>;

function text(value: unknown): string {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function fail<T>(error: string, code = "INVALID_INPUT"): PolicyActionResult<T> {
    return { success: false, error, code };
}

function notFound<T>(): PolicyActionResult<T> {
    return fail("The requested record could not be found. Refresh and try again.", "RECORD_NOT_FOUND");
}

function todayInRiyadh(): string {
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Riyadh",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(new Date());
}

function isExpiredDate(date: Date | null): boolean {
    return date !== null && date.toISOString().slice(0, 10) < todayInRiyadh();
}

function isOperational(provider: {
    isActive: boolean;
    autoSuspendOnExpiry: boolean;
    contractExpiryDate: Date | null;
}): boolean {
    return provider.isActive && !(provider.autoSuspendOnExpiry && isExpiredDate(provider.contractExpiryDate));
}

/** Tiers ranked above the given one in the standard network hierarchy (VIP > NW1 > NW2 > NW3). */
function higherTierCodes(tier: string | null): StandardTierCode[] {
    const index = STANDARD_TIERS.findIndex((code) => code === tier);
    return index > 0 ? STANDARD_TIERS.slice(0, index) : [];
}

/** Descending coverage hierarchy: VIP, NW1, NW2, NW3, then custom classes (deterministic by name, then id). */
function sortPolicies(rows: PolicyRow[], providerOrder: Map<string, number>): PolicyRow[] {
    const rank = (row: PolicyRow) => {
        const index = row.standardTier ? STANDARD_TIERS.indexOf(row.standardTier) : -1;
        return index === -1 ? STANDARD_TIERS.length : index;
    };

    return [...rows].sort(
        (a, b) =>
            (providerOrder.get(a.providerId) ?? Number.MAX_SAFE_INTEGER) - (providerOrder.get(b.providerId) ?? Number.MAX_SAFE_INTEGER) ||
            rank(a) - rank(b) ||
            a.nameEn.localeCompare(b.nameEn, "en") ||
            a.id.localeCompare(b.id),
    );
}

function parseAmount(value: unknown, max: number): Prisma.Decimal | null {
    const normalized = text(value);
    if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(normalized)) return null;
    const decimal = new Prisma.Decimal(normalized);
    return decimal.greaterThan(max) ? null : decimal;
}

function mapPolicy(record: PolicyRecord): PolicyRow {
    return {
        id: record.id,
        providerId: record.providerId,
        nameEn: record.nameEn,
        nameAr: record.nameAr,
        policyNumber: record.policyNumber,
        networkName: record.networkName,
        standardTier: STANDARD_TIERS.find((code) => code === record.standardTier) ?? null,
        rulesConfigured: record.rulesConfigured,
        copayType: record.copayType,
        copayValue: record.copayValue.toString(),
        maxPatientShare: record.maxPatientShare?.toString() ?? null,
        isActive: record.isActive,
        preApprovalConsultation: record.preApprovalConsultation,
        preApprovalServices: record.preApprovalServices,
        excludedClinicIds: record.excludedClinics.map((item) => item.clinicId),
        patientCount: record._count.patients,
        createdAt: record.createdAt.toISOString(),
    };
}

async function withAdmin<T>(
    action: string,
    task: (session: Session) => Promise<PolicyActionResult<T>>,
): Promise<PolicyActionResult<T>> {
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
        console.error(`[${action}]`, error);

        if (error instanceof Prisma.PrismaClientKnownRequestError) {
            if (error.code === "P2002") return fail(DUPLICATE_MESSAGE, "DUPLICATE_POLICY_NUMBER");
            if (error.code === "P2003") return fail("A linked record is no longer available.", "INVALID_RELATION");
            if (error.code === "P2025") return notFound();
        }

        return fail("The operation could not be completed. Please try again.", "DATABASE_ERROR");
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
                targetTable: "insurance_policies",
                recordId,
                ipAddress: requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
                userAgent: requestHeaders.get("user-agent"),
                metadata,
            },
        });
    } catch (error) {
        console.error("[policies] audit log failed", error);
    }
}

function parseInput(input: PolicyInput) {
    const invalid = (error: string, code: string) => ({ ok: false as const, error, code });

    if (!input || typeof input !== "object") return invalid("Invalid request.", "INVALID_INPUT");

    const providerId = text(input.providerId);
    if (!UUID_PATTERN.test(providerId)) return invalid("Select a valid insurance payer.", "INVALID_PAYER");

    const nameEn = text(input.nameEn);
    const nameAr = text(input.nameAr);
    if (nameEn.length < 2 || nameEn.length > 120 || nameAr.length > 120 || /[<>]/.test(nameEn + nameAr)) {
        return invalid("Enter a valid class name (2–120 characters).", "INVALID_NAME");
    }

    const policyNumber = text(input.policyNumber).toUpperCase();
    if (policyNumber && !NUMBER_PATTERN.test(policyNumber)) {
        return invalid("Enter a valid internal class code.", "INVALID_POLICY_NUMBER");
    }

    const networkName = text(input.networkName).toUpperCase();
    if (!networkName) return invalid("Enter the NPHIES network code.", "NETWORK_REQUIRED");
    if (!NETWORK_PATTERN.test(networkName)) return invalid("Enter a valid NPHIES network code.", "INVALID_NETWORK");

    if (input.copayType !== "PERCENTAGE" && input.copayType !== "FIXED_AMOUNT") {
        return invalid("Select a valid co-pay type.", "INVALID_COPAY_TYPE");
    }
    const isPercentage = input.copayType === "PERCENTAGE";

    // Co-pay is an optional local fallback/override: NPHIES eligibility returns the real co-pay.
    // Empty value => no local override (stored as 0 with rulesConfigured = false).
    let copayValue: Prisma.Decimal = new Prisma.Decimal(0);
    let maxPatientShare: Prisma.Decimal | null = null;
    let hasLocalCopay = false;

    if (text(input.copayValue)) {
        const parsedCopay = parseAmount(input.copayValue, isPercentage ? 100 : 9999999999.99);
        if (!parsedCopay) return invalid("Enter a valid co-pay value.", "INVALID_COPAY_VALUE");
        copayValue = parsedCopay;
        hasLocalCopay = true;

        // A cap only makes sense next to a percentage; it is ignored otherwise.
        if (isPercentage && text(input.maxPatientShare)) {
            maxPatientShare = parseAmount(input.maxPatientShare, 9999999999.99);
            if (!maxPatientShare || maxPatientShare.isZero()) {
                return invalid("The maximum patient share must be greater than 0.", "INVALID_MAX_SHARE");
            }
        }
    }

    const { isActive, preApprovalConsultation, preApprovalServices, excludedClinicIds } = input;
    if ([isActive, preApprovalConsultation, preApprovalServices].some((value) => typeof value !== "boolean")) {
        return invalid("The request is invalid.", "INVALID_INPUT");
    }

    if (
        !Array.isArray(excludedClinicIds) ||
        excludedClinicIds.length > 200 ||
        excludedClinicIds.some((id) => typeof id !== "string" || !UUID_PATTERN.test(id))
    ) {
        return invalid("The clinic exceptions are invalid.", "INVALID_CLINIC");
    }

    return {
        ok: true as const,
        providerId,
        clinicIds: Array.from(new Set(excludedClinicIds)),
        fields: {
            nameEn,
            nameAr: nameAr || null,
            policyNumber: policyNumber || null,
            networkName,
            copayType: isPercentage ? PolicyCopayType.PERCENTAGE : PolicyCopayType.FIXED_AMOUNT,
            copayValue,
            maxPatientShare,
            rulesConfigured: hasLocalCopay,
            isActive,
            preApprovalConsultation,
            preApprovalServices,
        },
    };
}

/** Duplicate internal class code, duplicate NPHIES network code within the payer, or a clinic of another tenant. */
async function findProblem(
    organizationId: string,
    providerId: string,
    policyNumber: string | null,
    networkName: string,
    clinicIds: string[],
    excludeId?: string,
): Promise<{ error: string; code: string } | null> {
    const notSelf = excludeId ? { id: { not: excludeId } } : {};
    const [duplicate, duplicateNetwork, clinicCount] = await Promise.all([
        policyNumber
            ? prisma.insurancePolicy.findFirst({
                where: { organizationId, providerId, policyNumber, ...notSelf },
                select: { id: true },
            })
            : Promise.resolve(null),
        // Case-insensitive on the trimmed code, scoped to this payer inside this organization.
        prisma.insurancePolicy.findFirst({
            where: { organizationId, providerId, networkName: { equals: networkName.trim(), mode: "insensitive" }, ...notSelf },
            select: { id: true },
        }),
        clinicIds.length
            ? prisma.clinic.count({ where: { organizationId, id: { in: clinicIds } } })
            : Promise.resolve(0),
    ]);

    if (duplicate) return { error: DUPLICATE_MESSAGE, code: "DUPLICATE_POLICY_NUMBER" };
    if (duplicateNetwork) return { error: DUPLICATE_NETWORK_MESSAGE, code: "DUPLICATE_NETWORK_CODE" };
    if (clinicCount !== clinicIds.length) {
        return { error: "A selected clinic was not found.", code: "INVALID_CLINIC" };
    }
    return null;
}

type Tx = Omit<typeof prisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">;

async function enableHigherTiers(
    tx: Tx,
    organizationId: string,
    providerId: string,
    tier: string | null,
): Promise<PolicyRecord[]> {
    const higher = higherTierCodes(tier);
    if (higher.length === 0) return [];

    // Co-pay is resolved dynamically via NPHIES, so every higher tier of the same payer is switched on.
    await tx.insurancePolicy.updateMany({
        where: { organizationId, providerId, standardTier: { in: higher }, isActive: false },
        data: { isActive: true },
    });

    return tx.insurancePolicy.findMany({
        where: { organizationId, providerId, standardTier: { in: higher } },
        include: policyInclude,
    });
}

/* ------------------------------------------------------------------ */
/* actions                                                             */
/* ------------------------------------------------------------------ */

export async function getPoliciesAction(): Promise<PolicyActionResult<GetPoliciesData>> {
    return withAdmin("getPoliciesAction", async ({ organizationId }) => {
        const [providers, policies, clinics] = await Promise.all([
            prisma.insuranceProvider.findMany({
                where: { organizationId, OR: [{ isActive: true }, { policies: { some: {} } }] },
                select: { ...providerStatusSelect, nameEn: true, nameAr: true, nphiesPayerId: true, providerCode: true },
                orderBy: [{ isActive: "desc" }, { nameEn: "asc" }],
            }),
            prisma.insurancePolicy.findMany({
                where: { organizationId },
                include: policyInclude,
                orderBy: [{ createdAt: "desc" }, { id: "asc" }],
                take: MAX_POLICIES,
            }),
            prisma.clinic.findMany({
                where: { organizationId },
                select: { id: true, nameEn: true, nameAr: true, isActive: true },
                orderBy: { nameEn: "asc" },
            }),
        ]);

        const providerOrder = new Map(providers.map((provider, index) => [provider.id, index]));

        return {
            success: true,
            data: {
                policies: sortPolicies(policies.map(mapPolicy), providerOrder),
                clinics,
                providers: providers.map((provider) => ({
                    id: provider.id,
                    nameEn: provider.nameEn,
                    nameAr: provider.nameAr,
                    nphiesPayerId: provider.nphiesPayerId,
                    providerCode: provider.providerCode,
                    contractExpiryDate: provider.contractExpiryDate?.toISOString().slice(0, 10) ?? null,
                    isOperational: isOperational(provider),
                })),
            },
        };
    });
}

export async function createPolicyAction(
    input: PolicyInput & { id: string },
): Promise<PolicyActionResult<PolicyMutationData>> {
    return withAdmin("createPolicyAction", async (session) => {
        const { organizationId } = session;
        if (!UUID_PATTERN.test(text(input?.id))) return fail("The class identifier is invalid.", "INVALID_ID");

        const parsed = parseInput(input);
        if (!parsed.ok) return fail(parsed.error, parsed.code);

        const provider = await prisma.insuranceProvider.findFirst({
            where: { id: parsed.providerId, organizationId },
            select: providerStatusSelect,
        });
        if (!provider) return fail("The selected payer was not found.", "PAYER_NOT_FOUND");
        if (parsed.fields.isActive && !isOperational(provider)) {
            return fail("Activate the payer's contract before activating this class.", "PAYER_INACTIVE");
        }

        const problem = await findProblem(
            organizationId,
            provider.id,
            parsed.fields.policyNumber,
            parsed.fields.networkName,
            parsed.clinicIds,
        );
        if (problem) return fail(problem.error, problem.code);

        // Custom classes never join the standard tier hierarchy (standardTier stays null).
        const created = await prisma.insurancePolicy.create({
            data: {
                ...parsed.fields,
                id: input.id,
                organizationId,
                providerId: provider.id,
                standardTier: null,
                excludedClinics: { create: parsed.clinicIds.map((clinicId) => ({ clinicId })) },
            },
            include: policyInclude,
        });
        revalidateInsurance();
        await writeAudit(session, AuditActionType.CREATE, created.id, {
            policyNumber: created.policyNumber,
            networkName: created.networkName,
            providerId: created.providerId,
            localCopayOverride: created.rulesConfigured,
            excludedClinicIds: parsed.clinicIds,
        });

        return { success: true, data: { policy: mapPolicy(created), higherTiers: [] } };
    });
}

/** A class never moves between payers; the stored payer is kept. */
export async function updatePolicyAction(
    input: PolicyInput & { policyId: string },
): Promise<PolicyActionResult<PolicyMutationData>> {
    return withAdmin("updatePolicyAction", async (session) => {
        const { organizationId } = session;
        const policyId = text(input?.policyId);
        if (!UUID_PATTERN.test(policyId)) return fail("The selected class is invalid.", "INVALID_POLICY");

        const parsed = parseInput(input);
        if (!parsed.ok) return fail(parsed.error, parsed.code);

        const existing = await prisma.insurancePolicy.findFirst({
            where: { id: policyId, organizationId },
            select: {
                id: true,
                providerId: true,
                isActive: true,
                standardTier: true,
                provider: { select: providerStatusSelect },
            },
        });
        if (!existing) return notFound();
        if (parsed.fields.isActive && !existing.isActive && !isOperational(existing.provider)) {
            return fail("Activate the payer's contract before activating this class.", "PAYER_INACTIVE");
        }

        const problem = await findProblem(
            organizationId,
            existing.providerId,
            parsed.fields.policyNumber,
            parsed.fields.networkName,
            parsed.clinicIds,
            existing.id,
        );
        if (problem) return fail(problem.error, problem.code);

        const { updated, higher } = await prisma.$transaction(async (tx) => {
            const row = await tx.insurancePolicy.update({
                where: { id: existing.id, organizationId },
                data: {
                    ...parsed.fields,
                    excludedClinics: { deleteMany: {}, create: parsed.clinicIds.map((clinicId) => ({ clinicId })) },
                },
                include: policyInclude,
            });
            const above =
                row.isActive && isOperational(existing.provider)
                    ? await enableHigherTiers(tx, organizationId, existing.providerId, existing.standardTier)
                    : [];

            return { updated: row, higher: above };
        });
        revalidateInsurance();
        await writeAudit(session, AuditActionType.UPDATE, updated.id, {
            policyNumber: updated.policyNumber,
            networkName: updated.networkName,
            copayType: updated.copayType,
            localCopayOverride: updated.rulesConfigured,
            isActive: updated.isActive,
            excludedClinicIds: parsed.clinicIds,
            higherTiers: higher.map((item) => item.id),
        });

        return { success: true, data: { policy: mapPolicy(updated), higherTiers: higher.map(mapPolicy) } };
    });
}

/** Turning a standard tier ON also turns ON the tiers above it for the same payer and organization. */
export async function setPolicyActiveStatusAction(
    policyId: string,
    isActive: boolean,
): Promise<PolicyActionResult<PolicyMutationData>> {
    return withAdmin("setPolicyActiveStatusAction", async (session) => {
        const { organizationId } = session;
        const id = text(policyId);
        if (!UUID_PATTERN.test(id)) return fail("The selected class is invalid.", "INVALID_POLICY");
        if (typeof isActive !== "boolean") return fail("The requested status is invalid.", "INVALID_STATUS");

        const existing = await prisma.insurancePolicy.findFirst({
            where: { id, organizationId },
            select: {
                id: true,
                providerId: true,
                standardTier: true,
                provider: { select: providerStatusSelect },
            },
        });
        if (!existing) return notFound();
        if (isActive && !isOperational(existing.provider)) {
            return fail("Activate the payer's contract before activating this class.", "PAYER_INACTIVE");
        }
        // No co-pay gate: the co-pay is fetched from the NPHIES eligibility response, so a class can be activated
        // directly even when no local co-pay override has been configured.

        const { updated, higher } = await prisma.$transaction(async (tx) => {
            const row = await tx.insurancePolicy.update({
                where: { id: existing.id, organizationId },
                data: { isActive },
                include: policyInclude,
            });
            const above = isActive
                ? await enableHigherTiers(tx, organizationId, existing.providerId, existing.standardTier)
                : [];

            return { updated: row, higher: above };
        });
        revalidateInsurance();
        await writeAudit(session, AuditActionType.UPDATE, updated.id, {
            change: "status",
            isActive,
            higherTiers: higher.map((item) => item.id),
        });

        return { success: true, data: { policy: mapPolicy(updated), higherTiers: higher.map(mapPolicy) } };
    });
}

export async function deletePolicyAction(policyId: string): Promise<PolicyActionResult<{ id: string }>> {
    return withAdmin("deletePolicyAction", async (session) => {
        const { organizationId } = session;
        const id = text(policyId);
        if (!UUID_PATTERN.test(id)) return fail("The selected class is invalid.", "INVALID_POLICY");

        // Linked records are counted through `_count` (no direct Patient query).
        const existing = await prisma.insurancePolicy.findFirst({
            where: { id, organizationId },
            select: {
                id: true,
                policyNumber: true,
                networkName: true,
                standardTier: true,
                _count: { select: { patients: true, servicePrices: true } },
            },
        });
        if (!existing) return notFound();
        if (existing.standardTier !== null) {
            return fail("Standard classes cannot be deleted. Turn them off instead.", "STANDARD_CLASS");
        }
        if (existing._count.patients > 0) {
            return fail("This class is assigned to patients. Deactivate it instead.", "POLICY_IN_USE");
        }
        // Contract prices cascade on delete, so they must be removed deliberately first.
        if (existing._count.servicePrices > 0) {
            return fail("This class has contract prices. Remove them or deactivate the class.", "POLICY_HAS_PRICES");
        }

        await prisma.insurancePolicy.delete({ where: { id: existing.id, organizationId } });
        revalidateInsurance();
        await writeAudit(session, AuditActionType.DELETE, existing.id, {
            policyNumber: existing.policyNumber,
            networkName: existing.networkName,
        });

        return { success: true, data: { id: existing.id } };
    });
}