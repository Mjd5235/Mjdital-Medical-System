// app/admin/insurance/policies/policies.tsx
"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
    Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Copy, Info,
    Pencil, Plus, RotateCcw, Search, Trash2, X,
} from "lucide-react";
import type { Locale } from "@/lib/i18n/types";
import AdminSidebar from "@/components/AdminPortalSidebar/Sidebar";
import AdminHeader from "@/components/AdminPortalHeader/Header";
import {
    createPolicyAction, deletePolicyAction, getPoliciesAction, setPolicyActiveStatusAction, updatePolicyAction,
    type PolicyActionResult, type PolicyClinicOption, type PolicyInput, type PolicyMutationData,
    type PolicyProviderOption, type PolicyRow, type StandardTierCode,
} from "./actions";

const PAGE_SIZE = 6;
const PAYERS_HREF = "/admin/insurance/payers";
const POLICIES_HREF = "/admin/insurance/policies";
/** Standard network hierarchy, highest first. */
const TIER_ORDER: readonly StandardTierCode[] = ["VIP", "NW1", "NW2", "NW3"];

/* ------------------------------------------------------------------ */
/* messages                                                            */
/* ------------------------------------------------------------------ */

const en = {
    companies: "Insurance & Contracts",
    manage: "Contract Tiers & Co-payments",
    title: "Insurance Classes",
    allPayers: "All Payers",
    allStatuses: "All Statuses",
    allNetworks: "All Networks",
    accepted: "Accepted at Center",
    notCovered: "Not Covered",
    providerCode: "Provider Code",
    contractExpires: "Contract expires",
    add: "Add Custom Class",
    classes: (n: number) => `${n} Classes`,
    activeCount: (n: number) => `${n} Active`,
    exceptions: (n: number) => `${n} Exceptions`,
    search: "Search by class name, network code or internal code",
    reset: "Reset Filters",
    colName: "Class Name & Code",
    colEligibility: "Center Eligibility",
    colCopay: "Default Co-pay Rule",
    colPre: "Pre-approval Rule",
    colExceptions: "Clinic Exceptions",
    colEdit: "Edit Rules",
    standard: "Standard",
    edit: "Edit",
    duplicate: "Duplicate",
    delete: "Delete",
    fullCover: "Full Cover",
    upTo: "up to",
    fixed: "Fixed",
    sar: "SAR",
    dynamicNphies: "Dynamic via NPHIES",
    noLocalOverride: "No local override",
    preServices: "Approval required for services only",
    preConsult: "Pre-approval required for consultation",
    preBoth: "Pre-approval for consultation & services",
    preNone: "No pre-approval required",
    excluded: "Excluded",
    included: "Included",
    allIncluded: "All Clinics Included",
    createTitle: "Create New Insurance Class",
    duplicateTitle: "Duplicate Insurance Class",
    rulesTitle: "Coverage Rules",
    createSubtitle: "Connect a class to a payer and define coverage rules.",
    copySuffix: " (Copy)",
    details: "Class Details",
    payer: "Insurance Payer",
    selectPayer: "Select a payer",
    planName: "Plan / Tier Name",
    planNameAr: "Plan Name (Arabic)",
    internalCode: "Internal Class Code (Optional)",
    network: "NPHIES Network Code (Required)",
    networkHelp: "Exact network code returned by NPHIES eligibility response (e.g., VIP, NW1, NW2)",
    copaySettings: "Co-pay Settings",
    copayHelper: "Optional fallback: Co-pay is fetched automatically from NPHIES eligibility response. Set values here only as a local fallback/override.",
    percentage: "Percentage %",
    fixedAmount: "Fixed Amount SAR",
    defaultCopay: "Default Co-pay (%)",
    fixedCopay: "Co-pay Amount (SAR)",
    maxCopay: "Maximum Co-pay (SAR)",
    optional: "Optional",
    capped: (v: string) => `Patient responsibility is capped at ${v} SAR`,
    preTitle: "NPHIES Pre-approval Rules",
    preConsultCheck: "Pre-approval required for consultation",
    preServicesCheck: "Pre-approval required for procedures and lab tests",
    clinicTitle: "Clinic / Department Exceptions",
    noClinics: "No clinics have been added yet.",
    activateNow: "Activate class immediately",
    footerNote: "Changes apply to this center's coverage rules after saving. Expiry follows the payer contract.",
    cancel: "Cancel",
    saveClass: "Save Class",
    payerInactiveNote: "This company is not contracted. Activate its contract in Insurance Providers before accepting classes.",
    errPayer: "Select an insurance payer.",
    errName: "Enter a name (2–120 characters).",
    errNumber: "Use 3–60 characters: letters, digits, . _ / -",
    errDuplicate: "This internal class code is already registered for this payer.",
    errNetwork: "Use letters, digits, spaces, . _ -",
    errNetworkRequired: "Enter the NPHIES network code.",
    errNetworkDuplicate: "This NPHIES network code is already assigned to another class for this insurer. NPHIES eligibility responses return network codes such as NW2, so a duplicate makes rule matching ambiguous.",
    errCopay: "Enter a valid co-pay value.",
    errMax: "Enter an amount greater than 0.",
    deleteTitle: "Delete this class?",
    deleteBody: (name: string) => `“${name}” will be permanently removed.`,
    created: "Class created.",
    updated: "Class saved.",
    activated: "Class accepted at the center.",
    deactivated: "Class marked as not covered.",
    hierarchy: "Higher network tiers automatically enabled per standard medical network hierarchy.",
    deleted: "Class deleted.",
    failed: "The operation failed and was reverted.",
    loadFailed: "Unable to load insurance classes.",
    retry: "Try again",
    empty: "No classes match your filters.",
    emptyAll: "No insurance classes yet. Activate a company or create the first class.",
    showing: (a: number, b: number, n: number) => `Showing ${a}–${b} of ${n} classes`,
    previous: "Previous page",
    next: "Next page",
    close: "Close",
    codes: {
        UNAUTHORIZED: "Your session has expired. Sign in and try again.",
        RECORD_NOT_FOUND: "The record no longer exists. Refresh the page.",
        DUPLICATE_POLICY_NUMBER: "This internal class code is already registered for this payer.",
        PAYER_INACTIVE: "Activate the payer's contract before activating this class.",
        PAYER_NOT_FOUND: "The selected payer was not found.",
        NETWORK_REQUIRED: "Enter the NPHIES network code.",
        DUPLICATE_NETWORK_CODE: "This NPHIES network code is already assigned to another class for this insurer. NPHIES eligibility responses return network codes such as NW2, so a duplicate makes rule matching ambiguous.",
        STANDARD_CLASS: "Standard classes cannot be deleted. Turn them off instead.",
        POLICY_IN_USE: "This class is assigned to patients. Deactivate it instead.",
        POLICY_HAS_PRICES: "This class has contract prices. Remove them or deactivate it.",
        INVALID_CLINIC: "A selected clinic was not found.",
    } as Record<string, string>,
};

type Messages = typeof en;

const ar: Messages = {
    companies: "إدارة التأمين والعقود",
    manage: "فئات العقود ونسب التحمل",
    title: "فئات التأمين",
    allPayers: "جميع شركات التأمين",
    allStatuses: "جميع الحالات",
    allNetworks: "جميع الشبكات",
    accepted: "مقبولة في المركز",
    notCovered: "غير مغطاة",
    providerCode: "رمز مقدم الخدمة",
    contractExpires: "انتهاء العقد",
    add: "إضافة فئة مخصصة",
    classes: (n) => `${n} فئات`,
    activeCount: (n) => `${n} نشطة`,
    exceptions: (n) => `${n} استثناءات`,
    search: "ابحث باسم الفئة أو رمز الشبكة أو الرمز الداخلي",
    reset: "إعادة ضبط التصفية",
    colName: "اسم الفئة ورمزها",
    colEligibility: "القبول في المركز",
    colCopay: "قاعدة التحمل",
    colPre: "قاعدة الموافقة المسبقة",
    colExceptions: "استثناءات العيادات",
    colEdit: "تعديل القواعد",
    standard: "قياسية",
    edit: "تعديل",
    duplicate: "نسخ",
    delete: "حذف",
    fullCover: "تغطية كاملة",
    upTo: "بحد أقصى",
    fixed: "مبلغ ثابت",
    sar: "ر.س",
    dynamicNphies: "ديناميكي عبر نفيس",
    noLocalOverride: "بدون تجاوز محلي",
    preServices: "الموافقة مطلوبة للخدمات فقط",
    preConsult: "موافقة مسبقة للكشفية",
    preBoth: "موافقة مسبقة للكشفية والخدمات",
    preNone: "لا تتطلب موافقة مسبقة",
    excluded: "مستثناة",
    included: "مشمولة",
    allIncluded: "جميع العيادات مشمولة",
    createTitle: "إنشاء فئة تأمين جديدة",
    duplicateTitle: "نسخ فئة التأمين",
    rulesTitle: "قواعد التغطية",
    createSubtitle: "اربط الفئة بشركة تأمين وحدّد قواعد التغطية.",
    copySuffix: " (نسخة)",
    details: "بيانات الفئة",
    payer: "شركة التأمين",
    selectPayer: "اختر شركة التأمين",
    planName: "اسم الخطة / الفئة",
    planNameAr: "اسم الخطة (بالعربية)",
    internalCode: "الرمز الداخلي للفئة (اختياري)",
    network: "رمز شبكة نفيس (إلزامي)",
    networkHelp: "رمز الشبكة كما يرد تمامًا في استجابة الأهلية من نفيس (مثل VIP وNW1 وNW2)",
    copaySettings: "إعدادات التحمل",
    copayHelper: "اختياري: تُجلب نسبة التحمل تلقائيًا من استجابة الأهلية في نفيس. حدّد القيم هنا فقط كقيمة احتياطية / تجاوز محلي.",
    percentage: "نسبة مئوية %",
    fixedAmount: "مبلغ ثابت ر.س",
    defaultCopay: "نسبة التحمل (%)",
    fixedCopay: "مبلغ التحمل (ر.س)",
    maxCopay: "الحد الأقصى للتحمل (ر.س)",
    optional: "اختياري",
    capped: (v) => `لا تتجاوز حصة المريض ${v} ر.س`,
    preTitle: "قواعد الموافقة المسبقة (نفيس)",
    preConsultCheck: "موافقة مسبقة مطلوبة للكشفية",
    preServicesCheck: "موافقة مسبقة مطلوبة للإجراءات والتحاليل",
    clinicTitle: "استثناءات العيادات / الأقسام",
    noClinics: "لم تتم إضافة عيادات بعد.",
    activateNow: "تفعيل الفئة فورًا",
    footerNote: "تُطبّق التغييرات على قواعد التغطية في المركز بعد الحفظ. ويتبع الانتهاء عقد شركة التأمين.",
    cancel: "إلغاء",
    saveClass: "حفظ الفئة",
    payerInactiveNote: "هذه الشركة غير متعاقدة. فعّل عقدها من شركات التأمين قبل قبول الفئات.",
    errPayer: "اختر شركة التأمين.",
    errName: "أدخل اسمًا من 2 إلى 120 حرفًا.",
    errNumber: "استخدم من 3 إلى 60 حرفًا: أحرف وأرقام و . _ / -",
    errDuplicate: "الرمز الداخلي مسجل مسبقًا لهذه الشركة.",
    errNetwork: "استخدم أحرفًا وأرقامًا ومسافات و . _ -",
    errNetworkRequired: "أدخل رمز شبكة نفيس.",
    errNetworkDuplicate: "رمز شبكة نفيس هذا مستخدم بالفعل في فئة أخرى لهذه الشركة. ترجع استجابات الأهلية من نفيس رموز شبكات مثل NW2، والتكرار يجعل مطابقة القواعد غير واضحة.",
    errCopay: "أدخل قيمة تحمل صحيحة.",
    errMax: "أدخل مبلغًا أكبر من 0.",
    deleteTitle: "حذف هذه الفئة؟",
    deleteBody: (name) => `سيتم حذف «${name}» نهائيًا.`,
    created: "تم إنشاء الفئة.",
    updated: "تم حفظ الفئة.",
    activated: "الفئة مقبولة في المركز.",
    deactivated: "تم تعيين الفئة كغير مغطاة.",
    hierarchy: "تم تفعيل الشبكات الأعلى تلقائيًا وفق التسلسل الهرمي المعتمد للشبكات الطبية.",
    deleted: "تم حذف الفئة.",
    failed: "فشلت العملية وتمت إعادة الحالة السابقة.",
    loadFailed: "تعذّر تحميل فئات التأمين.",
    retry: "إعادة المحاولة",
    empty: "لا توجد فئات مطابقة للتصفية.",
    emptyAll: "لا توجد فئات تأمين بعد. فعّل شركة تأمين أو أنشئ أول فئة.",
    showing: (a, b, n) => `عرض ${a}–${b} من ${n} فئة`,
    previous: "الصفحة السابقة",
    next: "الصفحة التالية",
    close: "إغلاق",
    codes: {
        UNAUTHORIZED: "انتهت الجلسة. سجّل الدخول مرة أخرى.",
        RECORD_NOT_FOUND: "لم يعد السجل موجودًا. حدّث الصفحة.",
        DUPLICATE_POLICY_NUMBER: "الرمز الداخلي مسجل مسبقًا لهذه الشركة.",
        PAYER_INACTIVE: "فعّل عقد شركة التأمين قبل تفعيل الفئة.",
        PAYER_NOT_FOUND: "لم يتم العثور على شركة التأمين.",
        NETWORK_REQUIRED: "أدخل رمز شبكة نفيس.",
        DUPLICATE_NETWORK_CODE: "رمز شبكة نفيس هذا مستخدم بالفعل في فئة أخرى لهذه الشركة. ترجع استجابات الأهلية من نفيس رموز شبكات مثل NW2، والتكرار يجعل مطابقة القواعد غير واضحة.",
        STANDARD_CLASS: "لا يمكن حذف الفئات القياسية. أوقفها بدلًا من ذلك.",
        POLICY_IN_USE: "الفئة مرتبطة بمرضى. أوقفها بدلًا من حذفها.",
        POLICY_HAS_PRICES: "للفئة أسعار تعاقدية. احذف الأسعار أو أوقف الفئة.",
        INVALID_CLINIC: "لم يتم العثور على إحدى العيادات.",
    },
};

/* ------------------------------------------------------------------ */
/* styles & helpers                                                    */
/* ------------------------------------------------------------------ */

const inputClass =
    "h-12 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none transition-colors duration-150 placeholder:text-slate-500 focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-rose-500 dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-100 dark:[color-scheme:dark]";
const primaryButton =
    "inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-teal-600 px-5 text-sm font-semibold text-white transition-colors duration-150 hover:bg-teal-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:ring-offset-slate-950";
const outlineButton =
    "inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-slate-200 px-5 text-sm font-semibold text-slate-800 transition-colors duration-150 hover:border-teal-500 hover:text-teal-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-100 dark:hover:text-teal-300";
const badge = "inline-block rounded-lg px-3 py-1.5 text-xs font-semibold";

/** Muted tints that sit well on the slate-950 / teal visual identity (same palette as the payers page). */
const BADGE_TONES: readonly string[] = [
    "border-teal-500/40 bg-teal-500/10 text-teal-700 dark:border-teal-400/30 dark:bg-teal-400/10 dark:text-teal-200",
    "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-200",
    "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:border-sky-400/30 dark:bg-sky-400/10 dark:text-sky-200",
    "border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:border-cyan-400/30 dark:bg-cyan-400/10 dark:text-cyan-200",
    "border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:border-indigo-400/30 dark:bg-indigo-400/10 dark:text-indigo-200",
    "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:border-violet-400/30 dark:bg-violet-400/10 dark:text-violet-200",
    "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-200",
    "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-200",
];
const NAME_STOP_WORDS = new Set(["the", "al", "of", "for", "and", "company", "cooperative", "insurance"]);

function badgeTone(seed: string): string {
    let hash = 2166136261;
    for (let index = 0; index < seed.length; index += 1) {
        hash ^= seed.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return BADGE_TONES[(hash >>> 0) % BADGE_TONES.length]!;
}

function initials(name: string): string {
    const words = name.replace(/[()]/g, " ").split(/[\s/-]+/).filter(Boolean);
    const meaningful = words.filter((word) => !NAME_STOP_WORDS.has(word.toLowerCase()));
    const pool = meaningful.length ? meaningful : words;
    const letters =
        pool.length > 1
            ? pool.slice(0, 2).map((word) => Array.from(word)[0] ?? "")
            : Array.from(pool[0] ?? "").slice(0, 2);
    return letters.join("").toUpperCase() || "?";
}

function PayerBadge({ seed, name, small }: { seed: string; name: string; small?: boolean }) {
    const size = small ? "h-6 w-6 rounded-md text-[10px]" : "h-16 w-16 rounded-xl text-xl";
    return (
        <span aria-hidden="true" dir="ltr" className={`${size} grid shrink-0 place-items-center border font-bold tracking-wide ${badgeTone(seed)}`}>
            {initials(name)}
        </span>
    );
}

function newId(): string {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
        (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0]! & (15 >> (Number(c) / 4)))).toString(16),
    );
}

function formatDate(date: string, locale: Locale): string {
    return new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-ca-gregory-nu-latn" : "en-US", {
        month: "short", day: "2-digit", year: "numeric", timeZone: "UTC",
    }).format(new Date(`${date}T00:00:00Z`));
}

function cleanDecimal(value: string): string {
    const latin = value
        .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
        .replace(/\u066B/g, ".")
        .replace(/[^\d.]/g, "");
    const [whole = "", ...rest] = latin.split(".");
    return rest.length ? `${whole.slice(0, 10)}.${rest.join("").slice(0, 2)}` : whole.slice(0, 10);
}

/** Only used when a local co-pay override exists (`row.rulesConfigured`). */
function copayLabel(row: PolicyRow, t: Messages): string {
    if (row.copayType === "FIXED_AMOUNT") return `${t.fixed} ${row.copayValue} ${t.sar}`;
    if (Number(row.copayValue) === 0) return `0% (${t.fullCover})`;
    return row.maxPatientShare ? `${row.copayValue}% ${t.upTo} ${row.maxPatientShare} ${t.sar}` : `${row.copayValue}%`;
}

/** Rows of the same payer ranked above a standard tier (VIP > NW1 > NW2 > NW3). Co-pay is dynamic via NPHIES, so every higher tier qualifies. */
function higherTierRows(rows: PolicyRow[], row: PolicyRow): PolicyRow[] {
    const index = row.standardTier ? TIER_ORDER.indexOf(row.standardTier) : -1;
    if (index <= 0) return [];
    const above = TIER_ORDER.slice(0, index);
    return rows.filter(
        (item) => item.providerId === row.providerId && item.standardTier !== null && above.includes(item.standardTier),
    );
}

/** Descending coverage hierarchy: VIP, NW1, NW2, NW3, then custom classes. */
function tierRank(row: PolicyRow): number {
    const index = row.standardTier ? TIER_ORDER.indexOf(row.standardTier) : -1;
    return index === -1 ? TIER_ORDER.length : index;
}

function networkRank(code: string): number {
    const index = TIER_ORDER.indexOf(code as StandardTierCode);
    return index === -1 ? TIER_ORDER.length : index;
}

function normalizeNetwork(value: string | null | undefined): string {
    return (value ?? "").replace(/\s+/g, " ").trim().toUpperCase();
}

function once<T>(task: () => Promise<T>): () => Promise<T> {
    let started: Promise<T> | null = null;
    return () => (started ??= task());
}

/* ------------------------------------------------------------------ */
/* cross-page sync: in-flight mutations survive client-side navigation */
/* ------------------------------------------------------------------ */

/**
 * Server calls keep running after the user navigates away. The payers page (which loads its cards on mount)
 * waits on this shared counter, so it can never read a half-applied toggle sequence (e.g. "4 of 4" after the
 * user already switched NW3 off). The same helper exists in the payers page.
 */
type InsuranceSync = { inflight: number; idle: Promise<void>; release: () => void };
type SyncWindow = Window & { __mjdInsuranceSync?: InsuranceSync };

function insuranceSync(): InsuranceSync {
    const w = window as SyncWindow;
    return (w.__mjdInsuranceSync ??= { inflight: 0, idle: Promise.resolve(), release: () => undefined });
}

function beginInsuranceSync(): void {
    const sync = insuranceSync();
    if (sync.inflight === 0) sync.idle = new Promise<void>((resolve) => { sync.release = resolve; });
    sync.inflight += 1;
}

function endInsuranceSync(): number {
    const sync = insuranceSync();
    sync.inflight = Math.max(0, sync.inflight - 1);
    if (sync.inflight === 0) sync.release();
    return sync.inflight;
}

async function waitForInsuranceSync(): Promise<void> {
    const sync = (window as SyncWindow).__mjdInsuranceSync;
    while (sync && sync.inflight > 0) await sync.idle;
}

/* ------------------------------------------------------------------ */
/* optimistic store: confirmed rows + pending operations               */
/* ------------------------------------------------------------------ */

type Failure = { error?: string; code?: string };
type Outcome<T> = { row: T | null } | Failure;
type Operation<T> = { key: number; id: string; apply: (row: T | null) => T | null };
type Mutation<T> = {
    id: string;
    apply: (row: T | null) => T | null;
    run: () => Promise<Outcome<T>>;
    onFail: (failure: Failure) => void;
    isCreate?: boolean;
};

function upsert<T extends { id: string }>(list: T[], id: string, row: T | null): T[] {
    const exists = list.some((item) => item.id === id);
    if (!row) return exists ? list.filter((item) => item.id !== id) : list;
    return exists ? list.map((item) => (item.id === id ? row : item)) : [row, ...list];
}

/**
 * `onSettled` runs once the LAST in-flight mutation has finished (success or failure), so the Next.js client
 * Router Cache is refreshed with the final state and never with an intermediate one.
 */
function useOptimisticRows<T extends { id: string }>(onSettled?: () => void) {
    const [base, setBase] = useState<T[]>([]);
    const [operations, setOperations] = useState<Operation<T>[]>([]);
    const sequence = useRef(0);
    const chains = useRef(new Map<string, Promise<void>>());
    const failedCreates = useRef(new Set<string>());
    const settledRef = useRef(onSettled);

    useEffect(() => { settledRef.current = onSettled; });

    const rows = useMemo(
        () => operations.reduce((list, op) => upsert(list, op.id, op.apply(list.find((r) => r.id === op.id) ?? null)), base),
        [base, operations],
    );

    // The UI updates now; server calls for the same row run strictly in order (per-row sequential queue),
    // so a rapid ON -> OFF can never reach the database out of order or let a stale response win.
    const mutate = useCallback(({ id, apply, run, onFail, isCreate }: Mutation<T>) => {
        const key = ++sequence.current;
        beginInsuranceSync();
        setOperations((current) => [...current, { key, id, apply }]);

        const task = async () => {
            let failure: Failure | null = null;
            let remaining = 0;
            try {
                if (failedCreates.current.has(id)) return;
                const outcome = await run();
                if ("row" in outcome) setBase((current) => upsert(current, id, outcome.row));
                else failure = outcome;
            } catch {
                failure = {};
            } finally {
                // Dropping the operation is the rollback when the server rejected it.
                setOperations((current) => current.filter((op) => op.key !== key));
                remaining = endInsuranceSync();
            }
            if (failure) {
                if (isCreate) failedCreates.current.add(id);
                onFail(failure);
            }
            if (remaining === 0) settledRef.current?.();
        };

        chains.current.set(id, (chains.current.get(id) ?? Promise.resolve()).then(task));
    }, []);

    const pending = operations.length > 0;
    useEffect(() => {
        if (!pending) return;
        const warn = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [pending]);

    return { rows, setBase, mutate };
}

function toOutcome(result: PolicyActionResult<PolicyMutationData>): Outcome<PolicyRow> {
    return result.success && result.data ? { row: result.data.policy } : { error: result.error, code: result.code };
}

/* ------------------------------------------------------------------ */
/* shared UI                                                           */
/* ------------------------------------------------------------------ */

function Modal({
    title, subtitle, isRtl, closeLabel, onClosed, width = "max-w-[660px]", children,
}: {
    title: string;
    subtitle?: string;
    isRtl: boolean;
    closeLabel: string;
    onClosed: () => void;
    width?: string;
    children: (close: () => void) => ReactNode;
}) {
    const [entered, setEntered] = useState(false);
    const [closing, setClosing] = useState(false);
    const dialogRef = useRef<HTMLElement>(null);
    const timer = useRef(0);
    const titleId = useId();
    const shown = entered && !closing;

    const close = () => {
        if (timer.current) return;
        setClosing(true);
        timer.current = window.setTimeout(onClosed, 200);
    };

    useEffect(() => {
        const previousFocus = document.activeElement as HTMLElement | null;
        const overflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        dialogRef.current?.focus({ preventScroll: true });
        const enter = window.setTimeout(() => setEntered(true), 16);
        return () => {
            window.clearTimeout(enter);
            window.clearTimeout(timer.current);
            timer.current = 0;
            document.body.style.overflow = overflow;
            previousFocus?.focus?.({ preventScroll: true });
        };
    }, []);

    return (
        <div
            className={`fixed inset-0 z-[110] flex overflow-y-auto bg-slate-900/50 p-3 transition-opacity duration-200 ease-out motion-reduce:transition-none dark:bg-slate-950/80 sm:p-6 ${shown ? "opacity-100" : "opacity-0"} ${closing ? "pointer-events-none" : ""}`}
            onMouseDown={(event) => event.target === event.currentTarget && close()}
            onKeyDown={(event) => {
                if (event.key === "Escape") close();
                if (event.key !== "Tab") return;
                const items = dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled]),input:not([disabled])");
                if (!items?.length) return;
                const first = items[0]!;
                const last = items[items.length - 1]!;
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }}
        >
            <section
                ref={dialogRef}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                dir={isRtl ? "rtl" : "ltr"}
                className={`m-auto w-full ${width} rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-black/50 outline-none transition-all duration-200 ease-out motion-reduce:transition-none dark:border-slate-700 dark:bg-slate-900 ${shown ? "translate-y-0 scale-100 opacity-100" : "translate-y-3 scale-95 opacity-0"}`}
            >
                <header className="flex items-start justify-between gap-4 px-6 pb-4 pt-6 sm:px-8">
                    <div className="min-w-0">
                        <h2 id={titleId} className="text-xl font-extrabold text-slate-900 dark:text-white sm:text-2xl">{title}</h2>
                        {subtitle && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>}
                    </div>
                    <button type="button" onClick={close} aria-label={closeLabel} className="rounded-lg p-1.5 text-slate-500 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-white">
                        <X className="h-5 w-5" />
                    </button>
                </header>
                {children(close)}
            </section>
        </div>
    );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={label}
            onClick={onChange}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${checked ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-600"}`}
        >
            <span className={`h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${checked ? "translate-x-6 rtl:-translate-x-6" : "translate-x-1 rtl:-translate-x-1"}`} />
        </button>
    );
}

function Field({ label, error, hint, helper, children }: { label: string; error?: string; hint?: string; helper?: string; children: ReactNode }) {
    return (
        <label className="block min-w-0">
            <span className="mb-2 block text-sm font-semibold text-slate-800 dark:text-slate-200">
                {label}
                {hint && <span className="ms-2 text-xs font-normal text-slate-500">{hint}</span>}
            </span>
            {children}
            {helper && !error && <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{helper}</span>}
            {error && <span role="alert" className="mt-1 block text-xs font-medium text-rose-500">{error}</span>}
        </label>
    );
}

type Option = { value: string; label: string; badge?: { seed: string; name: string } };

function Dropdown({
    value, options, onChange, label, disabled, invalid,
}: {
    value: string;
    options: Option[];
    onChange: (value: string) => void;
    label: string;
    disabled?: boolean;
    invalid?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const rootRef = useRef<HTMLDivElement>(null);
    const listId = useId();
    const selected = options.find((option) => option.value === value);

    useEffect(() => {
        if (!open) return;
        const outside = (event: PointerEvent) => {
            if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener("pointerdown", outside);
        return () => document.removeEventListener("pointerdown", outside);
    }, [open]);

    useEffect(() => {
        if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
    }, [open, active, listId]);

    const show = () => {
        setActive(Math.max(0, options.findIndex((option) => option.value === value)));
        setOpen(true);
    };
    const choose = (option?: Option) => {
        if (option) onChange(option.value);
        setOpen(false);
    };

    return (
        <div ref={rootRef} className="relative">
            <button
                type="button"
                role="combobox"
                aria-label={label}
                aria-expanded={open}
                aria-haspopup="listbox"
                aria-controls={listId}
                aria-activedescendant={open ? `${listId}-${active}` : undefined}
                aria-invalid={invalid || undefined}
                disabled={disabled}
                onClick={() => (open ? setOpen(false) : show())}
                onKeyDown={(event) => {
                    if (event.key === "Tab") return setOpen(false);
                    if (event.key === "Escape" && open) {
                        event.preventDefault();
                        event.stopPropagation();
                        return setOpen(false);
                    }
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                        event.preventDefault();
                        if (!open) return show();
                        const step = event.key === "ArrowDown" ? 1 : -1;
                        setActive((i) => Math.min(options.length - 1, Math.max(0, i + step)));
                    }
                    if (open && (event.key === "Enter" || event.key === " ")) {
                        event.preventDefault();
                        choose(options[active]);
                    }
                }}
                className={`${inputClass} flex items-center gap-2 text-start`}
            >
                {selected?.badge && <PayerBadge small seed={selected.badge.seed} name={selected.badge.name} />}
                <span className="min-w-0 flex-1 truncate">{selected?.label ?? label}</span>
                <ChevronDown className={`h-4 w-4 shrink-0 transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
            </button>
            {open && (
                <ul id={listId} role="listbox" aria-label={label} className="absolute inset-x-0 top-full z-40 mt-1.5 max-h-64 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 text-sm shadow-2xl dark:border-slate-700 dark:bg-slate-900">
                    {options.map((option, index) => (
                        <li
                            key={option.value}
                            id={`${listId}-${index}`}
                            role="option"
                            aria-selected={option.value === value}
                            onMouseEnter={() => setActive(index)}
                            onClick={() => choose(option)}
                            className={`flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 font-medium transition-colors duration-150 ${index === active ? "bg-teal-600 text-white" : ""}`}
                        >
                            {option.badge && <PayerBadge small seed={option.badge.seed} name={option.badge.name} />}
                            <span className="min-w-0 flex-1 truncate">{option.label}</span>
                            {option.value === value && <Check className="h-4 w-4 shrink-0" />}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* create / coverage rules / duplicate modal                           */
/* ------------------------------------------------------------------ */

type FormMode = "create" | "edit" | "duplicate";
type FormErrors = Partial<Record<"providerId" | "nameEn" | "policyNumber" | "networkName" | "copayValue" | "maxPatientShare" | "isActive", string>>;

function initialForm(mode: FormMode, source: PolicyRow | null, providerId: string, t: Messages): PolicyInput {
    const copy = mode === "duplicate";
    return {
        providerId: source?.providerId ?? providerId,
        nameEn: source ? (copy ? `${source.nameEn.slice(0, 110)}${t.copySuffix}` : source.nameEn) : "",
        nameAr: source?.nameAr ?? "",
        policyNumber: copy ? "" : source?.policyNumber ?? "",
        networkName: source?.networkName ?? "",
        copayType: source?.copayType ?? "PERCENTAGE",
        // Co-pay is an optional local override: it stays empty unless a local value was saved before.
        copayValue: source && source.rulesConfigured ? source.copayValue : "",
        maxPatientShare: source && source.rulesConfigured ? source.maxPatientShare ?? "" : "",
        isActive: copy ? false : source?.isActive ?? true,
        preApprovalConsultation: source?.preApprovalConsultation ?? false,
        preApprovalServices: source?.preApprovalServices ?? true,
        excludedClinicIds: source?.excludedClinicIds ?? [],
    };
}

function ClassModal({
    mode, source, draft, serverErrors, defaultProviderId, lockPayer, providers, clinics, rows, t, isRtl, onClosed, onSubmit,
}: {
    mode: FormMode;
    source: PolicyRow | null;
    draft?: PolicyInput;
    serverErrors?: FormErrors;
    defaultProviderId: string;
    lockPayer: boolean;
    providers: PolicyProviderOption[];
    clinics: PolicyClinicOption[];
    rows: PolicyRow[];
    t: Messages;
    isRtl: boolean;
    onClosed: () => void;
    onSubmit: (input: PolicyInput) => void;
}) {
    const [form, setForm] = useState<PolicyInput>(() => {
        if (draft) return draft;
        const value = initialForm(mode, source, defaultProviderId, t);
        // New classes under a non-operational payer start inactive.
        if (mode === "create" && providers.some((p) => p.id === value.providerId && !p.isOperational)) value.isActive = false;
        return value;
    });
    const [errors, setErrors] = useState<FormErrors>(serverErrors ?? {});
    const [showDetails, setShowDetails] = useState(mode !== "edit" || Boolean(draft));
    const set = <K extends keyof PolicyInput>(key: K, value: PolicyInput[K]) => {
        setForm((current) => ({ ...current, [key]: value }));
        setErrors({});
    };

    const provider = providers.find((p) => p.id === form.providerId);
    const isPercentage = form.copayType === "PERCENTAGE";
    const hasCopayValue = form.copayValue.trim() !== "";
    const name = (item: { nameEn: string; nameAr: string }) => (isRtl ? item.nameAr || item.nameEn : item.nameEn);
    const shownClinics = clinics.filter((c) => c.isActive || form.excludedClinicIds.includes(c.id));
    const duplicate =
        form.policyNumber.trim() !== "" &&
        rows.some((r) => r.providerId === form.providerId && r.policyNumber === form.policyNumber.trim() && !(mode === "edit" && r.id === source?.id));
    const networkDuplicate =
        normalizeNetwork(form.networkName) !== "" &&
        rows.some(
            (r) =>
                r.providerId === form.providerId &&
                normalizeNetwork(r.networkName) === normalizeNetwork(form.networkName) &&
                !(mode === "edit" && r.id === source?.id),
        );
    const payerOptions = providers.filter((p) => mode === "edit" || lockPayer || p.isOperational || p.id === form.providerId);

    const title =
        mode === "edit"
            ? `${t.rulesTitle} — ${form.nameEn}${form.networkName ? ` (${form.networkName})` : ""}`
            : mode === "duplicate" ? t.duplicateTitle : t.createTitle;
    const subtitle =
        mode === "edit" && provider ? `${name(provider)} · ${t.providerCode}: ${provider.providerCode ?? "—"}` : t.createSubtitle;

    function submit(event: FormEvent, close: () => void) {
        event.preventDefault();
        const copayValue = form.copayValue.trim();
        const value: PolicyInput = {
            ...form,
            nameEn: form.nameEn.trim().replace(/\s+/g, " "),
            nameAr: form.nameAr.trim(),
            policyNumber: form.policyNumber.trim(),
            networkName: form.networkName.trim(),
            copayValue,
            // A cap only applies next to a percentage; without a local co-pay it is dropped.
            maxPatientShare: isPercentage && copayValue ? form.maxPatientShare.trim() : "",
        };
        const next: FormErrors = {};
        const amount = /^\d{1,10}(\.\d{1,2})?$/;
        if (!provider) next.providerId = t.errPayer;
        if (value.nameEn.length < 2 || /[<>]/.test(value.nameEn + value.nameAr)) next.nameEn = t.errName;
        if (value.policyNumber && !/^[A-Z0-9][A-Z0-9._/-]{2,59}$/.test(value.policyNumber)) next.policyNumber = t.errNumber;
        else if (duplicate) next.policyNumber = t.errDuplicate;
        if (!value.networkName) next.networkName = t.errNetworkRequired;
        else if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N}\s._-]{0,39}$/u.test(value.networkName)) next.networkName = t.errNetwork;
        else if (networkDuplicate) next.networkName = t.errNetworkDuplicate;
        const detailsInvalid = Object.keys(next).length > 0;
        // Co-pay is optional: only validate it when something was entered.
        if (value.copayValue && (!amount.test(value.copayValue) || (isPercentage && Number(value.copayValue) > 100))) next.copayValue = t.errCopay;
        if (value.maxPatientShare && (!amount.test(value.maxPatientShare) || Number(value.maxPatientShare) <= 0)) next.maxPatientShare = t.errMax;
        const wasActive = mode === "edit" && Boolean(source?.isActive);
        if (value.isActive && !wasActive && provider && !provider.isOperational) next.isActive = t.codes.PAYER_INACTIVE;

        setErrors(next);
        if (detailsInvalid) setShowDetails(true);
        if (Object.keys(next).length) return;
        onSubmit(value);
        close();
    }

    const sectionTitle = "mb-3 text-base font-bold text-slate-900 dark:text-white";
    const checkbox = "h-5 w-5 shrink-0 accent-teal-600";

    return (
        <Modal title={title} subtitle={subtitle} isRtl={isRtl} closeLabel={t.close} onClosed={onClosed}>
            {(close) => (
                <form noValidate onSubmit={(event) => submit(event, close)}>
                    <div className="max-h-[calc(100dvh-250px)] divide-y divide-slate-200 overflow-y-auto border-t border-slate-200 px-6 dark:divide-slate-800 dark:border-slate-800 sm:px-8">
                        <div className="py-5">
                            <button type="button" aria-expanded={showDetails} onClick={() => setShowDetails((v) => !v)} className="flex w-full items-center justify-between text-base font-bold">
                                {t.details}
                                <ChevronDown className={`h-4 w-4 transition-transform duration-150 ${showDetails ? "rotate-180" : ""}`} />
                            </button>
                            {showDetails && (
                                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                                    <div className="sm:col-span-2">
                                        <p className="mb-2 text-sm font-semibold">{t.payer}</p>
                                        <Dropdown
                                            label={t.selectPayer}
                                            value={form.providerId}
                                            disabled={mode === "edit" || lockPayer}
                                            invalid={Boolean(errors.providerId)}
                                            onChange={(v) => set("providerId", v)}
                                            options={payerOptions.map((p) => ({ value: p.id, label: name(p), badge: { seed: p.nphiesPayerId ?? p.id, name: p.nameEn } }))}
                                        />
                                        {errors.providerId && <p role="alert" className="mt-1 text-xs text-rose-500">{errors.providerId}</p>}
                                    </div>
                                    <Field label={t.planName} error={errors.nameEn}>
                                        <input value={form.nameEn} maxLength={120} placeholder="Corporate Plan A" aria-invalid={Boolean(errors.nameEn)} onChange={(e) => set("nameEn", e.target.value)} className={inputClass} />
                                    </Field>
                                    <Field label={t.planNameAr} hint={t.optional}>
                                        <input dir="rtl" value={form.nameAr} maxLength={120} onChange={(e) => set("nameAr", e.target.value)} className={inputClass} />
                                    </Field>
                                    <Field label={t.network} helper={t.networkHelp} error={errors.networkName ?? (networkDuplicate ? t.errNetworkDuplicate : undefined)}>
                                        <input dir="ltr" value={form.networkName} maxLength={40} autoComplete="off" spellCheck={false} placeholder="NW2" aria-invalid={Boolean(errors.networkName) || networkDuplicate} onChange={(e) => set("networkName", e.target.value.toUpperCase())} className={inputClass} />
                                    </Field>
                                    <Field label={t.internalCode} error={errors.policyNumber ?? (duplicate ? t.errDuplicate : undefined)}>
                                        <input dir="ltr" value={form.policyNumber} maxLength={60} autoComplete="off" spellCheck={false} placeholder="CLS-001" aria-invalid={Boolean(errors.policyNumber) || duplicate} onChange={(e) => set("policyNumber", e.target.value.toUpperCase())} className={inputClass} />
                                    </Field>
                                </div>
                            )}
                        </div>

                        <div className="py-5">
                            <h3 className={sectionTitle}>
                                {t.copaySettings}
                                <span className="ms-2 text-xs font-normal text-slate-500">{t.optional}</span>
                            </h3>
                            <div role="radiogroup" aria-label={t.copaySettings} className="mb-4 grid grid-cols-2 gap-3">
                                {([["PERCENTAGE", t.percentage], ["FIXED_AMOUNT", t.fixedAmount]] as const).map(([value, label]) => (
                                    <button key={value} type="button" role="radio" aria-checked={form.copayType === value}
                                        onClick={() => { if (form.copayType !== value) setForm((c) => ({ ...c, copayType: value, copayValue: "", maxPatientShare: "" })); setErrors({}); }}
                                        className={`h-11 rounded-lg border text-sm font-semibold transition-colors duration-150 ${form.copayType === value ? "border-teal-500 bg-teal-600/10 text-teal-600 dark:text-teal-300" : "border-slate-200 hover:border-teal-500/60 dark:border-slate-700"}`}>
                                        {label}
                                    </button>
                                ))}
                            </div>
                            <div className="grid gap-4 sm:grid-cols-2">
                                <Field label={isPercentage ? t.defaultCopay : t.fixedCopay} hint={t.optional} error={errors.copayValue}>
                                    <input dir="ltr" inputMode="decimal" value={form.copayValue} placeholder={isPercentage ? "20" : "50"} aria-invalid={Boolean(errors.copayValue)} onChange={(e) => set("copayValue", cleanDecimal(e.target.value))} className={inputClass} />
                                </Field>
                                {isPercentage && (
                                    <Field label={t.maxCopay} hint={t.optional} error={errors.maxPatientShare}>
                                        <input dir="ltr" inputMode="decimal" disabled={!hasCopayValue} value={hasCopayValue ? form.maxPatientShare : ""} placeholder="75" aria-invalid={Boolean(errors.maxPatientShare)} onChange={(e) => set("maxPatientShare", cleanDecimal(e.target.value))} className={inputClass} />
                                    </Field>
                                )}
                            </div>
                            {isPercentage && hasCopayValue && Number(form.maxPatientShare) > 0 && (
                                <p className="mt-3 text-sm text-teal-600 dark:text-teal-300">{t.capped(form.maxPatientShare)}</p>
                            )}
                            <p className="mt-3 flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
                                <Info className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
                                {t.copayHelper}
                            </p>
                        </div>

                        <div className="py-5">
                            <h3 className={sectionTitle}>{t.preTitle}</h3>
                            <div className="space-y-3">
                                {([["preApprovalConsultation", t.preConsultCheck], ["preApprovalServices", t.preServicesCheck]] as const).map(([key, label]) => (
                                    <label key={key} className="flex cursor-pointer items-center gap-3 text-sm">
                                        <input type="checkbox" checked={form[key]} onChange={(e) => set(key, e.target.checked)} className={checkbox} />
                                        {label}
                                    </label>
                                ))}
                            </div>
                        </div>

                        <div className="py-5">
                            <h3 className={sectionTitle}>{t.clinicTitle}</h3>
                            {shownClinics.length === 0 ? (
                                <p className="text-sm text-slate-500">{t.noClinics}</p>
                            ) : (
                                <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 px-4 dark:divide-slate-800 dark:border-slate-800">
                                    {shownClinics.map((clinic) => {
                                        const out = form.excludedClinicIds.includes(clinic.id);
                                        return (
                                            <li key={clinic.id}>
                                                <label className="flex cursor-pointer items-center gap-3 py-3 text-sm">
                                                    <input type="checkbox" checked={!out} className={checkbox}
                                                        onChange={() => set("excludedClinicIds", out ? form.excludedClinicIds.filter((id) => id !== clinic.id) : [...form.excludedClinicIds, clinic.id])} />
                                                    <span className="min-w-0 flex-1 truncate">{name(clinic)}</span>
                                                    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold transition-colors duration-150 ${out ? "bg-rose-500/10 text-rose-500" : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"}`}>
                                                        {out ? t.excluded : t.included}
                                                    </span>
                                                </label>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </div>

                        <div className="py-5">
                            <div className="flex items-center justify-between gap-4">
                                <span className="text-sm font-semibold">{t.activateNow}</span>
                                <Toggle checked={form.isActive} onChange={() => set("isActive", !form.isActive)} label={t.activateNow} />
                            </div>
                            {errors.isActive && <p role="alert" className="mt-2 text-xs text-rose-500">{errors.isActive}</p>}
                            <p className="mt-4 flex items-center justify-center gap-2 text-center text-xs text-slate-500"><Info className="h-4 w-4 shrink-0" />{t.footerNote}</p>
                        </div>
                    </div>

                    <footer className="flex flex-col-reverse gap-3 border-t border-slate-200 px-6 py-4 dark:border-slate-800 sm:flex-row sm:justify-end sm:px-8">
                        <button type="button" onClick={close} className={outlineButton}>{t.cancel}</button>
                        <button type="submit" className={primaryButton}>{t.saveClass}</button>
                    </footer>
                </form>
            )}
        </Modal>
    );
}

/* ------------------------------------------------------------------ */
/* page                                                                */
/* ------------------------------------------------------------------ */

type ModalState =
    | { type: "form"; mode: FormMode; id: string | null; draft?: PolicyInput; errors?: FormErrors; nonce: number }
    | { type: "delete"; id: string; nonce: number }
    | null;
type Toast = { id: number; kind: "success" | "error"; message: string };
type StatusFilter = "ALL" | "ACTIVE" | "INACTIVE";

function PoliciesView({ initialLocale }: { initialLocale: Locale }) {
    const router = useRouter();
    const [locale, setLocale] = useState<Locale>(initialLocale);
    const [sidebarOpen, setSidebarOpen] = useState(false);
    // After the last queued mutation settles, refresh in the background so the client Router Cache
    // (and the payers page cards, "x of y classes active") reflect the final server state.
    const { rows, setBase, mutate } = useOptimisticRows<PolicyRow>(() => router.refresh());
    const rowsRef = useRef<PolicyRow[]>([]);
    const [providers, setProviders] = useState<PolicyProviderOption[]>([]);
    const [clinics, setClinics] = useState<PolicyClinicOption[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [query, setQuery] = useState("");
    const [status, setStatus] = useState<StatusFilter>("ALL");
    const [network, setNetwork] = useState("ALL");
    const [payerChoice, setPayerChoice] = useState("ALL");
    const [page, setPage] = useState(1);
    const [modal, setModal] = useState<ModalState>(null);
    const [toasts, setToasts] = useState<Toast[]>([]);
    const sequence = useRef(0);
    const searchParams = useSearchParams();

    rowsRef.current = rows;

    const t = locale === "ar" ? ar : en;
    const isRtl = locale === "ar";
    const nonce = () => ++sequence.current;
    const nameOf = (item: { nameEn: string; nameAr: string | null }) => (isRtl ? item.nameAr || item.nameEn : item.nameEn);

    // Context: arriving through a company card's "Manage Classes" link (?payer=) pins the page to that payer.
    // Direct access (sidebar) keeps the free "All Payers" filter.
    const contextId = searchParams.get("payer");
    const selected = contextId ? providers.find((p) => p.id === contextId) ?? null : null;
    const awaitingContext = contextId !== null && selected === null && loading;
    const showPayerFilter = selected === null && !awaitingContext;
    const payerFilter = selected ? selected.id : providers.some((p) => p.id === payerChoice) ? payerChoice : "ALL";

    useEffect(() => {
        const root = document.documentElement;
        const sync = () => setLocale(root.lang === "en" ? "en" : "ar");
        sync();
        const observer = new MutationObserver(sync);
        observer.observe(root, { attributes: true, attributeFilter: ["lang", "dir"] });
        return () => observer.disconnect();
    }, []);

    const dismiss = useCallback((id: number) => setToasts((c) => c.filter((item) => item.id !== id)), []);
    const notify = useCallback((kind: Toast["kind"], message: string) => {
        const id = ++sequence.current;
        setToasts((c) => [...c.slice(-2), { id, kind, message }]);
        window.setTimeout(() => dismiss(id), 6000);
        return id;
    }, [dismiss]);

    const load = useCallback(async () => {
        setLoading(true);
        setLoadError(false);
        try {
            // Never read while another mutation sequence (possibly started on the payers page) is still in flight.
            await waitForInsuranceSync();
            const result = await getPoliciesAction();
            if (result.success && result.data) {
                setBase(result.data.policies);
                setProviders(result.data.providers);
                setClinics(result.data.clinics);
            } else setLoadError(true);
        } catch {
            setLoadError(true);
        } finally {
            setLoading(false);
        }
    }, [setBase]);

    useEffect(() => { void load(); }, [load]);

    const explain = (failure: Failure) =>
        (failure.code && t.codes[failure.code]) || (locale === "en" && failure.error) || t.failed;

    /** Optimistic toast now; swapped for an error (and the form again) on failure. */
    function commit(
        success: string,
        mutation: Omit<Mutation<PolicyRow>, "onFail">,
        options?: { reopen?: (failure: Failure) => ModalState; extraOnFail?: () => void },
    ) {
        const toast = notify("success", success);
        mutate({
            ...mutation,
            onFail: (failure) => {
                dismiss(toast);
                options?.extraOnFail?.();
                notify("error", explain(failure));
                if (options?.reopen) setModal((current) => current ?? options.reopen!(failure));
            },
        });
    }

    /**
     * Higher network tiers are switched on optimistically, sharing the single server request of the lower tier.
     * If that request fails, every one of them rolls back.
     */
    function linkHigherTiers(
        higher: PolicyRow[],
        request: () => Promise<PolicyActionResult<PolicyMutationData>>,
    ): number {
        if (higher.length === 0) return 0;
        const hint = notify("success", t.hierarchy);

        for (const tier of higher) {
            mutate({
                id: tier.id,
                apply: (row) => row && { ...row, isActive: true },
                run: async () => {
                    const result = await request();
                    if (!result.success || !result.data) return { error: result.error, code: result.code };
                    const found = result.data.higherTiers.find((item) => item.id === tier.id);
                    return found ? { row: found } : { code: "RECORD_NOT_FOUND" };
                },
                onFail: () => dismiss(hint),
            });
        }
        return hint;
    }

    function save(mode: FormMode, source: PolicyRow | null, input: PolicyInput) {
        const editing = mode === "edit" && source !== null;
        const id = editing ? source.id : newId();
        const reopenErrors = (failure: Failure): FormErrors | undefined =>
            failure.code === "DUPLICATE_NETWORK_CODE" ? { networkName: t.errNetworkDuplicate } : undefined;
        // Co-pay is an optional local override: empty means "dynamic via NPHIES".
        const hasCopay = input.copayValue.trim() !== "";
        const build = (previous: PolicyRow | null): PolicyRow => ({
            id,
            providerId: previous?.providerId ?? input.providerId,
            nameEn: input.nameEn,
            nameAr: input.nameAr || null,
            policyNumber: input.policyNumber || null,
            networkName: input.networkName || null,
            standardTier: previous?.standardTier ?? null,
            rulesConfigured: hasCopay,
            copayType: input.copayType,
            copayValue: hasCopay ? String(Number(input.copayValue)) : "0",
            maxPatientShare: hasCopay && input.copayType === "PERCENTAGE" && input.maxPatientShare ? String(Number(input.maxPatientShare)) : null,
            isActive: input.isActive,
            preApprovalConsultation: input.preApprovalConsultation,
            preApprovalServices: input.preApprovalServices,
            excludedClinicIds: input.excludedClinicIds,
            patientCount: previous?.patientCount ?? 0,
            createdAt: previous?.createdAt ?? new Date().toISOString(),
        });

        if (editing) {
            const latest = rowsRef.current.find((item) => item.id === source.id) ?? source;
            const higher = input.isActive ? higherTierRows(rowsRef.current, latest).filter((item) => !item.isActive) : [];
            const request = once(() => updatePolicyAction({ ...input, policyId: id }));
            const hint = linkHigherTiers(higher, request);
            commit(t.updated, {
                id,
                apply: (row) => row && build(row),
                run: async () => toOutcome(await request()),
            }, {
                reopen: (failure) => ({ type: "form", mode: "edit", id, draft: input, errors: reopenErrors(failure), nonce: nonce() }),
                extraOnFail: () => { if (hint) dismiss(hint); },
            });
            return;
        }

        const optimistic = build(null);
        setQuery("");
        setStatus("ALL");
        if (showPayerFilter && payerFilter !== "ALL" && payerFilter !== input.providerId) setPayerChoice(input.providerId);
        setNetwork("ALL");
        setPage(1);
        commit(t.created, {
            id,
            isCreate: true,
            apply: () => optimistic,
            run: async () => toOutcome(await createPolicyAction({ ...input, id })),
        }, { reopen: (failure) => ({ type: "form", mode: "create", id: null, draft: input, errors: reopenErrors(failure), nonce: nonce() }) });
    }

    function toggle(clicked: PolicyRow) {
        // Always decide from the freshest optimistic row, so two rapid clicks (ON then OFF) never compute the same target state.
        const row = rowsRef.current.find((item) => item.id === clicked.id) ?? clicked;
        const next = !row.isActive;
        if (next && !providers.find((p) => p.id === row.providerId)?.isOperational) {
            return void notify("error", t.codes.PAYER_INACTIVE!);
        }

        // No co-pay gate: the class switches immediately (optimistically) even without a local co-pay override.
        const higher = next ? higherTierRows(rowsRef.current, row).filter((item) => !item.isActive) : [];
        // The server call is queued behind any in-flight request for this row (see useOptimisticRows),
        // so requests for the same class reach the database strictly in click order.
        const request = once(() => setPolicyActiveStatusAction(row.id, next));
        const hint = linkHigherTiers(higher, request);

        commit(next ? t.activated : t.deactivated, {
            id: row.id,
            apply: (current) => current && { ...current, isActive: next },
            run: async () => toOutcome(await request()),
        }, { extraOnFail: () => { if (hint) dismiss(hint); } });
    }

    function remove(row: PolicyRow) {
        if (row.standardTier !== null) return void notify("error", t.codes.STANDARD_CLASS!);
        if (row.patientCount > 0) return void notify("error", t.codes.POLICY_IN_USE!);
        commit(t.deleted, {
            id: row.id,
            apply: () => null,
            run: async () => {
                const result = await deletePolicyAction(row.id);
                return result.success || result.code === "RECORD_NOT_FOUND" ? { row: null } : { error: result.error, code: result.code };
            },
        });
    }

    const payerOrder = useMemo(() => new Map(providers.map((p, index) => [p.id, index])), [providers]);
    const scoped = useMemo(
        () =>
            rows
                .filter((r) => payerFilter === "ALL" || r.providerId === payerFilter)
                // Grouped by payer, then VIP > NW1 > NW2 > NW3, then custom classes in a deterministic order.
                .sort(
                    (a, b) =>
                        (payerOrder.get(a.providerId) ?? Number.MAX_SAFE_INTEGER) - (payerOrder.get(b.providerId) ?? Number.MAX_SAFE_INTEGER) ||
                        tierRank(a) - tierRank(b) ||
                        a.nameEn.localeCompare(b.nameEn, "en") ||
                        a.id.localeCompare(b.id),
                ),
        [rows, payerFilter, payerOrder],
    );
    const networks = Array.from(new Set(scoped.flatMap((r) => (r.networkName ? [r.networkName] : []))))
        .sort((a, b) => networkRank(a) - networkRank(b) || a.localeCompare(b, "en"));
    const networkFilter = networks.includes(network) ? network : "ALL";
    const needle = useDeferredValue(query).trim().toLocaleLowerCase();
    const filtered = useMemo(
        () => scoped.filter((r) => {
            if (status === "ACTIVE" && !r.isActive) return false;
            if (status === "INACTIVE" && r.isActive) return false;
            if (networkFilter !== "ALL" && r.networkName !== networkFilter) return false;
            return !needle || `${r.nameEn} ${r.nameAr ?? ""} ${r.networkName ?? ""} ${r.policyNumber ?? ""}`.toLocaleLowerCase().includes(needle);
        }),
        [scoped, status, networkFilter, needle],
    );
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const currentPage = Math.min(page, totalPages);
    const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
    const firstPage = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
    const pages = Array.from({ length: Math.min(5, totalPages) }, (_, i) => firstPage + i);
    const hasFilters = query !== "" || status !== "ALL" || networkFilter !== "ALL" || (showPayerFilter && payerFilter !== "ALL");
    const canAdd = providers.some((p) => p.isOperational && (payerFilter === "ALL" || p.id === payerFilter));
    const target = modal?.id ? rows.find((r) => r.id === modal.id) ?? null : null;
    const PrevIcon = isRtl ? ChevronRight : ChevronLeft;
    const NextIcon = isRtl ? ChevronLeft : ChevronRight;
    const chip = "rounded-full border border-slate-200 px-4 py-1.5 text-sm font-medium dark:border-slate-700";
    const heading = selected ? `${t.title} — ${nameOf(selected)}` : awaitingContext ? t.title : `${t.title} — ${t.allPayers}`;

    return (
        <div dir={isRtl ? "rtl" : "ltr"} lang={locale} className="min-h-screen bg-slate-50 text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100">
            <div className="flex min-h-screen">
                <AdminSidebar locale={locale} activeHref="/admin/insurance/policies" open={sidebarOpen} onClose={() => setSidebarOpen(false)} />

                <main className="min-w-0 flex-1">
                    <AdminHeader locale={locale} onMenuOpen={() => setSidebarOpen(true)} />

                    <div className="mx-auto max-w-[1800px] space-y-5 p-4 sm:p-6 xl:p-8">
                        <nav className="flex flex-wrap items-center gap-2 text-sm text-slate-500">
                            <Link href={PAYERS_HREF} className="transition-colors duration-150 hover:text-teal-500">{t.companies}</Link>
                            /
                            <span className="text-teal-600 dark:text-teal-400">{t.manage}</span>
                            {selected && (
                                <Link href={POLICIES_HREF} className="ms-3 text-teal-600 transition-colors duration-150 hover:text-teal-500 dark:text-teal-300">{t.allPayers}</Link>
                            )}
                        </nav>

                        <header className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900 lg:flex-row lg:items-start">
                            <div className="min-w-0 space-y-4">
                                <div className="flex flex-wrap items-center gap-4">
                                    {selected && <PayerBadge seed={selected.nphiesPayerId ?? selected.id} name={selected.nameEn} />}
                                    <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">{heading}</h1>
                                    {selected?.providerCode && (
                                        <span className="rounded-full bg-slate-100 px-4 py-1.5 text-sm dark:bg-slate-800">{t.providerCode}: <b dir="ltr">{selected.providerCode}</b></span>
                                    )}
                                    {selected?.contractExpiryDate && (
                                        <span className="rounded-full bg-slate-100 px-4 py-1.5 text-sm dark:bg-slate-800">{t.contractExpires}: <b>{formatDate(selected.contractExpiryDate, locale)}</b></span>
                                    )}
                                </div>
                                <div className="flex flex-wrap gap-3">
                                    <span className={chip}>{t.classes(scoped.length)}</span>
                                    <span className={chip}>{t.activeCount(scoped.filter((r) => r.isActive).length)}</span>
                                    <span className={`${chip} text-amber-600 dark:text-amber-400`}>{t.exceptions(scoped.filter((r) => r.excludedClinicIds.length > 0).length)}</span>
                                </div>
                                {selected && !selected.isOperational && (
                                    <p className="flex items-center gap-2 text-sm font-medium text-amber-600 dark:text-amber-400"><Info className="h-4 w-4 shrink-0" />{t.payerInactiveNote}</p>
                                )}
                            </div>
                            <button type="button" disabled={loading || !canAdd} onClick={() => setModal({ type: "form", mode: "create", id: null, nonce: nonce() })} className={`${primaryButton} h-12 shrink-0`}>
                                <Plus className="h-5 w-5" />{t.add}
                            </button>
                        </header>

                        <section className={`grid gap-3 md:grid-cols-2 ${showPayerFilter ? "xl:grid-cols-[1.6fr_1.2fr_.9fr_.9fr_auto]" : "xl:grid-cols-[1.8fr_.9fr_.9fr_auto]"}`}>
                            <label className="relative block">
                                <Search className="pointer-events-none absolute start-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
                                <input value={query} maxLength={120} aria-label={t.search} placeholder={t.search} onChange={(e) => { setQuery(e.target.value); setPage(1); }} className={`${inputClass} ps-12`} />
                            </label>
                            {showPayerFilter && (
                                <Dropdown label={t.allPayers} value={payerFilter} onChange={(v) => { setPayerChoice(v); setNetwork("ALL"); setPage(1); }}
                                    options={[{ value: "ALL", label: t.allPayers }, ...providers.map((p) => ({ value: p.id, label: nameOf(p), badge: { seed: p.nphiesPayerId ?? p.id, name: p.nameEn } }))]} />
                            )}
                            <Dropdown label={t.allStatuses} value={status} onChange={(v) => { setStatus(v as StatusFilter); setPage(1); }}
                                options={[{ value: "ALL", label: t.allStatuses }, { value: "ACTIVE", label: t.accepted }, { value: "INACTIVE", label: t.notCovered }]} />
                            <Dropdown label={t.allNetworks} value={networkFilter} onChange={(v) => { setNetwork(v); setPage(1); }}
                                options={[{ value: "ALL", label: t.allNetworks }, ...networks.map((n) => ({ value: n, label: n }))]} />
                            <button type="button" disabled={!hasFilters} onClick={() => { setQuery(""); setStatus("ALL"); setNetwork("ALL"); if (showPayerFilter) setPayerChoice("ALL"); setPage(1); }} className={`${outlineButton} h-12`}>
                                <RotateCcw className="h-4 w-4" />{t.reset}
                            </button>
                        </section>

                        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/70">
                            {loadError ? (
                                <div className="flex min-h-64 flex-col items-center justify-center gap-4">
                                    <CircleAlert className="h-8 w-8 text-teal-500" />
                                    <p className="text-sm">{t.loadFailed}</p>
                                    <button type="button" onClick={() => void load()} className={primaryButton}>{t.retry}</button>
                                </div>
                            ) : (
                                <>
                                    <div className="overflow-x-auto">
                                        <table className="w-full min-w-[1050px] border-collapse">
                                            <caption className="sr-only">{t.title}</caption>
                                            <thead>
                                                <tr className="border-b border-slate-200 text-sm font-bold dark:border-slate-800">
                                                    {[t.colName, t.colEligibility, t.colCopay, t.colPre, t.colExceptions, t.colEdit].map((label) => (
                                                        <th key={label} className="px-5 py-5 text-start">{label}</th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody aria-busy={loading} className="divide-y divide-slate-200 dark:divide-slate-800">
                                                {loading ? (
                                                    Array.from({ length: PAGE_SIZE }, (_, i) => (
                                                        <tr key={i} className="animate-pulse">
                                                            {Array.from({ length: 6 }, (_, j) => (
                                                                <td key={j} className="px-5 py-6"><div className="h-6 w-4/5 rounded bg-slate-200 dark:bg-slate-800" /></td>
                                                            ))}
                                                        </tr>
                                                    ))
                                                ) : visible.length === 0 ? (
                                                    <tr><td colSpan={6} className="h-56 text-center text-sm text-slate-500">{scoped.length ? t.empty : t.emptyAll}</td></tr>
                                                ) : (
                                                    visible.map((row) => {
                                                        const payer = providers.find((p) => p.id === row.providerId);
                                                        const out = clinics.filter((c) => row.excludedClinicIds.includes(c.id));
                                                        const amber = row.preApprovalConsultation;
                                                        return (
                                                            <tr key={row.id} className={`transition-colors duration-150 hover:bg-teal-600/5 ${modal?.id === row.id ? "bg-teal-600/10" : ""}`}>
                                                                <td className="px-5 py-5">
                                                                    <p className="flex flex-wrap items-center gap-2 text-base font-bold">
                                                                        <span>
                                                                            {nameOf(row)}
                                                                            {row.networkName && <span className="font-semibold text-slate-500 dark:text-slate-400"> — <bdi>{row.networkName}</bdi></span>}
                                                                        </span>
                                                                        {row.standardTier && <span className="rounded-md bg-teal-600/10 px-2 py-0.5 text-[11px] font-semibold text-teal-700 dark:text-teal-300">{t.standard}</span>}
                                                                    </p>
                                                                    {row.policyNumber && <p dir="ltr" className="text-sm text-slate-500 rtl:text-end">{row.policyNumber}</p>}
                                                                    {showPayerFilter && payerFilter === "ALL" && payer && (
                                                                        <p className="mt-1 flex items-center gap-2 text-xs text-slate-500"><PayerBadge small seed={payer.nphiesPayerId ?? payer.id} name={payer.nameEn} />{nameOf(payer)}</p>
                                                                    )}
                                                                </td>
                                                                <td className="px-5 py-5">
                                                                    <div className="flex flex-col items-start gap-1.5">
                                                                        <Toggle checked={row.isActive} onChange={() => toggle(row)} label={`${t.colEligibility}: ${nameOf(row)}`} />
                                                                        <span className="text-xs text-slate-500 dark:text-slate-400">{row.isActive ? t.accepted : t.notCovered}</span>
                                                                    </div>
                                                                </td>
                                                                <td className="px-5 py-5 text-sm font-medium">
                                                                    {row.rulesConfigured ? (
                                                                        copayLabel(row, t)
                                                                    ) : (
                                                                        <div className="flex flex-col items-start gap-1">
                                                                            <span className={`${badge} bg-teal-500/10 text-teal-700 dark:text-teal-300`}>{t.dynamicNphies}</span>
                                                                            <span className="text-xs font-normal text-slate-500 dark:text-slate-400">{t.noLocalOverride}</span>
                                                                        </div>
                                                                    )}
                                                                </td>
                                                                <td className="px-5 py-5">
                                                                    <span className={`${badge} ${amber ? "bg-amber-500/10 text-amber-600 dark:text-amber-400" : row.preApprovalServices ? "bg-teal-500/10 text-teal-700 dark:text-teal-300" : "bg-slate-500/10 text-slate-500"}`}>
                                                                        {amber ? (row.preApprovalServices ? t.preBoth : t.preConsult) : row.preApprovalServices ? t.preServices : t.preNone}
                                                                    </span>
                                                                </td>
                                                                <td className="px-5 py-5">
                                                                    {row.excludedClinicIds.length ? (
                                                                        <span title={out.map(nameOf).join(", ")} className={`${badge} bg-rose-500/10 text-rose-500`}>
                                                                            {t.excluded}: {out[0] ? nameOf(out[0]) : row.excludedClinicIds.length}
                                                                            {out.length > 1 ? ` +${out.length - 1}` : ""}
                                                                        </span>
                                                                    ) : (
                                                                        <span className={`${badge} bg-emerald-500/10 text-emerald-600 dark:text-emerald-400`}>{t.allIncluded}</span>
                                                                    )}
                                                                </td>
                                                                <td className="px-5 py-5">
                                                                    <div className="flex items-center gap-1">
                                                                        <button type="button" onClick={() => setModal({ type: "form", mode: "edit", id: row.id, nonce: nonce() })} className="flex items-center gap-1.5 rounded-lg px-2 py-2 text-sm font-semibold text-teal-600 transition-colors duration-150 hover:bg-teal-600/10 dark:text-teal-300">
                                                                            <Pencil className="h-4 w-4" />{t.edit}
                                                                        </button>
                                                                        <button type="button" aria-label={t.duplicate} title={t.duplicate} onClick={() => setModal({ type: "form", mode: "duplicate", id: row.id, nonce: nonce() })} className="rounded-lg p-2 text-slate-500 transition-colors duration-150 hover:bg-teal-600/10 hover:text-teal-500">
                                                                            <Copy className="h-4 w-4" />
                                                                        </button>
                                                                        {row.standardTier === null && (
                                                                            <button type="button" aria-label={t.delete} title={t.delete} onClick={() => setModal({ type: "delete", id: row.id, nonce: nonce() })} className="rounded-lg p-2 text-slate-500 transition-colors duration-150 hover:bg-rose-500/10 hover:text-rose-500">
                                                                                <Trash2 className="h-4 w-4" />
                                                                            </button>
                                                                        )}
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })
                                                )}
                                            </tbody>
                                        </table>
                                    </div>

                                    {!loading && (
                                        <div className="flex flex-col items-center justify-between gap-3 border-t border-slate-200 px-6 py-4 dark:border-slate-800 sm:flex-row">
                                            <p className="text-sm text-slate-500">
                                                {t.showing(filtered.length ? (currentPage - 1) * PAGE_SIZE + 1 : 0, Math.min(currentPage * PAGE_SIZE, filtered.length), filtered.length)}
                                            </p>
                                            <nav className="flex gap-2">
                                                <button type="button" aria-label={t.previous} disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} className={`${outlineButton} !h-10 w-10 !px-0`}><PrevIcon className="h-4 w-4" /></button>
                                                {pages.map((n) => (
                                                    <button key={n} type="button" aria-current={n === currentPage ? "page" : undefined} onClick={() => setPage(n)} className={`${n === currentPage ? primaryButton : outlineButton} !h-10 w-10 !px-0`}>{n}</button>
                                                ))}
                                                <button type="button" aria-label={t.next} disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)} className={`${outlineButton} !h-10 w-10 !px-0`}><NextIcon className="h-4 w-4" /></button>
                                            </nav>
                                        </div>
                                    )}
                                </>
                            )}
                        </section>
                    </div>
                </main>
            </div>

            {modal?.type === "form" && (modal.mode === "create" || target) && (
                <ClassModal key={modal.nonce} mode={modal.mode} source={target} draft={modal.draft} serverErrors={modal.errors}
                    defaultProviderId={payerFilter === "ALL" ? "" : payerFilter}
                    lockPayer={selected !== null}
                    providers={providers} clinics={clinics} rows={rows} t={t} isRtl={isRtl}
                    onClosed={() => setModal(null)} onSubmit={(input) => save(modal.mode, target, input)} />
            )}

            {modal?.type === "delete" && target && (
                <Modal key={modal.nonce} title={t.deleteTitle} isRtl={isRtl} closeLabel={t.close} onClosed={() => setModal(null)} width="max-w-md">
                    {(close) => (
                        <div className="px-6 pb-6 sm:px-8">
                            <p className="text-sm text-slate-600 dark:text-slate-300">{t.deleteBody(nameOf(target))}</p>
                            <div className="mt-6 flex justify-end gap-3">
                                <button type="button" onClick={close} className={outlineButton}>{t.cancel}</button>
                                <button type="button" onClick={() => { remove(target); close(); }} className={`${primaryButton} !bg-rose-600 hover:!bg-rose-500`}><Trash2 className="h-4 w-4" />{t.delete}</button>
                            </div>
                        </div>
                    )}
                </Modal>
            )}

            <div role="status" aria-live="polite" className="pointer-events-none fixed bottom-6 end-6 z-[200] flex flex-col items-end gap-3">
                {toasts.map((toast) => (
                    <div key={toast.id} className={`pointer-events-auto flex max-w-md items-start gap-3 rounded-xl border bg-white p-4 text-sm shadow-2xl dark:bg-slate-900 ${toast.kind === "success" ? "border-teal-600/40" : "border-rose-500/40"}`}>
                        {toast.kind === "success" ? <CheckCircle2 className="h-5 w-5 shrink-0 text-teal-500" /> : <CircleAlert className="h-5 w-5 shrink-0 text-rose-500" />}
                        <p className="min-w-0 flex-1 break-words">{toast.message}</p>
                        <button type="button" onClick={() => dismiss(toast.id)} aria-label={t.close}><X className="h-4 w-4 text-slate-500" /></button>
                    </div>
                ))}
            </div>
        </div>
    );
}

export default function PoliciesTiersPage(props: { initialLocale: Locale }) {
    return (
        <Suspense fallback={null}>
            <PoliciesView {...props} />
        </Suspense>
    );
}