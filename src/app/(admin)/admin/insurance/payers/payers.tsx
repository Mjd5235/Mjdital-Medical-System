// app/admin/insurance/payers/payers.tsx
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
    AlertTriangle, ArrowRight, CheckCircle2, ChevronLeft, ChevronRight, CircleAlert, Download,
    Info, Lock, Pencil, Plus, Search, Settings, Trash2, X,
} from "lucide-react";
import type { Locale } from "@/lib/i18n/types";
import AdminSidebar from "@/components/AdminPortalSidebar/Sidebar";
import AdminHeader from "@/components/AdminPortalHeader/Header";
import {
    createPayerAction, deletePayerAction, getPayersAction, importNphiesDirectoryAction, saveContractAction,
    setPayerActiveStatusAction, updatePayerAction,
    type PayerActionResult, type PayerFieldErrors, type PayerFormInput, type PayerRow,
} from "./actions";

const PAGE_SIZE = 8;
const STANDARD_CLASS_COUNT = 4;
const RENEWAL_ALERT_DAYS = 30;

/* ------------------------------------------------------------------ */
/* messages                                                            */
/* ------------------------------------------------------------------ */

const en = {
    root: "Insurance & Contracts",
    title: "Insurance Providers",
    subtitle: "Activate contracted providers and connect them to NPHIES",
    search: "Search insurance companies...",
    all: "All", contracted: "Contracted", inactive: "Inactive", active: "Active", suspended: "Suspended",
    add: "Add Custom Company",
    importDirectory: (n: number) => `Import NPHIES Directory (${n})`,
    importing: "Importing…",
    imported: (n: number) => `${n} companies imported as inactive.`,
    providerCode: "Provider Code",
    providerCodeHelp: "NPHIES identifies your facility by its unified NPHIES facility license / CHID. A payer's internal provider code is only for administrative and financial reconciliation.",
    expiry: "Contract Expiry",
    classes: (a: number, b: number) => `${a} of ${b} classes active`,
    noClasses: "No classes yet",
    notContracted: "Not contracted",
    noActiveClasses: "No active classes",
    manage: "Manage Classes",
    activate: "Activate",
    settings: "Contract settings",
    contractTitle: "Contract Settings",
    contractSubtitle: "Optional contract details",
    payerCode: "Official NPHIES Payer Code",
    verified: "NPHIES Directory Match",
    custom: "Custom Payer ID",
    expiryDate: "Contract Expiry Date",
    expiryHelp: "NPHIES enforces live eligibility and coverage on its side. This date is only an administrative reminder, with a renewal alert 30 days ahead.",
    clearDate: "Clear date",
    autoSuspend: "Auto-suspend patient intake after contract expiry",
    autoSuspendHelp: "When enabled, the company is marked suspended for new intake after the contract end date.",
    autoSuspendNeedsDate: "Applies only when a contract expiry date is set. Without a date, the company is never suspended.",
    optional: "Optional",
    expiresIn: (n: number) => (n === 0 ? "Contract expires today" : `Contract expires in ${n} days`),
    expiredAgo: (n: number) => `Contract expired ${n} days ago`,
    saveActivate: "Save & Activate Company",
    saveChanges: "Save Changes",
    editDetails: "Edit details",
    delete: "Delete company",
    cancel: "Cancel",
    closeButton: "Close",
    save: "Save Company",
    addTitle: "Add Custom Company",
    editTitle: "Edit Company Details",
    nameEn: "Company Name (English)",
    nameAr: "Company Name (Arabic)",
    nphies: "NPHIES Payer ID",
    tax: "Tax Registration Number",
    officialNote: "Official NPHIES master data cannot be modified",
    locked: "Locked",
    errName: "Enter the company name in Arabic or English.",
    errNphies: "Use 2–40 letters, digits, dots, dashes or underscores.",
    errNphiesTaken: "This NPHIES Payer ID is already registered.",
    errTax: "Enter 15 digits starting and ending with 3.",
    errProvider: "Use 2–40 letters, digits, . _ / - or leave it empty.",
    errExpiry: "Enter a complete, valid date or leave it empty.",
    errExpired: "This date has passed. Extend or clear it, or turn off auto-suspend.",
    deleteTitle: "Delete this company?",
    deleteBody: (name: string) => `“${name}” will be permanently removed.`,
    created: "Company added. Activate it from its card.",
    updated: "Company updated.",
    contractSaved: "Contract saved and company activated.",
    contractUpdated: "Contract settings saved.",
    activated: "Company activated. Set up its classes in Manage Classes.",
    deactivated: "Company deactivated. Its classes are now off.",
    deleted: "Company deleted.",
    failed: "The operation failed and was reverted.",
    loadFailed: "Unable to load insurance companies.",
    retry: "Try again",
    empty: "No companies match your search.",
    showing: (a: number, b: number, n: number) => `Showing ${a}–${b} of ${n} companies`,
    previous: "Previous page", next: "Next page", close: "Close",
    codes: {
        UNAUTHORIZED: "Your session has expired. Sign in and try again.",
        RECORD_NOT_FOUND: "The company no longer exists. Refresh the page.",
        DUPLICATE_RECORD: "A company with the same name, NPHIES ID or tax number already exists.",
        CONTRACT_EXPIRED: "This contract has expired. Open Contract Settings to extend or clear the date, or turn off auto-suspend.",
        INVALID_PROVIDER_CODE: "Enter a valid provider code or leave it empty.",
        INVALID_EXPIRY: "Enter a valid contract expiry date or leave it empty.",
        NPHIES_REQUIRED: "Add the NPHIES Payer ID before activating.",
        HAS_PATIENTS: "This company has patients. Deactivate it instead.",
        HAS_CLASSES: "Delete this company's classes first.",
        OFFICIAL_LOCKED: "Official NPHIES master data cannot be modified or deleted.",
        OFFICIAL_ID_RESERVED: "This NPHIES Payer ID belongs to an official payer. Import the NPHIES directory instead.",
    } as Record<string, string>,
};

type Messages = typeof en;

const ar: Messages = {
    root: "إدارة التأمين والعقود",
    title: "شركات التأمين",
    subtitle: "فعّل الشركات المتعاقدة واربطها بمنصة نفيس",
    search: "ابحث عن شركة تأمين...",
    all: "الكل", contracted: "المتعاقدة", inactive: "غير النشطة", active: "نشطة", suspended: "موقوفة",
    add: "إضافة شركة مخصصة",
    importDirectory: (n) => `استيراد دليل نفيس (${n})`,
    importing: "جارٍ الاستيراد…",
    imported: (n) => `تم استيراد ${n} شركة بحالة غير نشطة.`,
    providerCode: "رمز مقدم الخدمة",
    providerCodeHelp: "تتعرّف منصة نفيس على منشأتك عبر ترخيص المنشأة الموحد في نفيس / معرّف CHID. أما رمز مقدم الخدمة الداخلي لدى شركة التأمين فهو للمطابقة الإدارية والمالية فقط.",
    expiry: "انتهاء العقد",
    classes: (a, b) => `${a} من ${b} فئات نشطة`,
    noClasses: "لا توجد فئات",
    notContracted: "غير متعاقدة",
    noActiveClasses: "لا توجد فئات نشطة",
    manage: "إدارة الفئات",
    activate: "تفعيل",
    settings: "إعدادات العقد",
    contractTitle: "إعدادات العقد",
    contractSubtitle: "بيانات العقد الاختيارية",
    payerCode: "رمز نفيس الرسمي للجهة الدافعة",
    verified: "مطابق لدليل نفيس",
    custom: "معرّف مخصص",
    expiryDate: "تاريخ انتهاء العقد",
    expiryHelp: "تطبّق منصة نفيس التحقق الفوري من الأهلية والتغطية من جانبها. هذا التاريخ تذكير إداري فقط، مع تنبيه للتجديد قبل 30 يومًا.",
    clearDate: "مسح التاريخ",
    autoSuspend: "إيقاف استقبال المرضى تلقائيًا بعد انتهاء العقد",
    autoSuspendHelp: "عند التفعيل تُعد الشركة موقوفة للاستقبال الجديد بعد تاريخ انتهاء العقد.",
    autoSuspendNeedsDate: "يُطبّق فقط عند تحديد تاريخ انتهاء للعقد. بدون تاريخ لا تُوقف الشركة أبدًا.",
    optional: "اختياري",
    expiresIn: (n) => (n === 0 ? "ينتهي العقد اليوم" : `ينتهي العقد خلال ${n} يومًا`),
    expiredAgo: (n) => `انتهى العقد منذ ${n} يومًا`,
    saveActivate: "حفظ وتفعيل الشركة",
    saveChanges: "حفظ التغييرات",
    editDetails: "تعديل البيانات",
    delete: "حذف الشركة",
    cancel: "إلغاء",
    closeButton: "إغلاق",
    save: "حفظ الشركة",
    addTitle: "إضافة شركة مخصصة",
    editTitle: "تعديل بيانات الشركة",
    nameEn: "اسم الشركة (بالإنجليزية)",
    nameAr: "اسم الشركة (بالعربية)",
    nphies: "معرّف نفيس للجهة الدافعة",
    tax: "رقم التسجيل الضريبي",
    officialNote: "لا يمكن تعديل بيانات نفيس الرسمية",
    locked: "مقفل",
    errName: "أدخل اسم الشركة بالعربية أو الإنجليزية.",
    errNphies: "استخدم من 2 إلى 40 حرفًا أو رقمًا أو نقطة أو شرطة.",
    errNphiesTaken: "معرّف نفيس مسجل مسبقًا.",
    errTax: "أدخل 15 رقمًا تبدأ وتنتهي بالرقم 3.",
    errProvider: "استخدم من 2 إلى 40 حرفًا أو رقمًا أو . _ / - أو اتركه فارغًا.",
    errExpiry: "أدخل تاريخًا كاملًا وصحيحًا أو اتركه فارغًا.",
    errExpired: "هذا التاريخ منقضٍ. مدّده أو امسحه، أو أوقف الإيقاف التلقائي.",
    deleteTitle: "حذف هذه الشركة؟",
    deleteBody: (name) => `سيتم حذف «${name}» نهائيًا.`,
    created: "تمت إضافة الشركة. فعّلها من بطاقتها.",
    updated: "تم تحديث الشركة.",
    contractSaved: "تم حفظ العقد وتفعيل الشركة.",
    contractUpdated: "تم حفظ إعدادات العقد.",
    activated: "تم تفعيل الشركة. اضبط فئاتها من إدارة الفئات.",
    deactivated: "تم إيقاف الشركة وأصبحت فئاتها غير مفعّلة.",
    deleted: "تم حذف الشركة.",
    failed: "فشلت العملية وتمت إعادة الحالة السابقة.",
    loadFailed: "تعذر تحميل شركات التأمين.",
    retry: "إعادة المحاولة",
    empty: "لا توجد شركات تطابق البحث.",
    showing: (a, b, n) => `عرض ${a}–${b} من ${n} شركة`,
    previous: "الصفحة السابقة", next: "الصفحة التالية", close: "إغلاق",
    codes: {
        UNAUTHORIZED: "انتهت الجلسة. سجّل الدخول مرة أخرى.",
        RECORD_NOT_FOUND: "لم تعد الشركة موجودة. حدّث الصفحة.",
        DUPLICATE_RECORD: "توجد شركة بنفس الاسم أو معرّف نفيس أو الرقم الضريبي.",
        CONTRACT_EXPIRED: "العقد منتهٍ. افتح إعدادات العقد لتمديد التاريخ أو مسحه، أو أوقف الإيقاف التلقائي.",
        INVALID_PROVIDER_CODE: "أدخل رمز مقدم خدمة صحيحًا أو اتركه فارغًا.",
        INVALID_EXPIRY: "أدخل تاريخ انتهاء صحيحًا أو اتركه فارغًا.",
        NPHIES_REQUIRED: "أضف معرّف نفيس قبل التفعيل.",
        HAS_PATIENTS: "الشركة مرتبطة بمرضى. أوقفها بدلًا من حذفها.",
        HAS_CLASSES: "احذف فئات الشركة أولًا.",
        OFFICIAL_LOCKED: "لا يمكن تعديل بيانات نفيس الرسمية أو حذفها.",
        OFFICIAL_ID_RESERVED: "معرّف نفيس هذا يخص جهة رسمية. استورد دليل نفيس بدلًا من ذلك.",
    },
};

/* ------------------------------------------------------------------ */
/* styles & helpers                                                    */
/* ------------------------------------------------------------------ */

const inputClass =
    "h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-sm text-slate-900 outline-none transition-colors duration-150 placeholder:text-slate-500 focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 aria-[invalid=true]:border-rose-500 dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-100 dark:disabled:bg-slate-900 dark:disabled:text-slate-400 dark:[color-scheme:dark]";
const primaryButton =
    "inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-teal-600 px-5 text-sm font-semibold text-white transition-colors duration-150 hover:bg-teal-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:ring-offset-slate-950";
const outlineButton =
    "inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 px-5 text-sm font-semibold text-slate-800 transition-colors duration-150 hover:border-teal-500 hover:text-teal-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-100 dark:hover:text-teal-300";

/** Muted tints that sit well on the slate-950 / teal visual identity. */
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

function PayerBadge({ seed, name }: { seed: string; name: string }) {
    return (
        <span aria-hidden="true" dir="ltr" className={`grid h-14 w-14 shrink-0 place-items-center rounded-xl border text-lg font-bold tracking-wide ${badgeTone(seed)}`}>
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

function todayInRiyadh(): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function daysUntil(date: string): number {
    return Math.round((Date.parse(date) - Date.parse(todayInRiyadh())) / 86_400_000);
}

/** No expiry date means an open-ended contract: never suspended. */
function isSuspended(payer: PayerRow): boolean {
    if (!payer.contractExpiryDate || !payer.autoSuspendOnExpiry) return false;
    return daysUntil(payer.contractExpiryDate) < 0;
}

function isOperational(payer: PayerRow): boolean {
    return payer.isActive && !isSuspended(payer);
}

function formatDate(date: string, locale: Locale): string {
    return new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-ca-gregory-nu-latn" : "en-US", {
        month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
    }).format(new Date(`${date}T00:00:00Z`));
}

function latinDigits(value: string): string {
    return value
        .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/* ------------------------------------------------------------------ */
/* cross-page sync: in-flight mutations survive client-side navigation */
/* ------------------------------------------------------------------ */

/**
 * The policies page keeps saving class toggles after the user navigates here. Loading while those requests are
 * still in flight would show intermediate data ("4 of 4 classes active" after NW3 was already switched off),
 * so every read waits for the shared in-flight counter to drain first. The same helper exists in the policies page.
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

type Failure = { error?: string; code?: string; fieldErrors?: PayerFieldErrors };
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

    // The UI updates now; server calls for the same row run strictly in order.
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

function toOutcome(result: PayerActionResult<{ payer: PayerRow }>): Outcome<PayerRow> {
    return result.success && result.data
        ? { row: result.data.payer }
        : { error: result.error, code: result.code, fieldErrors: result.fieldErrors };
}

/* ------------------------------------------------------------------ */
/* shared UI                                                           */
/* ------------------------------------------------------------------ */

function useEntered(): boolean {
    const [entered, setEntered] = useState(false);
    useEffect(() => {
        const timer = window.setTimeout(() => setEntered(true), 16);
        return () => window.clearTimeout(timer);
    }, []);
    return entered;
}

function Modal({
    title, subtitle, isRtl, closeLabel, onClosed, width = "max-w-[680px]", children,
}: {
    title: string;
    subtitle?: string;
    isRtl: boolean;
    closeLabel: string;
    onClosed: () => void;
    width?: string;
    children: (close: () => void) => ReactNode;
}) {
    const entered = useEntered();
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
        return () => {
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
                const items = dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled]),input:not([disabled]),select,a[href]");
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

function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: () => void; label: string; disabled?: boolean }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={label}
            disabled={disabled}
            onClick={onChange}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:cursor-not-allowed disabled:opacity-40 ${checked ? "bg-teal-500" : "bg-slate-300 dark:bg-slate-600"}`}
        >
            <span className={`h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${checked ? "translate-x-6 rtl:-translate-x-6" : "translate-x-1 rtl:-translate-x-1"}`} />
        </button>
    );
}

function Field({
    label, error, hint, help, locked, lockedLabel, children,
}: { label: string; error?: string; hint?: string; help?: string; locked?: boolean; lockedLabel?: string; children: ReactNode }) {
    return (
        <label className="block min-w-0">
            <span className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-200">
                {label}
                {hint && <span className="text-xs font-normal text-slate-500">{hint}</span>}
                {locked && <Lock aria-label={lockedLabel} className="h-3.5 w-3.5 text-slate-400" />}
            </span>
            {children}
            {error && <span role="alert" className="mt-1 block text-xs font-medium text-rose-500">{error}</span>}
            {help && <span className="mt-1.5 block text-xs leading-relaxed text-slate-500 dark:text-slate-400">{help}</span>}
        </label>
    );
}

/* ------------------------------------------------------------------ */
/* company card                                                        */
/* ------------------------------------------------------------------ */

function PayerCard({
    payer, t, locale, onToggle, onSettings,
}: {
    payer: PayerRow;
    t: Messages;
    locale: Locale;
    onToggle: () => void;
    onSettings: () => void;
}) {
    const entered = useEntered();
    const name = locale === "ar" ? payer.nameAr : payer.nameEn;
    const suspended = isSuspended(payer);
    const operational = isOperational(payer);
    const days = payer.contractExpiryDate ? daysUntil(payer.contractExpiryDate) : null;
    // Inactive or suspended companies never expose active classes.
    const activeClasses = operational ? payer.activeClassCount : 0;
    const lowClasses = activeClasses * 2 <= payer.classCount;
    const showContract = (operational || suspended) && Boolean(payer.providerCode || payer.contractExpiryDate);

    const statusLabel = suspended
        ? t.suspended
        : operational
            ? payer.classCount ? t.classes(activeClasses, payer.classCount) : t.noClasses
            : payer.classCount ? t.noActiveClasses : t.notContracted;
    const statusTone = suspended
        ? "bg-rose-500/10 text-rose-500"
        : !operational || payer.classCount === 0
            ? "bg-slate-500/10 text-slate-500 dark:text-slate-400"
            : lowClasses
                ? "bg-amber-500/10 text-amber-600 dark:text-amber-400"
                : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400";

    return (
        <article className={`flex flex-col self-start rounded-2xl border border-slate-200 bg-white p-6 shadow-lg shadow-black/5 transition-all duration-200 ease-out hover:border-teal-500/50 motion-reduce:transition-none dark:border-slate-800 dark:bg-slate-900 ${entered ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0"}`}>
            <div className="flex items-start gap-3">
                <PayerBadge seed={payer.nphiesPayerId ?? payer.id} name={payer.nameEn} />
                <div className="min-w-0 flex-1">
                    <h3 title={name} className="line-clamp-2 text-base font-bold text-slate-900 dark:text-white">{name}</h3>
                    {payer.nphiesPayerId && (
                        <span dir="ltr" className="mt-1 inline-block rounded-md bg-teal-600/10 px-2 py-0.5 text-xs font-semibold text-teal-700 dark:text-teal-300">
                            NPHIES {payer.nphiesPayerId}
                        </span>
                    )}
                </div>
            </div>

            {showContract && (
                <dl className="mt-4 space-y-1.5 border-t border-slate-200 pt-4 text-sm text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    {payer.providerCode && (
                        <div className="flex gap-1.5"><dt>{t.providerCode}:</dt><dd dir="ltr" className="font-semibold text-slate-900 dark:text-white">{payer.providerCode}</dd></div>
                    )}
                    {payer.contractExpiryDate && (
                        <div className="flex gap-1.5">
                            <dt>{t.expiry}:</dt>
                            <dd className={`font-semibold ${days !== null && days <= RENEWAL_ALERT_DAYS ? "text-amber-500" : "text-slate-900 dark:text-white"}`}>
                                {formatDate(payer.contractExpiryDate, locale)}
                            </dd>
                        </div>
                    )}
                </dl>
            )}

            {(operational || suspended) && days !== null && days <= RENEWAL_ALERT_DAYS && (
                <p className={`mt-3 flex items-center gap-2 text-xs font-medium ${suspended ? "text-rose-500" : "text-amber-500"}`}>
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    {days < 0 ? t.expiredAgo(-days) : t.expiresIn(days)}
                </p>
            )}

            <div className="mt-4 flex items-center justify-between gap-3">
                <span className={`rounded-full px-3 py-1.5 text-xs font-semibold ${statusTone}`}>{statusLabel}</span>
                <span className="flex items-center gap-2 text-sm font-medium">
                    <Toggle checked={operational} onChange={onToggle} label={`${t.active}: ${name}`} />
                    {operational ? t.active : t.inactive}
                </span>
            </div>

            <div className="mt-4 flex gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
                <button type="button" onClick={onSettings} aria-label={t.settings} title={t.settings} className={`${outlineButton} w-12 !px-0`}>
                    <Settings className="h-5 w-5" />
                </button>
                {operational ? (
                    <Link href={`/admin/insurance/policies?payer=${payer.id}`} className={`${primaryButton} flex-1`}>
                        {t.manage} <ArrowRight className="h-4 w-4 rtl:rotate-180" />
                    </Link>
                ) : (
                    // A suspended contract cannot be re-activated until its date or auto-suspend setting changes.
                    <button type="button" onClick={suspended ? onSettings : onToggle} className={`${primaryButton} flex-1`}>
                        {suspended ? t.settings : t.activate} <ArrowRight className="h-4 w-4 rtl:rotate-180" />
                    </button>
                )}
            </div>
        </article>
    );
}

/* ------------------------------------------------------------------ */
/* contract settings modal                                             */
/* ------------------------------------------------------------------ */

type ContractDraft = {
    providerCode: string;
    expiry: string;
    autoSuspend: boolean;
};

function draftFrom(payer: PayerRow): ContractDraft {
    return {
        providerCode: payer.providerCode ?? "",
        expiry: payer.contractExpiryDate ?? "",
        autoSuspend: payer.autoSuspendOnExpiry,
    };
}

function ContractModal({
    payer, initial, t, isRtl, locale, onClosed, onSubmit, onEdit, onDelete,
}: {
    payer: PayerRow;
    initial?: ContractDraft;
    t: Messages;
    isRtl: boolean;
    locale: Locale;
    onClosed: () => void;
    onSubmit: (draft: ContractDraft) => void;
    onEdit: () => void;
    onDelete: () => void;
}) {
    const [draft, setDraft] = useState<ContractDraft>(() => initial ?? draftFrom(payer));
    const [errors, setErrors] = useState<Partial<Record<"providerCode" | "expiry", string>>>({});
    const expiryRef = useRef<HTMLInputElement>(null);
    const set = <K extends keyof ContractDraft>(key: K, value: ContractDraft[K]) => {
        setDraft((current) => ({ ...current, [key]: value }));
        setErrors({});
    };
    const days = draft.expiry ? daysUntil(draft.expiry) : null;
    const hasExpiry = draft.expiry !== "";
    const wasOperational = isOperational(payer);

    function submit(event: FormEvent, close: () => void) {
        event.preventDefault();
        const providerCode = latinDigits(draft.providerCode).trim().toUpperCase();
        const next: typeof errors = {};
        if (providerCode && !/^[A-Z0-9][A-Z0-9._/-]{1,39}$/.test(providerCode)) next.providerCode = t.errProvider;
        // A half-typed date reports an empty value; it must not be silently saved as "no date".
        if (expiryRef.current?.validity.badInput || (draft.expiry && !/^20\d{2}-\d{2}-\d{2}$/.test(draft.expiry))) {
            next.expiry = t.errExpiry;
        } else if (draft.expiry && draft.autoSuspend && daysUntil(draft.expiry) < 0) {
            next.expiry = t.errExpired;
        }
        setErrors(next);
        if (Object.keys(next).length) return;
        onSubmit({ ...draft, providerCode });
        close();
    }

    return (
        <Modal title={`${t.contractTitle} — ${locale === "ar" ? payer.nameAr : payer.nameEn}`} subtitle={t.contractSubtitle} isRtl={isRtl} closeLabel={t.close} onClosed={onClosed} width="max-w-[720px]">
            {(close) => (
                <form noValidate onSubmit={(event) => submit(event, close)}>
                    <div className="max-h-[calc(100dvh-230px)] space-y-5 overflow-y-auto px-6 pb-5 sm:px-8">
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-emerald-500/10 px-4 py-3 text-sm">
                            <span className="flex items-center gap-2 font-medium">
                                <Info className="h-5 w-5 text-emerald-500" />
                                {t.payerCode}: <b dir="ltr">{payer.nphiesPayerId ?? "—"}</b>
                            </span>
                            <span className="rounded-lg bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                                {payer.isOfficial ? t.verified : t.custom}
                            </span>
                        </div>

                        <div className="grid items-start gap-5 sm:grid-cols-2">
                            <Field label={t.providerCode} hint={t.optional} help={t.providerCodeHelp} error={errors.providerCode}>
                                <input dir="ltr" value={draft.providerCode} maxLength={40} autoComplete="off" placeholder="PRV-00000" aria-invalid={Boolean(errors.providerCode)} onChange={(e) => set("providerCode", e.target.value.toUpperCase())} className={inputClass} />
                            </Field>
                            <div className="min-w-0">
                                <Field label={t.expiryDate} hint={t.optional} help={t.expiryHelp} error={errors.expiry}>
                                    <input ref={expiryRef} type="date" dir="ltr" min="2000-01-01" max="2099-12-31" value={draft.expiry} aria-invalid={Boolean(errors.expiry)} onChange={(e) => set("expiry", e.target.value)} className={inputClass} />
                                </Field>
                                {hasExpiry && (
                                    <button type="button" onClick={() => set("expiry", "")} className="mt-2 text-xs font-semibold text-teal-600 dark:text-teal-300">
                                        {t.clearDate}
                                    </button>
                                )}
                            </div>
                        </div>

                        <div className="flex items-start justify-between gap-4 border-y border-slate-200 py-4 dark:border-slate-800">
                            <div>
                                <p className="text-sm font-semibold">{t.autoSuspend}</p>
                                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hasExpiry ? t.autoSuspendHelp : t.autoSuspendNeedsDate}</p>
                            </div>
                            <Toggle checked={hasExpiry && draft.autoSuspend} disabled={!hasExpiry} onChange={() => set("autoSuspend", !draft.autoSuspend)} label={t.autoSuspend} />
                        </div>

                        {days !== null && days <= RENEWAL_ALERT_DAYS && (
                            <p className={`flex items-center gap-2 text-sm font-medium ${days < 0 && draft.autoSuspend ? "text-rose-500" : "text-amber-500"}`}>
                                <AlertTriangle className="h-5 w-5" />
                                {days < 0 ? t.expiredAgo(-days) : t.expiresIn(days)}
                            </p>
                        )}

                        <div className="flex gap-5 text-sm font-semibold">
                            <button type="button" onClick={onEdit} className="flex items-center gap-1.5 text-teal-600 dark:text-teal-300"><Pencil className="h-4 w-4" />{t.editDetails}</button>
                            {!payer.isOfficial && (
                                <button type="button" onClick={onDelete} className="flex items-center gap-1.5 text-rose-500"><Trash2 className="h-4 w-4" />{t.delete}</button>
                            )}
                        </div>
                    </div>

                    <footer className="flex flex-col-reverse gap-3 border-t border-slate-200 px-6 py-4 dark:border-slate-800 sm:flex-row sm:justify-end sm:px-8">
                        <button type="button" onClick={close} className={outlineButton}>{t.cancel}</button>
                        <button type="submit" className={primaryButton}>{wasOperational ? t.saveChanges : t.saveActivate}</button>
                    </footer>
                </form>
            )}
        </Modal>
    );
}

/* ------------------------------------------------------------------ */
/* company details modal                                               */
/* ------------------------------------------------------------------ */

function CompanyModal({
    payer, initial, serverErrors, existing, t, isRtl, onClosed, onSubmit,
}: {
    payer: PayerRow | null;
    initial?: PayerFormInput;
    serverErrors?: PayerFieldErrors;
    existing: PayerRow[];
    t: Messages;
    isRtl: boolean;
    onClosed: () => void;
    onSubmit: (input: PayerFormInput) => void;
}) {
    const locked = payer?.isOfficial === true;
    const [form, setForm] = useState<PayerFormInput>(
        () => initial ?? {
            nameAr: payer?.nameAr ?? "", nameEn: payer?.nameEn ?? "", nphiesPayerId: payer?.nphiesPayerId ?? "",
            taxNumber: payer?.taxNumber ?? "",
        },
    );
    const [errors, setErrors] = useState<PayerFieldErrors>(serverErrors ?? {});
    const fields: Array<{ key: keyof PayerFormInput; label: string; dir: "ltr" | "rtl"; max: number; optional?: boolean }> = [
        { key: "nameEn", label: t.nameEn, dir: "ltr", max: 160 },
        { key: "nameAr", label: t.nameAr, dir: "rtl", max: 160 },
        { key: "nphiesPayerId", label: t.nphies, dir: "ltr", max: 40 },
        { key: "taxNumber", label: t.tax, dir: "ltr", max: 15, optional: true },
    ];

    function submit(event: FormEvent, close: () => void) {
        event.preventDefault();
        if (locked) return;
        const value: PayerFormInput = {
            nameAr: form.nameAr.trim(),
            nameEn: form.nameEn.trim(),
            nphiesPayerId: latinDigits(form.nphiesPayerId).replace(/\s/g, "").toUpperCase(),
            taxNumber: latinDigits(form.taxNumber).replace(/[\s-]/g, ""),
        };
        const next: PayerFieldErrors = {};
        if (!value.nameAr && !value.nameEn) next.nameAr = next.nameEn = t.errName;
        if (!/^[A-Z0-9][A-Z0-9._-]{1,39}$/.test(value.nphiesPayerId)) next.nphiesPayerId = t.errNphies;
        else if (existing.some((p) => p.id !== payer?.id && p.nphiesPayerId === value.nphiesPayerId)) next.nphiesPayerId = t.errNphiesTaken;
        if (value.taxNumber && !/^3\d{13}3$/.test(value.taxNumber)) next.taxNumber = t.errTax;
        setErrors(next);
        if (Object.keys(next).length) return;
        onSubmit(value);
        close();
    }

    return (
        <Modal title={payer ? t.editTitle : t.addTitle} isRtl={isRtl} closeLabel={t.close} onClosed={onClosed}>
            {(close) => (
                <form noValidate onSubmit={(event) => submit(event, close)}>
                    <div className="max-h-[calc(100dvh-230px)] space-y-5 overflow-y-auto px-6 pb-5 sm:px-8">
                        {locked && (
                            <p className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-100 px-4 py-3 text-sm font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-300">
                                <Lock className="h-4 w-4 shrink-0 text-slate-400" />
                                {t.officialNote}
                            </p>
                        )}
                        <div className="grid gap-5 sm:grid-cols-2">
                            {fields.map((field) => (
                                <Field key={field.key} label={field.label} hint={field.optional ? t.optional : undefined} error={errors[field.key]} locked={locked} lockedLabel={t.locked}>
                                    <input
                                        dir={field.dir}
                                        value={form[field.key]}
                                        maxLength={field.max}
                                        autoComplete="off"
                                        disabled={locked}
                                        readOnly={locked}
                                        aria-invalid={Boolean(errors[field.key])}
                                        onChange={(e) => { setForm((c) => ({ ...c, [field.key]: e.target.value })); setErrors({}); }}
                                        className={inputClass}
                                    />
                                </Field>
                            ))}
                        </div>
                    </div>
                    <footer className="flex flex-col-reverse gap-3 border-t border-slate-200 px-6 py-4 dark:border-slate-800 sm:flex-row sm:justify-end sm:px-8">
                        <button type="button" onClick={close} className={outlineButton}>{locked ? t.closeButton : t.cancel}</button>
                        {!locked && <button type="submit" className={primaryButton}>{t.save}</button>}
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
    | { type: "contract"; id: string; draft?: ContractDraft; nonce: number }
    | { type: "company"; id: string | null; draft?: PayerFormInput; errors?: PayerFieldErrors; nonce: number }
    | { type: "delete"; id: string; nonce: number }
    | null;
type Tab = "ALL" | "CONTRACTED" | "INACTIVE";
type Toast = { id: number; kind: "success" | "error"; message: string };

/**
 * `initialPayers` / `initialMissingCount` are optional server props (from payers/page.tsx).
 * Whenever they change (for example after `router.refresh()`), the local state is re-synchronised with them.
 */
export default function InsurancePayersPage({
    initialLocale,
    initialPayers,
    initialMissingCount,
}: {
    initialLocale: Locale;
    initialPayers?: PayerRow[];
    initialMissingCount?: number;
}) {
    const router = useRouter();
    const [locale, setLocale] = useState<Locale>(initialLocale);
    const [sidebarOpen, setSidebarOpen] = useState(false);
    // After the last queued mutation settles, refresh in the background so the client Router Cache stays current.
    const { rows: payers, setBase, mutate } = useOptimisticRows<PayerRow>(() => router.refresh());
    const [loading, setLoading] = useState(initialPayers === undefined);
    const [loadError, setLoadError] = useState(false);
    const [missing, setMissing] = useState(initialMissingCount ?? 0);
    const [importing, setImporting] = useState(false);
    const [query, setQuery] = useState("");
    const [tab, setTab] = useState<Tab>("ALL");
    const [page, setPage] = useState(1);
    const [modal, setModal] = useState<ModalState>(null);
    const [toasts, setToasts] = useState<Toast[]>([]);
    const sequence = useRef(0);
    const loadSequence = useRef(0);

    const t = locale === "ar" ? ar : en;
    const isRtl = locale === "ar";
    const nonce = () => ++sequence.current;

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

    // Server props -> local state: keeps `activeClassCount` / `classCount` fresh whenever the server data changes.
    useEffect(() => {
        if (!initialPayers) return;
        setBase(initialPayers);
        if (typeof initialMissingCount === "number") setMissing(initialMissingCount);
        setLoading(false);
    }, [initialPayers, initialMissingCount, setBase]);

    const load = useCallback(async () => {
        const current = ++loadSequence.current;
        setLoadError(false);
        try {
            // Never read while a class-toggle sequence (possibly started on the policies page) is still in flight.
            await waitForInsuranceSync();
            const result = await getPayersAction();
            // Ignore a response that was overtaken by a newer load.
            if (current !== loadSequence.current) return;
            if (result.success && result.data) {
                setBase(result.data.payers);
                setMissing(result.data.missingDirectoryCount);
            } else setLoadError(true);
        } catch {
            if (current === loadSequence.current) setLoadError(true);
        } finally {
            if (current === loadSequence.current) setLoading(false);
        }
    }, [setBase]);

    // Always fetch fresh counts on mount / client-side navigation back to this page.
    useEffect(() => { void load(); }, [load]);

    // Re-sync when the tab becomes visible again or the page is restored from the back/forward cache.
    useEffect(() => {
        const onVisible = () => { if (document.visibilityState === "visible") void load(); };
        const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) void load(); };
        document.addEventListener("visibilitychange", onVisible);
        window.addEventListener("pageshow", onPageShow);
        return () => {
            document.removeEventListener("visibilitychange", onVisible);
            window.removeEventListener("pageshow", onPageShow);
        };
    }, [load]);

    const explain = (failure: Failure) =>
        (failure.code && t.codes[failure.code]) || (locale === "en" && failure.error) || t.failed;

    /** Optimistic toast now; swapped for an error (and optionally the form) on failure. */
    function commit(success: string, mutation: Omit<Mutation<PayerRow>, "onFail">, reopen?: (failure: Failure) => ModalState) {
        const toast = notify("success", success);
        mutate({
            ...mutation,
            onFail: (failure) => {
                dismiss(toast);
                notify("error", explain(failure));
                if (reopen) setModal((current) => current ?? reopen(failure));
            },
        });
    }

    function saveCompany(id: string | null, input: PayerFormInput) {
        const targetId = id ?? newId();
        const patch = {
            nameAr: input.nameAr || input.nameEn,
            nameEn: input.nameEn || input.nameAr,
            nphiesPayerId: input.nphiesPayerId,
            taxNumber: input.taxNumber || null,
        };
        const reopen = (failure: Failure): ModalState => ({ type: "company", id, draft: input, errors: failure.fieldErrors, nonce: nonce() });

        if (id) {
            commit(t.updated, {
                id,
                apply: (row) => row && { ...row, ...patch },
                run: async () => toOutcome(await updatePayerAction(id, input)),
            }, reopen);
            return;
        }

        const optimistic: PayerRow = {
            ...patch, id: targetId, isActive: false, providerCode: null, contractExpiryDate: null, autoSuspendOnExpiry: true,
            contractFileName: null, classCount: 0, activeClassCount: 0, patientCount: 0, isOfficial: false,
            createdAt: new Date().toISOString(),
        };
        setQuery("");
        setTab("ALL");
        setPage(1);
        commit(t.created, {
            id: targetId,
            isCreate: true,
            apply: () => optimistic,
            run: async () => toOutcome(await createPayerAction({ ...input, id: targetId })),
        }, reopen);
    }

    function saveContract(payer: PayerRow, draft: ContractDraft) {
        const id = payer.id;
        const wasOperational = isOperational(payer);
        const providerCode = draft.providerCode || null;
        const contractExpiryDate = draft.expiry || null;

        commit(wasOperational ? t.contractUpdated : t.contractSaved, {
            id,
            apply: (row) => row && {
                ...row, isActive: true, providerCode, contractExpiryDate,
                autoSuspendOnExpiry: draft.autoSuspend,
                classCount: row.classCount || STANDARD_CLASS_COUNT,
            },
            run: async () => toOutcome(await saveContractAction({
                payerId: id, providerCode, contractExpiryDate, autoSuspendOnExpiry: draft.autoSuspend,
            })),
        }, () => ({ type: "contract", id, draft, nonce: nonce() }));
    }

    /** One-click activate / deactivate. Never opens a modal. */
    function toggle(payer: PayerRow) {
        const next = !isOperational(payer);
        if (next && !payer.nphiesPayerId) return void notify("error", t.codes.NPHIES_REQUIRED!);
        if (next && isSuspended(payer)) return void notify("error", t.codes.CONTRACT_EXPIRED!);

        commit(next ? t.activated : t.deactivated, {
            id: payer.id,
            apply: (row) => row && (next
                ? { ...row, isActive: true, classCount: row.classCount || STANDARD_CLASS_COUNT }
                : { ...row, isActive: false, activeClassCount: 0 }),
            run: async () => toOutcome(await setPayerActiveStatusAction(payer.id, next)),
        });
    }

    function remove(payer: PayerRow) {
        if (payer.isOfficial) return void notify("error", t.codes.OFFICIAL_LOCKED!);
        if (payer.patientCount > 0) return void notify("error", t.codes.HAS_PATIENTS!);
        commit(t.deleted, {
            id: payer.id,
            apply: () => null,
            run: async () => {
                const result = await deletePayerAction(payer.id);
                return result.success || result.code === "RECORD_NOT_FOUND" ? { row: null } : { error: result.error, code: result.code };
            },
        });
    }

    async function importDirectory() {
        setImporting(true);
        try {
            const result = await importNphiesDirectoryAction();
            if (result.success && result.data) {
                notify("success", t.imported(result.data.imported));
                await load();
                setMissing(0);
                router.refresh();
            } else notify("error", explain(result));
        } catch {
            notify("error", t.failed);
        } finally {
            setImporting(false);
        }
    }

    const needle = useDeferredValue(query).trim().toLocaleLowerCase();
    const filtered = useMemo(
        () => payers.filter((p) => {
            const operational = isOperational(p);
            if (tab === "CONTRACTED" && !operational) return false;
            if (tab === "INACTIVE" && operational) return false;
            return !needle || `${p.nameEn} ${p.nameAr} ${p.nphiesPayerId ?? ""} ${p.providerCode ?? ""}`.toLocaleLowerCase().includes(latinDigits(needle));
        }),
        [payers, tab, needle],
    );
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const currentPage = Math.min(page, totalPages);
    const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
    const firstPage = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
    const pages = Array.from({ length: Math.min(5, totalPages) }, (_, i) => firstPage + i);
    const selected = modal?.id ? payers.find((p) => p.id === modal.id) ?? null : null;
    const PrevIcon = isRtl ? ChevronRight : ChevronLeft;
    const NextIcon = isRtl ? ChevronLeft : ChevronRight;

    return (
        <div dir={isRtl ? "rtl" : "ltr"} lang={locale} className="min-h-screen bg-slate-50 text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100">
            <div className="flex min-h-screen">
                <AdminSidebar locale={locale} activeHref="/admin/insurance/payers" open={sidebarOpen} onClose={() => setSidebarOpen(false)} />

                <main className="min-w-0 flex-1">
                    <AdminHeader locale={locale} onMenuOpen={() => setSidebarOpen(true)} />

                    <div className="mx-auto max-w-[1800px] space-y-6 p-4 sm:p-6 xl:p-8">
                        <header>
                            <p className="mb-2 text-sm text-slate-500">{t.root} / <span className="text-teal-600 dark:text-teal-400">{t.title}</span></p>
                            <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">{t.title}</h1>
                            <p className="mt-2 text-slate-600 dark:text-slate-400">{t.subtitle}</p>
                        </header>

                        <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
                            <label className="relative block w-full xl:max-w-sm">
                                <Search className="pointer-events-none absolute start-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
                                <input value={query} maxLength={120} aria-label={t.search} placeholder={t.search} onChange={(e) => { setQuery(e.target.value); setPage(1); }} className={`${inputClass} !h-11 ps-12`} />
                            </label>

                            <div role="tablist" className="inline-flex w-full gap-1 rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-slate-900 sm:w-auto">
                                {([["ALL", t.all], ["CONTRACTED", t.contracted], ["INACTIVE", t.inactive]] as const).map(([value, label]) => (
                                    <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => { setTab(value); setPage(1); }}
                                        className={`h-9 flex-1 rounded-lg px-4 text-sm font-semibold transition-colors duration-150 sm:flex-none ${tab === value ? "bg-teal-600 text-white" : "text-slate-500 hover:text-teal-500"}`}>
                                        {label}
                                    </button>
                                ))}
                            </div>

                            <div className="flex flex-wrap gap-3 xl:ms-auto">
                                {missing > 0 && !loading && (
                                    <button type="button" disabled={importing} onClick={() => void importDirectory()} className={outlineButton}>
                                        <Download className="h-4 w-4" />{importing ? t.importing : t.importDirectory(missing)}
                                    </button>
                                )}
                                <button type="button" disabled={loading} onClick={() => setModal({ type: "company", id: null, nonce: nonce() })} className={primaryButton}>
                                    <Plus className="h-4 w-4" />{t.add}
                                </button>
                            </div>
                        </div>

                        {loadError ? (
                            <div className="flex min-h-64 flex-col items-center justify-center gap-4">
                                <CircleAlert className="h-8 w-8 text-teal-500" />
                                <p className="text-sm">{t.loadFailed}</p>
                                <button type="button" onClick={() => { setLoading(true); void load(); }} className={primaryButton}>{t.retry}</button>
                            </div>
                        ) : (
                            <div aria-busy={loading} className="grid gap-5 md:grid-cols-2 2xl:grid-cols-4">
                                {loading
                                    ? Array.from({ length: 4 }, (_, i) => <div key={i} className="h-60 animate-pulse rounded-2xl bg-slate-200 dark:bg-slate-900" />)
                                    : visible.map((payer) => (
                                        <PayerCard key={payer.id} payer={payer} t={t} locale={locale} onToggle={() => toggle(payer)} onSettings={() => setModal({ type: "contract", id: payer.id, nonce: nonce() })} />
                                    ))}
                                {!loading && visible.length === 0 && <p className="col-span-full py-20 text-center text-sm text-slate-500">{t.empty}</p>}
                            </div>
                        )}

                        {!loading && !loadError && filtered.length > 0 && (
                            <div className="flex flex-col items-center justify-between gap-3 sm:flex-row">
                                <p className="text-sm text-slate-500">{t.showing((currentPage - 1) * PAGE_SIZE + 1, Math.min(currentPage * PAGE_SIZE, filtered.length), filtered.length)}</p>
                                <nav className="flex gap-2">
                                    <button type="button" aria-label={t.previous} disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} className={`${outlineButton} !h-10 w-10 !px-0`}><PrevIcon className="h-4 w-4" /></button>
                                    {pages.map((n) => (
                                        <button key={n} type="button" aria-current={n === currentPage ? "page" : undefined} onClick={() => setPage(n)} className={`${n === currentPage ? primaryButton : outlineButton} !h-10 w-10 !px-0`}>{n}</button>
                                    ))}
                                    <button type="button" aria-label={t.next} disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)} className={`${outlineButton} !h-10 w-10 !px-0`}><NextIcon className="h-4 w-4" /></button>
                                </nav>
                            </div>
                        )}
                    </div>
                </main>
            </div>

            {modal?.type === "contract" && selected && (
                <ContractModal key={modal.nonce} payer={selected} initial={modal.draft} t={t} isRtl={isRtl} locale={locale}
                    onClosed={() => setModal(null)}
                    onSubmit={(draft) => saveContract(selected, draft)}
                    onEdit={() => setModal({ type: "company", id: selected.id, nonce: nonce() })}
                    onDelete={() => setModal({ type: "delete", id: selected.id, nonce: nonce() })}
                />
            )}

            {modal?.type === "company" && (
                <CompanyModal key={modal.nonce} payer={selected} initial={modal.draft} serverErrors={modal.errors} existing={payers} t={t} isRtl={isRtl}
                    onClosed={() => setModal(null)} onSubmit={(input) => saveCompany(modal.id, input)} />
            )}

            {modal?.type === "delete" && selected && (
                <Modal key={modal.nonce} title={t.deleteTitle} isRtl={isRtl} closeLabel={t.close} onClosed={() => setModal(null)} width="max-w-md">
                    {(close) => (
                        <div className="px-6 pb-6 sm:px-8">
                            <p className="text-sm text-slate-600 dark:text-slate-300">{t.deleteBody(locale === "ar" ? selected.nameAr : selected.nameEn)}</p>
                            <div className="mt-6 flex justify-end gap-3">
                                <button type="button" onClick={close} className={outlineButton}>{t.cancel}</button>
                                <button type="button" onClick={() => { remove(selected); close(); }} className={`${primaryButton} !bg-rose-600 hover:!bg-rose-500`}><Trash2 className="h-4 w-4" />{t.delete}</button>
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