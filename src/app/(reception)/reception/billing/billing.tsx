"use client";

// ============================================================================
// app/(reception)/reception/billing/Billing.tsx
// Billing, Payments & ZATCA Invoices (Mjdital Reception Portal).
//
// Page entry (server component, e.g. page.tsx):  <Billing initialLocale={locale} />
//
// Reuses from the Front Desk (`../dashboard`): SelectBox (custom dropdown), the printable ZATCA
// Simplified Tax Invoice modal (clinic logo from `center-branding/<organizationId>`, Phase 2 QR,
// print styles), the Quick Appointment modal, shared class names, formatters and the bilingual
// strings of the settlement flow.
//
//  * Summary cards, filter tab counts and the table are derived from the rows returned by
//    getBillingSnapshotAction, so optimistic updates keep every number consistent.
//  * Collect & Issue    -> getBillingQuoteAction + collectAndIssueAction (ZATCA invoice, visit moves
//                          to the waiting room, automatic NPHIES claim for the insurer share).
//  * Direct invoice     -> createDirectInvoiceAction with a live VAT preview (the server recalculates).
//  * Retry Sync / claim -> retryZatcaSyncAction / retryClaimAction / syncBillingAction.
// ============================================================================

import {
    useCallback,
    useDeferredValue,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type FormEvent,
    type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
    Banknote,
    CalendarDays,
    Check,
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    CircleAlert,
    Copy,
    CreditCard,
    FileText,
    LoaderCircle,
    MoreHorizontal,
    Plus,
    QrCode,
    ReceiptText,
    RefreshCw,
    RotateCcw,
    Search,
    ShieldCheck,
    X,
} from "lucide-react";
import type { Locale } from "@/lib/i18n/types";
import ReceptionSidebar from "@/components/ReceptionSidebar/Sidebar";
import ReceptionHeader from "@/components/ReceptionHeader/Header";
import {
    collectAndIssueAction,
    createDirectInvoiceAction,
    getBillingQuoteAction,
    getBillingSnapshotAction,
    getDirectInvoiceOptionsAction,
    retryClaimAction,
    retryZatcaSyncAction,
    searchBillingPatientsAction,
    syncBillingAction,
    type BillingDisplayStatus,
    type BillingPatientRow,
    type BillingRow,
    type BillingSnapshot,
    type DirectDoctorOption,
    type DirectInvoiceOptions,
    type DirectServiceOption,
} from "./actions";
import type {
    CheckInQuote,
    ClaimStatusValue,
    PaymentMethod,
    SettlementReceipt,
} from "../dashboard/actions";
import {
    InvoiceReceiptModal,
    QuickAppointmentModal,
    SelectBox,
    type SelectOption,
} from "../dashboard/Modals";
import {
    actionErrorMessage,
    backdropMotion,
    baseInput,
    cardSurface,
    displayDoctor,
    fill,
    formatMoney,
    formatTime,
    messages,
    outlineButton,
    panelMotion,
    shortRef,
    tealButton,
    type Messages,
} from "../dashboard/FrontDeskShared";
import { extras } from "../dashboard/FrontDeskExtras";

const PAGE_SIZE = 8;
const BILLING_HREF = "/reception/billing";
const POLL_MS = 30_000;
const TOAST_MS = 6000;
const MAX_TOASTS = 3;

type StatusTab = "ALL" | "PENDING" | "PAID" | "ERROR";
type ModalName = "quick" | "direct" | null;

/* ------------------------------------------------------------------ */
/* Billing messages (EN / AR)                                         */
/* ------------------------------------------------------------------ */

const en = {
    pageTitle: "Billing, Payments & ZATCA Invoices",
    breadcrumbRoot: "Reception",
    breadcrumbPage: "Billing & Invoices",
    subtitle: "Collect patient payments, issue ZATCA invoices and track insurance claims",
    quickAppointment: "Quick Appointment",
    refresh: "Refresh",
    createDirect: "Create Direct Invoice",
    datePill: "Billing date",

    kpiRevenueToday: "Today's Collected Revenue",
    kpiRevenue: "Collected Revenue",
    kpiMadaCash: "Mada: {mada} SAR • Cash: {cash} SAR",
    kpiPending: "Pending Patient Payments",
    kpiUnpaidVisits: "{count} Unpaid Visits",
    kpiUnpaidVisit: "{count} Unpaid Visit",
    kpiNoUnpaid: "All visits settled",
    kpiClaims: "Insurance Claims Generated",
    kpiInsuredVisits: "{count} Insured Visits",
    kpiClaimsRetry: "{count} to retry",
    kpiEstimated: "Estimated patient share",

    zatcaTitle: "ZATCA Phase 2 Status",
    zatcaReported: "{count} Reported",
    zatcaFailed: "{count} Failed",
    zatcaSyncingChip: "{count} Syncing",
    zatcaSync: "Sync ZATCA & claims",
    zatcaReady: "Certificate ready",
    zatcaNotReady: "Certificate not ready",
    envSimulation: "Simulation",
    envProduction: "Production",

    invoicesTitle: "Invoices & Billing",
    tabAll: "All",
    tabPending: "Pending Payment",
    tabPaid: "Paid & Reported",
    tabError: "ZATCA Error",
    search: "Search Invoice #, Patient Name, or National ID…",
    resetFilters: "Reset filters",

    colInvoice: "Invoice # & Time",
    colPatient: "Patient & VAT Type",
    colService: "Service & Doctor",
    colBreakdown: "Billing Breakdown",
    colMethod: "Payment Method",
    colZatca: "ZATCA Status",
    colActions: "Actions",

    invoicePending: "Invoice on payment",
    patientNet: "Patient Net",
    gross: "Gross",
    ins: "Ins",
    vat: "VAT",
    sar: "SAR",
    saudi: "Saudi",
    resident: "Resident",
    vatLabel: "{who} {rate}% VAT",
    estimatedMark: "Estimated",

    methodMada: "Mada / POS",
    methodCash: "Cash",
    methodUnpaid: "Unpaid",
    methodNone: "—",

    badgeReported: "ZATCA Reported",
    badgeAwaiting: "Awaiting Payment",
    badgeFailed: "ZATCA Failed",
    badgeSyncing: "ZATCA Syncing",

    printReceipt: "Print QR Receipt",
    collectIssue: "Collect & Issue",
    retrySync: "Retry Sync",
    syncingNow: "Syncing…",
    retryUnavailable: "This invoice cannot be re-sent automatically. Create a new invoice for the visit.",
    rowActions: "More actions",
    menuReceipt: "View / print receipt",
    menuRetryZatca: "Retry ZATCA sync",
    menuRetryClaim: "Retry claim",
    menuCopy: "Copy invoice number",
    copied: "Invoice number copied.",

    showing: "Showing {from}–{to} of {total} invoices",
    showingNone: "No invoices to show",
    empty: "No invoices for this day yet.",
    emptyFiltered: "No invoices match your filters.",
    loadFailed: "Unable to load billing data.",
    truncated: "Only the first 500 rows are shown. Narrow the date or search.",

    toastSynced: "ZATCA sync finished: {reported} reported, {failed} still failing.",
    toastSyncedClaims: " Claims re-sent: {sent}/{attempted}.",
    toastSyncedUnavailable: " {count} invoice(s) cannot be re-sent automatically.",
    toastSyncNothing: "Everything is already in sync.",
    toastZatcaRetried: "Invoice {number} reported to ZATCA.",
    toastDirectIssued: "Invoice {number} issued and reported to ZATCA.",
    toastBooked: "Appointment booked.",

    collectTitle: "Collect & Issue Payment",
    collectHint:
        "The patient's share is collected, the ZATCA invoice is issued and, for insured visits, the insurance claim is sent to NPHIES automatically.",
    cPatient: "Patient",
    cVisit: "Visit",
    cConfirmed: "Payment collected",

    directTitle: "Create Direct Invoice",
    directHint:
        "Issue a cash-basis ZATCA Simplified Tax Invoice for a registered patient without a booked visit.",
    dService: "Service",
    dChooseService: "Select service",
    dDoctor: "Doctor",
    dChooseDoctor: "Select doctor",
    dPickServiceFirst: "Select a service first",
    dNoServices: "No active services are configured.",
    dPrice: "Service price (before VAT)",
    dVatRow: "VAT ({rate}%)",
    dVatExempt: "Saudi citizen on an exempt medical service — 0% VAT",
    dVatStandard: "VAT applied at the configured rate",
    dTotal: "Total due",
    dCashOnly: "Direct invoices are cash-basis: no insurance claim is created.",
    dSubmit: "Issue Invoice & Report to ZATCA",
    dSubmitting: "Issuing invoice…",
    dErrService: "Select a service.",
    dZatcaNotReady: "ZATCA certificate is not ready. Complete the ZATCA integration in Admin settings first.",

    codes: {
        ZATCA_RETRY_UNAVAILABLE:
            "This invoice cannot be re-sent automatically. Create a new invoice for the visit.",
        ZATCA_ENV_MISMATCH: "This invoice was issued for a different ZATCA environment.",
        RETRY_IN_PROGRESS: "This invoice is already being sent. Wait a moment.",
        INVALID_SERVICE: "Select a service.",
        SERVICE_NOT_AVAILABLE: "The selected service is not available.",
        DOCTOR_NOT_AVAILABLE: "The selected doctor is not available.",
        PATIENT_NOT_FOUND: "The selected patient was not found.",
        INVALID_PATIENT: "Select a patient.",
        INVALID_DOCTOR: "Select a doctor.",
        INVALID_INVOICE: "The selected invoice is invalid.",
        INVALID_DATE: "Select a valid date.",
        CLAIM_ALREADY_SUBMITTED: "A claim was already submitted for this invoice.",
        NO_CLAIM_REQUIRED: "This invoice has no insurance claim to submit.",
        CLAIM_IN_PROGRESS: "This claim is already being sent. Wait a moment.",
        UNAUTHORIZED: "Your session has expired. Sign in and try again.",
    } as Record<string, string>,
};

const ar: typeof en = {
    pageTitle: "الفوترة والمدفوعات وفواتير زاتكا",
    breadcrumbRoot: "الاستقبال",
    breadcrumbPage: "الفوترة والفواتير",
    subtitle: "تحصيل مدفوعات المرضى وإصدار فواتير زاتكا ومتابعة مطالبات التأمين",
    quickAppointment: "حجز موعد سريع",
    refresh: "تحديث",
    createDirect: "إنشاء فاتورة مباشرة",
    datePill: "تاريخ الفوترة",

    kpiRevenueToday: "إيرادات اليوم المحصّلة",
    kpiRevenue: "الإيرادات المحصّلة",
    kpiMadaCash: "مدى: {mada} ر.س • نقداً: {cash} ر.س",
    kpiPending: "مدفوعات المرضى المعلّقة",
    kpiUnpaidVisits: "{count} زيارات غير مدفوعة",
    kpiUnpaidVisit: "{count} زيارة غير مدفوعة",
    kpiNoUnpaid: "جميع الزيارات مسدّدة",
    kpiClaims: "مطالبات التأمين المُنشأة",
    kpiInsuredVisits: "{count} زيارات مؤمّنة",
    kpiClaimsRetry: "{count} بحاجة لإعادة الإرسال",
    kpiEstimated: "حصة المريض التقديرية",

    zatcaTitle: "حالة زاتكا — المرحلة الثانية",
    zatcaReported: "{count} تم الإبلاغ",
    zatcaFailed: "{count} فشل",
    zatcaSyncingChip: "{count} قيد المزامنة",
    zatcaSync: "مزامنة زاتكا والمطالبات",
    zatcaReady: "الشهادة جاهزة",
    zatcaNotReady: "الشهادة غير جاهزة",
    envSimulation: "محاكاة",
    envProduction: "إنتاج",

    invoicesTitle: "الفواتير والفوترة",
    tabAll: "الكل",
    tabPending: "بانتظار الدفع",
    tabPaid: "مدفوعة ومُبلَّغ عنها",
    tabError: "أخطاء زاتكا",
    search: "ابحث برقم الفاتورة أو اسم المريض أو رقم الهوية…",
    resetFilters: "إعادة ضبط التصفية",

    colInvoice: "رقم الفاتورة والوقت",
    colPatient: "المريض ونوع الضريبة",
    colService: "الخدمة والطبيب",
    colBreakdown: "تفاصيل الفوترة",
    colMethod: "طريقة الدفع",
    colZatca: "حالة زاتكا",
    colActions: "الإجراءات",

    invoicePending: "تصدر عند الدفع",
    patientNet: "صافي المريض",
    gross: "الإجمالي",
    ins: "التأمين",
    vat: "الضريبة",
    sar: "ر.س",
    saudi: "سعودي",
    resident: "مقيم",
    vatLabel: "{who} ضريبة {rate}%",
    estimatedMark: "تقديري",

    methodMada: "مدى / نقطة بيع",
    methodCash: "نقداً",
    methodUnpaid: "غير مدفوعة",
    methodNone: "—",

    badgeReported: "تم الإبلاغ لزاتكا",
    badgeAwaiting: "بانتظار الدفع",
    badgeFailed: "فشل زاتكا",
    badgeSyncing: "زاتكا قيد المزامنة",

    printReceipt: "طباعة إيصال QR",
    collectIssue: "تحصيل وإصدار",
    retrySync: "إعادة المزامنة",
    syncingNow: "جارٍ المزامنة…",
    retryUnavailable: "تعذّر إعادة إرسال هذه الفاتورة تلقائياً. أنشئ فاتورة جديدة للزيارة.",
    rowActions: "إجراءات إضافية",
    menuReceipt: "عرض / طباعة الإيصال",
    menuRetryZatca: "إعادة مزامنة زاتكا",
    menuRetryClaim: "إعادة إرسال المطالبة",
    menuCopy: "نسخ رقم الفاتورة",
    copied: "تم نسخ رقم الفاتورة.",

    showing: "عرض {from}–{to} من {total} فاتورة",
    showingNone: "لا توجد فواتير للعرض",
    empty: "لا توجد فواتير لهذا اليوم بعد.",
    emptyFiltered: "لا توجد فواتير تطابق التصفية.",
    loadFailed: "تعذّر تحميل بيانات الفوترة.",
    truncated: "تُعرض أول 500 سجل فقط. قلّص التاريخ أو استخدم البحث.",

    toastSynced: "اكتملت مزامنة زاتكا: {reported} تم الإبلاغ، {failed} ما زالت تفشل.",
    toastSyncedClaims: " المطالبات المُعاد إرسالها: {sent}/{attempted}.",
    toastSyncedUnavailable: " {count} فاتورة لا يمكن إعادة إرسالها تلقائياً.",
    toastSyncNothing: "كل شيء متزامن بالفعل.",
    toastZatcaRetried: "تم الإبلاغ عن الفاتورة {number} لزاتكا.",
    toastDirectIssued: "تم إصدار الفاتورة {number} والإبلاغ عنها لزاتكا.",
    toastBooked: "تم حجز الموعد.",

    collectTitle: "تحصيل الدفعة وإصدار الفاتورة",
    collectHint:
        "تُحصَّل حصة المريض وتصدر فاتورة زاتكا، وللزيارات المؤمّنة تُرسل مطالبة التأمين إلى نفيس تلقائياً.",
    cPatient: "المريض",
    cVisit: "الزيارة",
    cConfirmed: "تم تحصيل الدفعة",

    directTitle: "إنشاء فاتورة مباشرة",
    directHint: "أصدر فاتورة ضريبية مبسّطة نقدية لمريض مسجّل بدون زيارة محجوزة.",
    dService: "الخدمة",
    dChooseService: "اختر الخدمة",
    dDoctor: "الطبيب",
    dChooseDoctor: "اختر الطبيب",
    dPickServiceFirst: "اختر الخدمة أولاً",
    dNoServices: "لا توجد خدمات نشطة معرّفة.",
    dPrice: "سعر الخدمة (قبل الضريبة)",
    dVatRow: "الضريبة ({rate}%)",
    dVatExempt: "مواطن سعودي على خدمة طبية معفاة — ضريبة 0%",
    dVatStandard: "تُطبّق الضريبة بالنسبة المعرّفة",
    dTotal: "الإجمالي المستحق",
    dCashOnly: "الفواتير المباشرة نقدية: لا تُنشأ مطالبة تأمين.",
    dSubmit: "إصدار الفاتورة والإبلاغ لزاتكا",
    dSubmitting: "جارٍ إصدار الفاتورة…",
    dErrService: "اختر الخدمة.",
    dZatcaNotReady: "شهادة زاتكا غير جاهزة. أكمل ربط زاتكا من إعدادات الإدارة أولاً.",

    codes: {
        ZATCA_RETRY_UNAVAILABLE:
            "تعذّر إعادة إرسال هذه الفاتورة تلقائياً. أنشئ فاتورة جديدة للزيارة.",
        ZATCA_ENV_MISMATCH: "صدرت هذه الفاتورة لبيئة زاتكا مختلفة.",
        RETRY_IN_PROGRESS: "هذه الفاتورة قيد الإرسال حالياً. انتظر قليلاً.",
        INVALID_SERVICE: "اختر الخدمة.",
        SERVICE_NOT_AVAILABLE: "الخدمة المحددة غير متاحة.",
        DOCTOR_NOT_AVAILABLE: "الطبيب المحدد غير متاح.",
        PATIENT_NOT_FOUND: "لم يتم العثور على المريض المحدد.",
        INVALID_PATIENT: "اختر المريض.",
        INVALID_DOCTOR: "اختر الطبيب.",
        INVALID_INVOICE: "الفاتورة المحددة غير صالحة.",
        INVALID_DATE: "اختر تاريخاً صحيحاً.",
        CLAIM_ALREADY_SUBMITTED: "تم إرسال مطالبة لهذه الفاتورة بالفعل.",
        NO_CLAIM_REQUIRED: "لا توجد مطالبة تأمين لهذه الفاتورة.",
        CLAIM_IN_PROGRESS: "هذه المطالبة قيد الإرسال حالياً. انتظر قليلاً.",
        UNAUTHORIZED: "انتهت جلستك. سجّل الدخول وحاول مرة أخرى.",
    } as Record<string, string>,
};

const billingMessages = { en, ar } as const;
type BillingMessages = typeof en;

function errorMessage(
    t: Messages,
    bt: BillingMessages,
    code: string | undefined,
    fallback: string | undefined,
): string {
    if (code !== undefined && Object.prototype.hasOwnProperty.call(bt.codes, code)) {
        return bt.codes[code] ?? t.failed;
    }

    return actionErrorMessage(t, code, fallback);
}

/* ------------------------------------------------------------------ */
/* Pure helpers                                                       */
/* ------------------------------------------------------------------ */

interface Summary {
    revenue: number;
    mada: number;
    cash: number;
    pendingCount: number;
    pendingTotal: number;
    claimsTotal: number;
    insuredVisits: number;
    claimsToRetry: number;
    reported: number;
    failed: number;
    syncing: number;
}

function round2(value: number): number {
    return Math.round(value * 100) / 100;
}

function summarize(rows: BillingRow[]): Summary {
    const s: Summary = {
        revenue: 0,
        mada: 0,
        cash: 0,
        pendingCount: 0,
        pendingTotal: 0,
        claimsTotal: 0,
        insuredVisits: 0,
        claimsToRetry: 0,
        reported: 0,
        failed: 0,
        syncing: 0,
    };

    for (const row of rows) {
        switch (row.displayStatus) {
            case "PAID_REPORTED":
                s.reported++;
                s.revenue += row.patientNet;

                if (row.paymentMethod === "MADA") s.mada += row.patientNet;
                else if (row.paymentMethod === "CASH") s.cash += row.patientNet;

                if (row.insuranceShare > 0) {
                    s.insuredVisits++;

                    if (row.claimStatus === "FAILED") s.claimsToRetry++;
                    else if (row.claimStatus !== null) s.claimsTotal += row.insuranceShare;
                }

                break;
            case "PENDING_PAYMENT":
                s.pendingCount++;
                s.pendingTotal += row.patientNet;
                break;
            case "ZATCA_ERROR":
                s.failed++;
                break;
            case "ZATCA_SYNCING":
                s.syncing++;
                break;
        }
    }

    s.revenue = round2(s.revenue);
    s.mada = round2(s.mada);
    s.cash = round2(s.cash);
    s.pendingTotal = round2(s.pendingTotal);
    s.claimsTotal = round2(s.claimsTotal);

    return s;
}

function matchesTab(row: BillingRow, tab: StatusTab): boolean {
    switch (tab) {
        case "ALL":
            return true;
        case "PENDING":
            return row.displayStatus === "PENDING_PAYMENT";
        case "PAID":
            return row.displayStatus === "PAID_REPORTED";
        case "ERROR":
            return row.displayStatus === "ZATCA_ERROR";
    }
}
function dayOf(iso: string, timeZone: string): string {
    try {
        // en-CA formats as YYYY-MM-DD.
        return new Intl.DateTimeFormat("en-CA", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        }).format(new Date(iso));
    } catch {
        return iso.slice(0, 10);
    }
}

/** True when the loaded window contains `day` (a null day means "whatever is loaded"). */
function coversDay(snapshot: BillingSnapshot | null, day: string | null): boolean {
    if (!snapshot) return false;
    if (day === null) return true;

    return day >= snapshot.rangeFrom && day <= snapshot.rangeTo;
}

/** A paid row built from a receipt, used for optimistic updates after a payment / direct invoice. */
function paidRowFromReceipt(receipt: SettlementReceipt, timezone: string): BillingRow {
    const claimStatus: ClaimStatusValue | null = receipt.claim?.status ?? null;

    return {
        rowKey: `invoice:${receipt.invoiceId}`,
        kind: "INVOICE",
        invoiceId: receipt.invoiceId,
        invoiceNumber: receipt.invoiceNumber,
        appointmentId: receipt.appointmentId === "" ? null : receipt.appointmentId,
        at: receipt.issuedAt,
        day: dayOf(receipt.issuedAt, timezone),
        patientNameEn: receipt.patientNameEn,
        patientNameAr: receipt.patientNameAr,
        nationalIdMasked: receipt.nationalIdMasked,
        fileNumber: receipt.fileNumber,
        isSaudi: receipt.isSaudi,
        serviceNameEn: receipt.itemNameEn,
        serviceNameAr: receipt.itemNameAr,
        doctorNameEn: receipt.doctorNameEn,
        doctorNameAr: receipt.doctorNameAr,
        gross: receipt.consultationFee,
        insuranceShare: receipt.insuranceShare,
        patientShare: receipt.patientShare,
        vatRate: receipt.vatExempt ? 0 : receipt.vatRate,
        vatAmount: receipt.vatAmount,
        patientNet: receipt.totalPaid,
        estimated: false,
        billingMode: receipt.billingMode,
        paymentMethod: receipt.paymentMethod,
        zatcaStatus: receipt.zatcaStatus,
        zatcaMessage: null,
        displayStatus: "PAID_REPORTED",
        canRetryZatca: false,
        claimStatus,
        claimReference: receipt.claim?.reference ?? receipt.claimReference ?? null,
        searchText: [
            receipt.invoiceNumber,
            receipt.patientNameEn,
            receipt.patientNameAr,
            receipt.fileNumber,
            receipt.itemNameEn,
            receipt.doctorNameEn,
            receipt.doctorNameAr,
        ]
            .join(" ")
            .toLowerCase(),
    };
}

function pageList(current: number, total: number): Array<number | "…"> {
    if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);

    const keep = new Set<number>([1, total, current - 1, current, current + 1]);

    if (current <= 3) {
        keep.add(2);
        keep.add(3);
        keep.add(4);
    }

    if (current >= total - 2) {
        keep.add(total - 1);
        keep.add(total - 2);
        keep.add(total - 3);
    }

    const sorted = [...keep].filter((page) => page >= 1 && page <= total).sort((a, b) => a - b);
    const result: Array<number | "…"> = [];

    sorted.forEach((page, index) => {
        const previous = sorted[index - 1];

        if (previous !== undefined && page - previous > 1) result.push("…");

        result.push(page);
    });

    return result;
}

const AVATAR_TONES = [
    "bg-violet-500",
    "bg-sky-500",
    "bg-teal-600",
    "bg-indigo-500",
    "bg-fuchsia-500",
    "bg-emerald-600",
] as const;

function avatarTone(seed: string): string {
    let hash = 0;

    for (let index = 0; index < seed.length; index++) {
        hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
    }

    return AVATAR_TONES[hash % AVATAR_TONES.length] ?? AVATAR_TONES[0];
}

function initialsOf(name: string): string {
    const words = name.trim().split(/\s+/).filter(Boolean);

    if (words.length === 0) return "?";

    const first = Array.from(words[0] ?? "")[0] ?? "";
    const second = words.length > 1 ? (Array.from(words[words.length - 1] ?? "")[0] ?? "") : "";

    return `${first}${second}`.toUpperCase();
}

/* ------------------------------------------------------------------ */
/* Small UI building blocks                                           */
/* ------------------------------------------------------------------ */

type ToastKind = "success" | "error" | "info";

interface ToastItem {
    id: number;
    kind: ToastKind;
    message: string;
}

function ToastStack({
    toasts,
    onDismiss,
    closeLabel,
}: {
    toasts: ToastItem[];
    onDismiss: (id: number) => void;
    closeLabel: string;
}) {
    if (toasts.length === 0) return null;

    return (
        <div
            className="pointer-events-none fixed bottom-4 end-4 z-[200] flex w-[min(92vw,26rem)] flex-col gap-2"
            aria-live="polite"
        >
            {toasts.map((toast) => {
                const tone =
                    toast.kind === "success"
                        ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                        : toast.kind === "error"
                            ? "border-rose-500/40 text-rose-600 dark:text-rose-300"
                            : "border-teal-500/40 text-teal-700 dark:text-teal-300";
                const Icon = toast.kind === "error" ? CircleAlert : CheckCircle2;

                return (
                    <div
                        key={toast.id}
                        role={toast.kind === "error" ? "alert" : "status"}
                        className={`pointer-events-auto flex items-start gap-3 rounded-xl border bg-white p-3.5 text-sm shadow-xl shadow-black/20 dark:bg-slate-900 ${tone}`}
                    >
                        <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                        <p className="min-w-0 flex-1 font-medium">{toast.message}</p>
                        <button
                            type="button"
                            aria-label={closeLabel}
                            onClick={() => onDismiss(toast.id)}
                            className="rounded p-0.5 opacity-70 transition hover:opacity-100"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                );
            })}
        </div>
    );
}

function Skeleton({ className = "" }: { className?: string }) {
    return <div className={`animate-pulse rounded-md bg-slate-200 dark:bg-slate-800 ${className}`} />;
}

function KpiCard({
    icon,
    title,
    value,
    sub,
    tone,
}: {
    icon: ReactNode;
    title: string;
    value: ReactNode;
    sub: ReactNode;
    tone: "teal" | "amber" | "emerald";
}) {
    const toneClass =
        tone === "amber"
            ? "text-amber-500 bg-amber-500/10"
            : tone === "emerald"
                ? "text-emerald-500 bg-emerald-500/10"
                : "text-teal-500 bg-teal-500/10";

    return (
        <div className={`${cardSurface} flex flex-col justify-between gap-3 p-5`}>
            <div className="flex items-center gap-2.5 text-sm font-medium text-slate-600 dark:text-slate-300">
                <span className={`grid h-8 w-8 place-items-center rounded-lg ${toneClass}`}>{icon}</span>
                {title}
            </div>
            <div className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
                {value}
            </div>
            <div className="text-sm text-slate-500 dark:text-slate-400">{sub}</div>
        </div>
    );
}

function KpiSkeleton() {
    return (
        <div className={`${cardSurface} space-y-4 p-5`}>
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-9 w-44" />
            <Skeleton className="h-4 w-52" />
        </div>
    );
}

function TableSkeleton() {
    return (
        <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {Array.from({ length: PAGE_SIZE }, (_, index) => (
                <div key={index} className="grid grid-cols-[1.1fr_1.5fr_1.4fr_1.3fr_1fr_1.1fr_1.3fr] items-center gap-4 px-5 py-4">
                    <div className="space-y-2">
                        <Skeleton className="h-4 w-28" />
                        <Skeleton className="h-3 w-16" />
                    </div>
                    <div className="flex items-center gap-3">
                        <Skeleton className="h-9 w-9 rounded-full" />
                        <div className="space-y-2">
                            <Skeleton className="h-4 w-28" />
                            <Skeleton className="h-3 w-32" />
                        </div>
                    </div>
                    <div className="space-y-2">
                        <Skeleton className="h-4 w-36" />
                        <Skeleton className="h-3 w-28" />
                    </div>
                    <div className="space-y-2">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-3 w-24" />
                    </div>
                    <Skeleton className="h-6 w-20 rounded-full" />
                    <Skeleton className="h-6 w-28 rounded-full" />
                    <Skeleton className="h-10 w-32 rounded-lg" />
                </div>
            ))}
        </div>
    );
}

function ZatcaBadge({ status, bt }: { status: BillingDisplayStatus; bt: BillingMessages }) {
    switch (status) {
        case "PAID_REPORTED":
            return (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                    <Check className="h-3.5 w-3.5" />
                    {bt.badgeReported}
                </span>
            );
        case "PENDING_PAYMENT":
            return (
                <span className="inline-flex items-center whitespace-nowrap rounded-full bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-700 dark:text-amber-400">
                    {bt.badgeAwaiting}
                </span>
            );
        case "ZATCA_ERROR":
            return (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-600 dark:text-rose-400">
                    <CircleAlert className="h-3.5 w-3.5" />
                    {bt.badgeFailed}
                </span>
            );
        case "ZATCA_SYNCING":
            return (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-sky-500/15 px-2.5 py-1 text-xs font-semibold text-sky-700 dark:text-sky-400">
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                    {bt.badgeSyncing}
                </span>
            );
    }
}

function claimChipTone(status: ClaimStatusValue): string {
    switch (status) {
        case "APPROVED":
            return "text-emerald-700 dark:text-emerald-400";
        case "PARTIALLY_APPROVED":
            return "text-amber-700 dark:text-amber-400";
        case "UNDER_REVIEW":
            return "text-sky-700 dark:text-sky-400";
        case "REJECTED":
        case "FAILED":
            return "text-rose-600 dark:text-rose-400";
    }
}

/* ------------------------------------------------------------------ */
/* Row menu (portalled dropdown)                                      */
/* ------------------------------------------------------------------ */

interface MenuItem {
    key: string;
    label: string;
    icon: ReactNode;
    onSelect: () => void;
}

function RowMenu({
    items,
    label,
    isRtl,
}: {
    items: MenuItem[];
    label: string;
    isRtl: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [active, setActive] = useState(0);

    const close = useCallback(() => setOpen(false), []);

    useLayoutEffect(() => {
        if (!open || !buttonRef.current) return;

        const rect = buttonRef.current.getBoundingClientRect();
        const width = 232;
        const height = items.length * 44 + 16;
        const below = window.innerHeight - rect.bottom;
        const top = below >= height + 12 ? rect.bottom + 6 : Math.max(8, rect.top - height - 6);
        const rawLeft = isRtl ? rect.left : rect.right - width;
        const left = Math.min(Math.max(8, rawLeft), window.innerWidth - width - 8);

        setPlace({ top, left });
    }, [open, items.length, isRtl]);

    useEffect(() => {
        if (!open) return;

        const onDown = (event: MouseEvent) => {
            const target = event.target as Node;

            if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;

            close();
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                close();
                buttonRef.current?.focus();
            } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((current) => (current + 1) % items.length);
            } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((current) => (current - 1 + items.length) % items.length);
            } else if (event.key === "Enter") {
                const item = items[active];

                if (item) {
                    event.preventDefault();
                    close();
                    item.onSelect();
                }
            }
        };

        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        window.addEventListener("resize", close);
        window.addEventListener("scroll", close, true);

        return () => {
            document.removeEventListener("mousedown", onDown);
            document.removeEventListener("keydown", onKey);
            window.removeEventListener("resize", close);
            window.removeEventListener("scroll", close, true);
        };
    }, [open, items, active, close]);

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                aria-label={label}
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={items.length === 0}
                onClick={() => {
                    setActive(0);
                    setOpen((current) => !current);
                }}
                className={`grid h-9 w-9 place-items-center rounded-lg border border-transparent text-slate-500 transition hover:border-teal-500/60 hover:text-teal-500 focus:outline-none focus-visible:border-teal-500 focus-visible:ring-2 focus-visible:ring-teal-500/20 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-400 ${open ? "!border-teal-500 text-teal-500" : ""}`}
            >
                <MoreHorizontal className="h-5 w-5" />
            </button>

            {open &&
                place &&
                createPortal(
                    <div
                        ref={panelRef}
                        role="menu"
                        dir={isRtl ? "rtl" : "ltr"}
                        style={{ position: "fixed", top: place.top, left: place.left, width: 232 }}
                        className="z-[160] overflow-y-auto rounded-xl border border-teal-500 bg-white p-1.5 text-sm shadow-2xl shadow-black/40 dark:bg-slate-950"
                    >
                        {items.map((item, index) => (
                            <button
                                key={item.key}
                                type="button"
                                role="menuitem"
                                onMouseEnter={() => setActive(index)}
                                onClick={() => {
                                    close();
                                    item.onSelect();
                                }}
                                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-start text-slate-800 transition-colors duration-150 dark:text-slate-200 ${index === active ? "bg-teal-500/10" : ""}`}
                            >
                                <span className="text-teal-600 dark:text-teal-400">{item.icon}</span>
                                {item.label}
                            </button>
                        ))}
                    </div>,
                    document.body,
                )}
        </>
    );
}

/* ------------------------------------------------------------------ */
/* Modal shell                                                        */
/* ------------------------------------------------------------------ */

function ModalShell({
    title,
    titleId,
    onClose,
    closeLabel,
    children,
    footer,
    maxWidth = "max-w-xl",
    busy = false,
}: {
    title: string;
    titleId: string;
    onClose: () => void;
    closeLabel: string;
    children: ReactNode;
    footer: ReactNode;
    maxWidth?: string;
    busy?: boolean;
}) {
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !busy) onClose();
        };

        document.addEventListener("keydown", onKeyDown);

        return () => document.removeEventListener("keydown", onKeyDown);
    }, [onClose, busy]);

    return (
        <motion.div
            {...backdropMotion}
            className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-slate-900/40 p-3 dark:bg-slate-950/80 sm:p-6"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget && !busy) onClose();
            }}
        >
            <motion.section
                {...panelMotion}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                className={`my-auto w-full ${maxWidth} overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-black/60 dark:border-slate-700 dark:bg-slate-900`}
            >
                <div className="flex items-center justify-between gap-4 px-5 pb-3 pt-5 sm:px-7 sm:pt-6">
                    <h2 id={titleId} className="text-xl font-extrabold text-slate-900 dark:text-white">
                        {title}
                    </h2>
                    <button
                        type="button"
                        aria-label={closeLabel}
                        disabled={busy}
                        onClick={onClose}
                        className="rounded-lg p-2 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                    >
                        <X className="h-6 w-6" />
                    </button>
                </div>

                <div className="max-h-[calc(100dvh-220px)] space-y-5 overflow-y-auto px-5 pb-5 sm:px-7">
                    {children}
                </div>

                <footer className="flex flex-col-reverse gap-3 border-t border-slate-200/80 px-5 py-4 dark:border-slate-700/70 sm:flex-row sm:justify-end sm:px-7">
                    {footer}
                </footer>
            </motion.section>
        </motion.div>
    );
}

function FieldLabel({ htmlFor, children }: { htmlFor?: string; children: ReactNode }) {
    return (
        <label
            htmlFor={htmlFor}
            className="mb-2 block text-sm font-semibold text-slate-900 dark:text-slate-100"
        >
            {children}
        </label>
    );
}

function ErrorNote({ message }: { message: string }) {
    if (!message) return null;

    return (
        <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/5 p-3 text-sm text-rose-500"
        >
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{message}</p>
        </div>
    );
}

function AmountRow({
    label,
    value,
    strong = false,
    muted = false,
}: {
    label: string;
    value: string;
    strong?: boolean;
    muted?: boolean;
}) {
    return (
        <div
            className={`flex items-center justify-between gap-4 py-2 text-sm ${strong ? "text-base font-extrabold text-slate-900 dark:text-white" : muted ? "text-slate-500 dark:text-slate-400" : "text-slate-700 dark:text-slate-200"}`}
        >
            <span>{label}</span>
            <span dir="ltr" className="font-semibold tabular-nums">
                {value}
            </span>
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* Collect & Issue modal                                              */
/* ------------------------------------------------------------------ */

function CollectModal({
    locale,
    t,
    bt,
    appointmentId,
    onClose,
    onSettled,
}: {
    locale: Locale;
    t: Messages;
    bt: BillingMessages;
    appointmentId: string;
    onClose: () => void;
    onSettled: (receipt: SettlementReceipt) => void;
}) {
    const isRtl = locale === "ar";
    const [quote, setQuote] = useState<CheckInQuote | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const [method, setMethod] = useState<PaymentMethod>("MADA");
    const [submitting, setSubmitting] = useState(false);
    const [formError, setFormError] = useState("");
    const submittingRef = useRef(false);

    const loadQuote = useCallback(async () => {
        setLoading(true);
        setLoadError("");

        try {
            const result = await getBillingQuoteAction(appointmentId);

            if (result.success && result.data) {
                setQuote(result.data);
            } else {
                setQuote(null);
                setLoadError(errorMessage(t, bt, result.code, result.error));
            }
        } catch {
            setQuote(null);
            setLoadError(t.failed);
        } finally {
            setLoading(false);
        }
    }, [appointmentId, t, bt]);

    useEffect(() => {
        void loadQuote();
        // The quote is loaded once per opened visit.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [appointmentId]);

    const methodOptions: SelectOption[] = [
        { value: "MADA", label: t.ckMada },
        { value: "CASH", label: t.ckCash },
    ];

    const money = (value: number): string => `${formatMoney(value, locale)} ${bt.sar}`;
    const blocked = quote === null || quote.alreadyInvoiced || !quote.zatcaReady;

    const submit = async () => {
        if (!quote || submittingRef.current || blocked) return;

        submittingRef.current = true;
        setSubmitting(true);
        setFormError("");

        try {
            const result = await collectAndIssueAction({
                appointmentId,
                paymentMethod: method,
                expectedTotalDue: quote.totalDue,
            });

            if (result.success && result.data) {
                onSettled(result.data);

                return;
            }

            setFormError(errorMessage(t, bt, result.code, result.error));

            if (result.code === "PRICE_CHANGED") void loadQuote();
        } catch {
            setFormError(t.failed);
        } finally {
            submittingRef.current = false;
            setSubmitting(false);
        }
    };

    return (
        <ModalShell
            title={bt.collectTitle}
            titleId="collect-title"
            onClose={onClose}
            closeLabel={t.close}
            busy={submitting}
            footer={
                <>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={submitting}
                        className={`${outlineButton} h-11`}
                    >
                        {t.cancel}
                    </button>
                    <button
                        type="button"
                        onClick={() => void submit()}
                        disabled={blocked || submitting}
                        className={`${tealButton} h-11`}
                    >
                        {submitting ? (
                            <>
                                <LoaderCircle className="h-4 w-4 animate-spin" />
                                {t.ckConfirming}
                            </>
                        ) : (
                            t.ckConfirm
                        )}
                    </button>
                </>
            }
        >
            <p className="text-sm text-slate-600 dark:text-slate-300">{bt.collectHint}</p>

            {loading && (
                <div className="flex items-center gap-3 rounded-xl border border-slate-200 p-5 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
                    <LoaderCircle className="h-5 w-5 animate-spin text-teal-500" />
                    {t.ckLoading}
                </div>
            )}

            {!loading && loadError && (
                <div className="space-y-3">
                    <ErrorNote message={loadError} />
                    <button type="button" onClick={() => void loadQuote()} className={`${outlineButton} h-10`}>
                        <RotateCcw className="h-4 w-4" />
                        {t.retry}
                    </button>
                </div>
            )}

            {!loading && quote && (
                <>
                    <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                                    {bt.cPatient}
                                </p>
                                <p className="text-base font-bold text-slate-900 dark:text-white">
                                    {isRtl ? quote.patientNameAr : quote.patientNameEn}
                                </p>
                                <p dir="ltr" className="text-sm text-slate-500 dark:text-slate-400">
                                    {quote.nationalIdMasked} · {quote.fileNumber}
                                </p>
                            </div>
                            <span className="rounded-full bg-teal-500/10 px-2.5 py-1 text-xs font-semibold text-teal-700 dark:text-teal-300">
                                {quote.isSaudi ? t.ckIdNational : t.ckIdIqama}
                            </span>
                        </div>
                        <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
                            {displayDoctor(isRtl ? quote.doctorNameAr : quote.doctorNameEn, locale)} ·{" "}
                            {isRtl ? quote.clinicNameAr : quote.clinicNameEn}
                        </p>
                    </div>

                    {quote.insuranceConverted && (
                        <div
                            role="status"
                            className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300"
                        >
                            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                            <div>
                                <p className="font-semibold">{t.ckConverted}</p>
                                {(isRtl ? quote.conversionMessageAr : quote.conversionMessageEn) && (
                                    <p className="mt-1 opacity-90">
                                        {isRtl ? quote.conversionMessageAr : quote.conversionMessageEn}
                                    </p>
                                )}
                            </div>
                        </div>
                    )}

                    {quote.billingMode === "INSURED" && (
                        <p className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-400">
                            <ShieldCheck className="h-4 w-4" />
                            {t.ckInsuredEligible}
                            {(isRtl ? quote.payerNameAr : quote.payerNameEn) &&
                                ` · ${isRtl ? quote.payerNameAr : quote.payerNameEn}`}
                        </p>
                    )}

                    {quote.billingMode === "CASH" && !quote.insuranceConverted && (
                        <p className="text-sm text-slate-600 dark:text-slate-300">{t.ckCashPatient}</p>
                    )}

                    <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 px-4 dark:divide-slate-800 dark:border-slate-700">
                        <AmountRow label={t.ckConsultationFee} value={money(quote.consultationFee)} />
                        {quote.billingMode === "INSURED" && (
                            <AmountRow label={t.ckInsuranceShare} value={`- ${money(quote.insuranceShare)}`} muted />
                        )}
                        <AmountRow label={t.ckPatientShare} value={money(quote.patientShare)} />
                        <AmountRow
                            label={fill(t.ckVatLine, { rate: quote.vatRate })}
                            value={money(quote.vatAmount)}
                            muted
                        />
                        <AmountRow label={t.ckAmountDue} value={money(quote.totalDue)} strong />
                    </div>

                    <p className="text-xs text-slate-500 dark:text-slate-400">
                        {quote.isSaudi ? t.ckVatExempt : t.ckVatApplied}
                        {quote.nphiesReference && ` · ${t.ckNphiesRef} ${shortRef(quote.nphiesReference)}`}
                    </p>

                    {quote.totalDue <= 0 && (
                        <p className="text-sm text-slate-600 dark:text-slate-300">{t.ckNoPaymentDue}</p>
                    )}

                    <div>
                        <FieldLabel htmlFor="collect-method">{t.ckPayMethod}</FieldLabel>
                        <SelectBox
                            id="collect-method"
                            value={method}
                            onChange={(value) => setMethod(value === "CASH" ? "CASH" : "MADA")}
                            options={methodOptions}
                            icon={method === "CASH" ? Banknote : CreditCard}
                            ariaLabel={t.ckPayMethod}
                            disabled={submitting}
                        />
                    </div>

                    {!quote.zatcaReady && (
                        <ErrorNote message={t.codes.ZATCA_CERT_MISSING} />
                    )}
                    {quote.alreadyInvoiced && <ErrorNote message={t.codes.ALREADY_INVOICED} />}
                    <ErrorNote message={formError} />
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                        {t.ckStaysScheduled} · {fill(t.ckZatcaEnv, { env: quote.zatcaEnvironment })}
                    </p>
                </>
            )}
        </ModalShell>
    );
}

/* ------------------------------------------------------------------ */
/* Direct invoice modal                                               */
/* ------------------------------------------------------------------ */

function previewDirect(
    service: DirectServiceOption,
    isSaudi: boolean,
): { fee: number; vatRate: number; vat: number; total: number; exempt: boolean } {
    // Mirrors the server rule (computeDirectAmounts); the server recalculates and rejects a stale total.
    const exempt = isSaudi && service.vatCategory === "CITIZEN_MEDICAL_EXEMPT";
    const vatRate = exempt ? 0 : service.vatRate > 0 ? service.vatRate : 15;
    const feeC = Math.round(service.priceExVat * 100);
    const vatC = Math.round((feeC * vatRate) / 100);

    return { fee: feeC / 100, vatRate, vat: vatC / 100, total: (feeC + vatC) / 100, exempt };
}

function DirectInvoiceModal({
    locale,
    t,
    bt,
    onClose,
    onCreated,
}: {
    locale: Locale;
    t: Messages;
    bt: BillingMessages;
    onClose: () => void;
    onCreated: (receipt: SettlementReceipt) => void;
}) {
    const isRtl = locale === "ar";
    const [options, setOptions] = useState<DirectInvoiceOptions | null>(null);
    const [optionsError, setOptionsError] = useState("");
    const [patient, setPatient] = useState<BillingPatientRow | null>(null);
    const [term, setTerm] = useState("");
    const [results, setResults] = useState<BillingPatientRow[]>([]);
    const [searching, setSearching] = useState(false);
    const [serviceId, setServiceId] = useState("");
    const [doctorId, setDoctorId] = useState("");
    const [method, setMethod] = useState<PaymentMethod>("MADA");
    const [submitting, setSubmitting] = useState(false);
    const [formError, setFormError] = useState("");
    const submittingRef = useRef(false);

    const loadOptions = useCallback(async () => {
        setOptionsError("");

        try {
            const result = await getDirectInvoiceOptionsAction();

            if (result.success && result.data) setOptions(result.data);
            else setOptionsError(errorMessage(t, bt, result.code, result.error));
        } catch {
            setOptionsError(t.failed);
        }
    }, [t, bt]);

    useEffect(() => {
        void loadOptions();
        // Loaded once when the modal opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /* Debounced patient search. */
    useEffect(() => {
        if (patient || term.trim().length < 2) {
            setResults([]);
            setSearching(false);

            return;
        }

        let cancelled = false;

        setSearching(true);

        const timer = window.setTimeout(() => {
            searchBillingPatientsAction(term)
                .then((result) => {
                    if (!cancelled) setResults(result.success && result.data ? result.data : []);
                })
                .catch(() => {
                    if (!cancelled) setResults([]);
                })
                .finally(() => {
                    if (!cancelled) setSearching(false);
                });
        }, 250);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [term, patient]);

    const service = options?.services.find((item) => item.id === serviceId) ?? null;

    const serviceOptions: SelectOption[] = useMemo(
        () =>
            (options?.services ?? [])
                .slice()
                .sort((a, b) =>
                    (isRtl ? a.clinicNameAr : a.clinicNameEn).localeCompare(
                        isRtl ? b.clinicNameAr : b.clinicNameEn,
                    ),
                )
                .map((item) => ({
                    value: item.id,
                    label: `${isRtl ? item.nameAr : item.nameEn} — ${formatMoney(item.priceExVat, locale)} ${bt.sar}`,
                    group: isRtl ? item.clinicNameAr : item.clinicNameEn,
                })),
        [options, isRtl, locale, bt.sar],
    );

    const doctorOptions: SelectOption[] = useMemo(
        () =>
            (options?.doctors ?? [])
                .filter((doctor: DirectDoctorOption) => service !== null && doctor.clinicId === service.clinicId)
                .map((doctor: DirectDoctorOption) => ({
                    value: doctor.id,
                    label: `${displayDoctor(isRtl ? doctor.fullNameAr : doctor.fullNameEn, locale)} · ${isRtl ? doctor.specialtyAr : doctor.specialtyEn}`,
                })),
        [options, service, isRtl, locale],
    );

    const methodOptions: SelectOption[] = [
        { value: "MADA", label: t.ckMada },
        { value: "CASH", label: t.ckCash },
    ];

    const preview = service && patient ? previewDirect(service, patient.isSaudi) : null;
    const money = (value: number): string => `${formatMoney(value, locale)} ${bt.sar}`;
    const ready = options?.zatcaReady ?? false;

    const submit = async (event: FormEvent) => {
        event.preventDefault();

        if (submittingRef.current) return;

        if (!patient) return setFormError(t.errPatient);
        if (!service) return setFormError(bt.dErrService);
        if (!doctorId) return setFormError(t.errDoctor);
        if (!preview) return;

        submittingRef.current = true;
        setSubmitting(true);
        setFormError("");

        try {
            const result = await createDirectInvoiceAction({
                patientId: patient.id,
                serviceId: service.id,
                doctorId,
                paymentMethod: method,
                expectedTotalDue: preview.total,
            });

            if (result.success && result.data) {
                onCreated(result.data);

                return;
            }

            setFormError(errorMessage(t, bt, result.code, result.error));
        } catch {
            setFormError(t.failed);
        } finally {
            submittingRef.current = false;
            setSubmitting(false);
        }
    };

    return (
        <ModalShell
            title={bt.directTitle}
            titleId="direct-title"
            onClose={onClose}
            closeLabel={t.close}
            busy={submitting}
            maxWidth="max-w-2xl"
            footer={
                <>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={submitting}
                        className={`${outlineButton} h-11`}
                    >
                        {t.cancel}
                    </button>
                    <button
                        type="submit"
                        form="direct-invoice-form"
                        disabled={submitting || !options || !ready}
                        className={`${tealButton} h-11`}
                    >
                        {submitting ? (
                            <>
                                <LoaderCircle className="h-4 w-4 animate-spin" />
                                {bt.dSubmitting}
                            </>
                        ) : (
                            bt.dSubmit
                        )}
                    </button>
                </>
            }
        >
            <form id="direct-invoice-form" onSubmit={(event) => void submit(event)} className="space-y-5">
                <p className="text-sm text-slate-600 dark:text-slate-300">{bt.directHint}</p>

                {optionsError && (
                    <div className="space-y-3">
                        <ErrorNote message={optionsError} />
                        <button type="button" onClick={() => void loadOptions()} className={`${outlineButton} h-10`}>
                            <RotateCcw className="h-4 w-4" />
                            {t.retry}
                        </button>
                    </div>
                )}

                {/* Patient */}
                <div>
                    <FieldLabel htmlFor="direct-patient">{t.patientLabel}</FieldLabel>
                    {patient ? (
                        <div className="flex items-center justify-between gap-3 rounded-lg border border-teal-500/50 bg-teal-500/5 p-3">
                            <div className="min-w-0">
                                <p className="truncate font-semibold text-slate-900 dark:text-white">
                                    {isRtl ? patient.fullNameAr : patient.fullNameEn}
                                </p>
                                <p dir="ltr" className="text-xs text-slate-500 dark:text-slate-400">
                                    {patient.nationalIdMasked} · {patient.fileNumber} ·{" "}
                                    {patient.isSaudi ? t.ckIdNational : t.ckIdIqama}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setPatient(null);
                                    setTerm("");
                                }}
                                className="text-sm font-semibold text-teal-600 hover:text-teal-500 dark:text-teal-400"
                            >
                                {t.change}
                            </button>
                        </div>
                    ) : (
                        <div className="relative">
                            <Search className="pointer-events-none absolute start-3 top-3.5 h-4 w-4 text-slate-400" />
                            <input
                                id="direct-patient"
                                value={term}
                                onChange={(event) => setTerm(event.target.value)}
                                placeholder={t.patientSearch}
                                autoComplete="off"
                                className={`${baseInput} ps-9`}
                            />
                            {term.trim().length >= 2 && (
                                <div className="mt-2 max-h-56 overflow-y-auto rounded-xl border border-teal-500 bg-white p-1.5 text-sm shadow-xl dark:bg-slate-950">
                                    {searching && (
                                        <p className="flex items-center gap-2 px-3 py-2 text-slate-500">
                                            <LoaderCircle className="h-4 w-4 animate-spin" />
                                            {t.searching}
                                        </p>
                                    )}
                                    {!searching && results.length === 0 && (
                                        <p className="px-3 py-2 text-slate-500">{t.noPatients}</p>
                                    )}
                                    {results.map((row) => (
                                        <button
                                            key={row.id}
                                            type="button"
                                            onClick={() => {
                                                setPatient(row);
                                                setResults([]);
                                            }}
                                            className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-start transition-colors hover:bg-teal-500/10"
                                        >
                                            <span className="min-w-0">
                                                <span className="block truncate font-semibold text-slate-900 dark:text-slate-100">
                                                    {isRtl ? row.fullNameAr : row.fullNameEn}
                                                </span>
                                                <span dir="ltr" className="block text-xs text-slate-500">
                                                    {row.nationalIdMasked} · {row.fileNumber}
                                                </span>
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* Service + doctor */}
                <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                        <FieldLabel htmlFor="direct-service">{bt.dService}</FieldLabel>
                        <SelectBox
                            id="direct-service"
                            value={serviceId}
                            onChange={(value) => {
                                setServiceId(value);
                                setDoctorId("");
                            }}
                            options={serviceOptions}
                            placeholder={options && serviceOptions.length === 0 ? bt.dNoServices : bt.dChooseService}
                            disabled={!options || submitting}
                            ariaLabel={bt.dService}
                        />
                    </div>
                    <div>
                        <FieldLabel htmlFor="direct-doctor">{bt.dDoctor}</FieldLabel>
                        <SelectBox
                            id="direct-doctor"
                            value={doctorId}
                            onChange={setDoctorId}
                            options={doctorOptions}
                            placeholder={service ? bt.dChooseDoctor : bt.dPickServiceFirst}
                            disabled={!service || submitting}
                            ariaLabel={bt.dDoctor}
                        />
                    </div>
                </div>

                <div>
                    <FieldLabel htmlFor="direct-method">{t.ckPayMethod}</FieldLabel>
                    <SelectBox
                        id="direct-method"
                        value={method}
                        onChange={(value) => setMethod(value === "CASH" ? "CASH" : "MADA")}
                        options={methodOptions}
                        icon={method === "CASH" ? Banknote : CreditCard}
                        ariaLabel={t.ckPayMethod}
                        disabled={submitting}
                    />
                </div>

                {/* Live VAT preview */}
                {preview && (
                    <div className="space-y-2">
                        <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 px-4 dark:divide-slate-800 dark:border-slate-700">
                            <AmountRow label={bt.dPrice} value={money(preview.fee)} />
                            <AmountRow
                                label={fill(bt.dVatRow, { rate: preview.vatRate })}
                                value={money(preview.vat)}
                                muted
                            />
                            <AmountRow label={bt.dTotal} value={money(preview.total)} strong />
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                            {preview.exempt ? bt.dVatExempt : bt.dVatStandard}
                        </p>
                    </div>
                )}

                <p className="text-xs text-slate-500 dark:text-slate-400">{bt.dCashOnly}</p>

                {options && !options.zatcaReady && <ErrorNote message={bt.dZatcaNotReady} />}
                <ErrorNote message={formError} />
            </form>
        </ModalShell>
    );
}

/* ------------------------------------------------------------------ */
/* Table row                                                          */
/* ------------------------------------------------------------------ */

function BillingTableRow({
    row,
    locale,
    t,
    bt,
    timezone,
    busy,
    onCollect,
    onReceipt,
    onRetryZatca,
    onRetryClaim,
    onCopy,
}: {
    row: BillingRow;
    locale: Locale;
    t: Messages;
    bt: BillingMessages;
    timezone: string;
    busy: boolean;
    onCollect: (row: BillingRow) => void;
    onReceipt: (row: BillingRow) => void;
    onRetryZatca: (row: BillingRow) => void;
    onRetryClaim: (row: BillingRow) => void;
    onCopy: (row: BillingRow) => void;
}) {
    const isRtl = locale === "ar";
    const claimLabels = extras[locale].claimStatusLabels;
    const name = isRtl ? row.patientNameAr : row.patientNameEn;
    const money = (value: number): string => formatMoney(value, locale);
    const pending = row.displayStatus === "PENDING_PAYMENT";

    const vatText = fill(bt.vatLabel, {
        who: row.isSaudi ? bt.saudi : bt.resident,
        rate: row.vatRate,
    });

    const breakdown: string[] = [`${bt.gross}: ${money(row.gross)}`];

    if (row.insuranceShare > 0 || row.vatAmount === 0) {
        breakdown.push(`${bt.ins}: ${row.insuranceShare > 0 ? "-" : ""}${money(row.insuranceShare)}`);
    }

    if (row.vatAmount > 0) breakdown.push(`${bt.vat}: ${money(row.vatAmount)}`);

    const methodBadge = (() => {
        if (row.paymentMethod === "MADA") {
            return (
                <span className="inline-flex items-center whitespace-nowrap rounded-full bg-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    {bt.methodMada}
                </span>
            );
        }

        if (row.paymentMethod === "CASH") {
            return (
                <span className="inline-flex items-center whitespace-nowrap rounded-full bg-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    {bt.methodCash}
                </span>
            );
        }

        if (pending) {
            return (
                <span className="inline-flex items-center whitespace-nowrap rounded-full bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-700 dark:text-amber-400">
                    {bt.methodUnpaid}
                </span>
            );
        }

        return <span className="text-slate-400">{bt.methodNone}</span>;
    })();

    const primaryAction = (() => {
        switch (row.displayStatus) {
            case "PAID_REPORTED":
                return (
                    <button
                        type="button"
                        onClick={() => onReceipt(row)}
                        className="inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-lg border border-teal-500/50 bg-teal-500/10 px-3 text-sm font-semibold text-teal-700 transition hover:border-teal-500 hover:bg-teal-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40 dark:text-teal-300"
                    >
                        <QrCode className="h-4 w-4 shrink-0" />
                        <span className="leading-tight">{bt.printReceipt}</span>
                    </button>
                );
            case "PENDING_PAYMENT":
                return (
                    <button
                        type="button"
                        onClick={() => onCollect(row)}
                        className="inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-lg border border-teal-500 bg-teal-600 px-4 text-sm font-semibold text-white transition hover:bg-teal-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40"
                    >
                        <Banknote className="h-4 w-4 shrink-0" />
                        {bt.collectIssue}
                    </button>
                );
            case "ZATCA_ERROR":
                return (
                    <button
                        type="button"
                        onClick={() => onRetryZatca(row)}
                        disabled={busy || !row.canRetryZatca}
                        title={row.canRetryZatca ? row.zatcaMessage ?? undefined : bt.retryUnavailable}
                        className="inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-lg border border-rose-500/60 bg-rose-500/10 px-4 text-sm font-semibold text-rose-600 transition hover:bg-rose-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/40 disabled:cursor-not-allowed disabled:opacity-50 dark:text-rose-400"
                    >
                        {busy ? (
                            <LoaderCircle className="h-4 w-4 animate-spin" />
                        ) : (
                            <RotateCcw className="h-4 w-4" />
                        )}
                        {busy ? bt.syncingNow : bt.retrySync}
                    </button>
                );
            case "ZATCA_SYNCING":
                return (
                    <button
                        type="button"
                        disabled
                        className="inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 text-sm font-semibold text-sky-700 opacity-80 dark:text-sky-300"
                    >
                        <LoaderCircle className="h-4 w-4 animate-spin" />
                        {bt.syncingNow}
                    </button>
                );
        }
    })();

    const menuItems: MenuItem[] = [];

    if (row.displayStatus === "PAID_REPORTED" && row.invoiceId) {
        menuItems.push({
            key: "receipt",
            label: bt.menuReceipt,
            icon: <ReceiptText className="h-4 w-4" />,
            onSelect: () => onReceipt(row),
        });
    }

    if (row.canRetryZatca) {
        menuItems.push({
            key: "zatca",
            label: bt.menuRetryZatca,
            icon: <RefreshCw className="h-4 w-4" />,
            onSelect: () => onRetryZatca(row),
        });
    }

    if (row.claimStatus === "FAILED" && row.invoiceId) {
        menuItems.push({
            key: "claim",
            label: bt.menuRetryClaim,
            icon: <FileText className="h-4 w-4" />,
            onSelect: () => onRetryClaim(row),
        });
    }

    if (row.invoiceNumber) {
        menuItems.push({
            key: "copy",
            label: bt.menuCopy,
            icon: <Copy className="h-4 w-4" />,
            onSelect: () => onCopy(row),
        });
    }

    return (
        <tr
            className={`border-t border-slate-200 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/30 ${pending ? "bg-teal-500/5 shadow-[inset_3px_0_0_0_theme(colors.teal.500)] rtl:shadow-[inset_-3px_0_0_0_theme(colors.teal.500)]" : ""}`}
        >
            <td className="px-5 py-4 align-middle">
                <p dir="ltr" className="whitespace-nowrap text-sm font-bold text-slate-900 dark:text-white">
                    {row.invoiceNumber ?? bt.invoicePending}
                </p>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {formatTime(row.at, timezone, locale)}
                </p>
            </td>

            <td className="px-5 py-4 align-middle">
                <div className="flex items-center gap-3">
                    <span
                        aria-hidden
                        className={`grid h-10 w-10 shrink-0 place-items-center rounded-full text-sm font-bold text-white ${avatarTone(row.patientNameEn)}`}
                    >
                        {initialsOf(name)}
                    </span>
                    <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-slate-900 dark:text-white">{name}</p>
                        <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                            <span dir="ltr">{row.nationalIdMasked}</span> • {vatText}
                        </p>
                    </div>
                </div>
            </td>

            <td className="px-5 py-4 align-middle">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    {isRtl ? row.serviceNameAr : row.serviceNameEn}
                </p>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {displayDoctor(isRtl ? row.doctorNameAr : row.doctorNameEn, locale)}
                </p>
            </td>

            <td className="px-5 py-4 align-middle">
                <p className="whitespace-nowrap text-sm font-bold text-slate-900 dark:text-white">
                    {bt.patientNet}:{" "}
                    <span dir="ltr">
                        {row.estimated ? "~" : ""}
                        {money(row.patientNet)} {bt.sar}
                    </span>
                </p>
                <p dir="ltr" className="mt-0.5 whitespace-nowrap text-xs text-slate-500 dark:text-slate-400">
                    {breakdown.join("  |  ")}
                    {row.estimated && ` · ${bt.estimatedMark}`}
                </p>
            </td>

            <td className="px-5 py-4 align-middle">{methodBadge}</td>

            <td className="px-5 py-4 align-middle">
                <ZatcaBadge status={row.displayStatus} bt={bt} />
                {row.claimStatus && row.displayStatus === "PAID_REPORTED" && (
                    <p className={`mt-1.5 text-xs font-medium ${claimChipTone(row.claimStatus)}`}>
                        {claimLabels[row.claimStatus]}
                    </p>
                )}
            </td>

            <td className="px-5 py-4 align-middle">
                <div className="flex items-center gap-1">
                    {primaryAction}
                    <RowMenu items={menuItems} label={bt.rowActions} isRtl={isRtl} />
                </div>
            </td>
        </tr>
    );
}

/* ------------------------------------------------------------------ */
/* Page                                                               */
/* ------------------------------------------------------------------ */

export default function Billing({ initialLocale }: { initialLocale: Locale }) {
    const router = useRouter();
    const [locale, setLocale] = useState<Locale>(initialLocale);
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [snapshot, setSnapshot] = useState<BillingSnapshot | null>(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [date, setDate] = useState<string | null>(null);
    const [tab, setTab] = useState<StatusTab>("ALL");
    const [query, setQuery] = useState("");
    const [page, setPage] = useState(1);
    const [modal, setModal] = useState<ModalName>(null);
    const [collectId, setCollectId] = useState<string | null>(null);
    const [receiptView, setReceiptView] = useState<{
        receipt: SettlementReceipt | null;
        invoiceId: string | null;
    } | null>(null);
    const [busyKeys, setBusyKeys] = useState<string[]>([]);
    const [syncing, setSyncing] = useState(false);
    const [toasts, setToasts] = useState<ToastItem[]>([]);

    const t = messages[locale];
    const bt = billingMessages[locale];
    const isRtl = locale === "ar";
    const tRef = useRef<Messages>(t);
    const btRef = useRef<BillingMessages>(bt);
    const snapshotRef = useRef<BillingSnapshot | null>(null);
    const dateRef = useRef<string | null>(null); // anchor of the loaded window (null = today)
    const selectedRef = useRef<string | null>(null); // day currently selected in the UI
    const requestRef = useRef(0);
    const toastIdRef = useRef(0);

    useEffect(() => {
        tRef.current = t;
        btRef.current = bt;
    }, [t, bt]);

    /* Keep locale in sync with the app-level language switch (html[lang]). */
    useEffect(() => {
        const root = document.documentElement;
        const sync = () => setLocale(root.lang === "en" ? "en" : "ar");

        sync();

        const observer = new MutationObserver(sync);

        observer.observe(root, { attributes: true, attributeFilter: ["lang", "dir"] });

        return () => observer.disconnect();
    }, []);

    /* ------------------------------ toasts ------------------------------ */

    const dismissToast = useCallback((id: number) => {
        setToasts((current) => current.filter((item) => item.id !== id));
    }, []);

    const pushToast = useCallback(
        (kind: ToastKind, message: string) => {
            const id = ++toastIdRef.current;

            setToasts((current) => [...current.slice(-(MAX_TOASTS - 1)), { id, kind, message }]);
            window.setTimeout(() => dismissToast(id), TOAST_MS);
        },
        [dismissToast],
    );

    /* ------------------------------ loading ----------------------------- */

    const refresh = useCallback(async (): Promise<void> => {
        const requestId = ++requestRef.current;

        if (snapshotRef.current) setRefreshing(true);

        try {
            const result = await getBillingSnapshotAction(
                dateRef.current ? { date: dateRef.current } : undefined,
            );

            if (requestId !== requestRef.current) return;

            if (result.success && result.data) {
                snapshotRef.current = result.data;
                setSnapshot(result.data);
                setLoadError("");
            } else if (!coversDay(snapshotRef.current, selectedRef.current)) {
                setLoadError(
                    errorMessage(tRef.current, btRef.current, result.code, result.error),
                );
            }
        } catch {
            if (
                requestId === requestRef.current &&
                !coversDay(snapshotRef.current, selectedRef.current)
            ) {
                setLoadError(tRef.current.failed);
            }
        } finally {
            if (requestId === requestRef.current) {
                setLoading(false);
                setRefreshing(false);
            }
        }
    }, []);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    /* Auto-refresh while the tab is visible, and right away when it becomes visible again. */
    useEffect(() => {
        const tick = () => {
            if (document.visibilityState === "visible") void refresh();
        };
        const timer = window.setInterval(tick, POLL_MS);

        document.addEventListener("visibilitychange", tick);

        return () => {
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", tick);
        };
    }, [refresh]);

    const changeDate = (value: string) => {
        if (!value) return;

        selectedRef.current = value;
        setDate(value);
        setPage(1);
        setLoadError("");

        // Inside the loaded window: filter instantly on the client, no request, no skeleton.
        if (coversDay(snapshotRef.current, value)) return;

        // Outside the window: load a new window ending on the chosen day.
        dateRef.current = value;
        setLoading(true);
        void refresh();
    };

    /* ------------------------------ derived ----------------------------- */

    const selectedDate = date ?? snapshot?.today ?? "";
    const covered = coversDay(snapshot, selectedDate === "" ? null : selectedDate);
    const rows = useMemo(
        () => (snapshot ? snapshot.rows.filter((row) => row.day === selectedDate) : []),
        [snapshot, selectedDate],
    );
    const summary = useMemo(() => summarize(rows), [rows]);
    const deferredQuery = useDeferredValue(query);
    const timezone = snapshot?.timezone ?? "Asia/Riyadh";
    const showSkeleton = loading && !covered;

    const counts = useMemo(
        () => ({
            all: rows.length,
            pending: rows.filter((row) => row.displayStatus === "PENDING_PAYMENT").length,
            paid: rows.filter((row) => row.displayStatus === "PAID_REPORTED").length,
            error: rows.filter((row) => row.displayStatus === "ZATCA_ERROR").length,
        }),
        [rows],
    );

    const filtered = useMemo(() => {
        const q = deferredQuery.trim().toLowerCase();

        return rows.filter((row) => matchesTab(row, tab) && (q === "" || row.searchText.includes(q)));
    }, [rows, tab, deferredQuery]);

    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const safePage = Math.min(page, pageCount);
    const pageRows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
    const from = filtered.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
    const to = Math.min(filtered.length, safePage * PAGE_SIZE);
    const filtersActive = tab !== "ALL" || query.trim() !== "";
    const isToday = snapshot !== null && selectedDate === snapshot.today;
    const dateValue = selectedDate;

    const resetFilters = () => {
        setTab("ALL");
        setQuery("");
        setPage(1);
    };

    const selectTab = (next: StatusTab) => {
        setTab(next);
        setPage(1);
    };

    /* ----------------------------- mutations ---------------------------- */

    const withBusy = useCallback(async (key: string, work: () => Promise<void>) => {
        setBusyKeys((current) => (current.includes(key) ? current : [...current, key]));

        try {
            await work();
        } finally {
            setBusyKeys((current) => current.filter((item) => item !== key));
        }
    }, []);

    const claimToast = useCallback(
        (receipt: SettlementReceipt) => {
            const claim = receipt.claim;

            if (!claim) return;

            const ex = extras[locale];

            if (claim.status === "FAILED") {
                pushToast("error", ex.toastClaimFailed);
            } else {
                pushToast(
                    "info",
                    fill(ex.toastClaimSubmitted, {
                        ref: shortRef(claim.reference ?? ""),
                        status: ex.claimStatusLabels[claim.status],
                    }),
                );
            }
        },
        [locale, pushToast],
    );

    /** Optimistic update: the paid invoice replaces the unpaid visit immediately. */
    const applyPaid = useCallback((receipt: SettlementReceipt) => {
        const current = snapshotRef.current;

        if (!current) return;

        const paid = paidRowFromReceipt(receipt, current.timezone);
        const nextRows = current.rows
            .filter(
                (row) =>
                    row.rowKey !== paid.rowKey &&
                    !(
                        row.kind === "UNPAID_VISIT" &&
                        receipt.appointmentId !== "" &&
                        row.appointmentId === receipt.appointmentId
                    ),
            )
            .concat(paid)
            .sort((a, b) => b.at.localeCompare(a.at) || a.rowKey.localeCompare(b.rowKey));
        const next = { ...current, rows: nextRows };

        snapshotRef.current = next;
        setSnapshot(next);
    }, []);

    const handleSettled = (receipt: SettlementReceipt) => {
        setCollectId(null);
        applyPaid(receipt);
        pushToast(
            "success",
            fill(t.ckToastPaid, {
                name: locale === "ar" ? receipt.patientNameAr : receipt.patientNameEn,
            }),
        );
        claimToast(receipt);
        setReceiptView({ receipt, invoiceId: receipt.invoiceId });
        void refresh();
    };

    const handleDirectCreated = (receipt: SettlementReceipt) => {
        setModal(null);
        applyPaid(receipt);
        pushToast("success", fill(bt.toastDirectIssued, { number: receipt.invoiceNumber }));
        setReceiptView({ receipt, invoiceId: receipt.invoiceId });
        void refresh();
    };

    const handleRetryZatca = (row: BillingRow) => {
        if (!row.invoiceId) return;

        const invoiceId = row.invoiceId;

        void withBusy(row.rowKey, async () => {
            try {
                const result = await retryZatcaSyncAction(invoiceId);

                if (result.success && result.data) {
                    pushToast("success", fill(bt.toastZatcaRetried, { number: result.data.invoiceNumber }));
                } else {
                    pushToast("error", errorMessage(t, bt, result.code, result.error));
                }
            } catch {
                pushToast("error", t.failed);
            }

            await refresh();
        });
    };

    const handleRetryClaim = (row: BillingRow) => {
        if (!row.invoiceId) return;

        const invoiceId = row.invoiceId;
        const ex = extras[locale];

        void withBusy(`claim:${row.rowKey}`, async () => {
            try {
                const result = await retryClaimAction(invoiceId);

                if (result.success && result.data && result.data.status !== "FAILED") {
                    pushToast(
                        "success",
                        fill(ex.toastClaimRetried, {
                            ref: shortRef(result.data.reference ?? ""),
                            status: ex.claimStatusLabels[result.data.status],
                        }),
                    );
                } else {
                    pushToast("error", result.success ? ex.toastClaimRetryFailed : errorMessage(t, bt, result.code, result.error));
                }
            } catch {
                pushToast("error", ex.toastClaimRetryFailed);
            }

            await refresh();
        });
    };

    const handleSync = async () => {
        if (syncing) return;

        setSyncing(true);

        try {
            const result = await syncBillingAction(
                dateRef.current ? { date: dateRef.current } : undefined,
            );

            if (result.success && result.data) {
                const data = result.data;
                const nothing =
                    data.zatcaAttempted === 0 &&
                    data.claimsAttempted === 0 &&
                    data.zatcaUnavailable === 0;

                if (nothing) {
                    pushToast("info", bt.toastSyncNothing);
                } else {
                    let message = fill(bt.toastSynced, {
                        reported: data.zatcaReported,
                        failed: data.zatcaFailed,
                    });

                    if (data.claimsAttempted > 0) {
                        message += fill(bt.toastSyncedClaims, {
                            sent: data.claimsSent,
                            attempted: data.claimsAttempted,
                        });
                    }

                    if (data.zatcaUnavailable > 0) {
                        message += fill(bt.toastSyncedUnavailable, { count: data.zatcaUnavailable });
                    }

                    pushToast(data.zatcaFailed > 0 || data.zatcaUnavailable > 0 ? "error" : "success", message);
                }
            } else {
                pushToast("error", errorMessage(t, bt, result.code, result.error));
            }
        } catch {
            pushToast("error", t.failed);
        }

        await refresh();
        setSyncing(false);
    };

    const handleCopy = (row: BillingRow) => {
        if (!row.invoiceNumber) return;

        void navigator.clipboard
            ?.writeText(row.invoiceNumber)
            .then(() => pushToast("success", bt.copied))
            .catch(() => pushToast("error", t.failed));
    };

    const openReceipt = (row: BillingRow) => {
        if (row.invoiceId) setReceiptView({ receipt: null, invoiceId: row.invoiceId });
    };

    /* ------------------------------- render ----------------------------- */

    const tabs: Array<{ key: StatusTab; label: string; count: number }> = [
        { key: "ALL", label: bt.tabAll, count: counts.all },
        { key: "PENDING", label: bt.tabPending, count: counts.pending },
        { key: "PAID", label: bt.tabPaid, count: counts.paid },
        { key: "ERROR", label: bt.tabError, count: counts.error },
    ];

    const money = (value: number): string => formatMoney(value, locale);
    const env =
        snapshot?.zatca.environment === "PRODUCTION" ? bt.envProduction : bt.envSimulation;

    return (
        <div
            dir={isRtl ? "rtl" : "ltr"}
            lang={locale}
            className="min-h-screen bg-slate-50 text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100"
        >
            <div className="flex min-h-screen">
                <ReceptionSidebar
                    locale={locale}
                    activeHref={BILLING_HREF}
                    open={sidebarOpen}
                    onClose={() => setSidebarOpen(false)}
                />

                <main className="min-w-0 flex-1">
                    <ReceptionHeader locale={locale} onMenuOpen={() => setSidebarOpen(true)} />

                    <div className="mx-auto max-w-[1800px] space-y-6 p-4 sm:p-6 xl:p-8">
                        {/* Page header + Quick Appointment */}
                        <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                            <div>
                                <div className="mb-2 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                                    <span>{bt.breadcrumbRoot}</span>
                                    <span>/</span>
                                    <span className="text-teal-700 dark:text-teal-400">{bt.breadcrumbPage}</span>
                                </div>
                                <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
                                    {bt.pageTitle}
                                </h1>
                                <p className="mt-2 text-base text-slate-600 dark:text-slate-300">{bt.subtitle}</p>
                            </div>

                            <div className="flex flex-wrap items-center gap-3">
                                <button
                                    type="button"
                                    onClick={() => void refresh()}
                                    aria-label={bt.refresh}
                                    title={bt.refresh}
                                    className={`${outlineButton} h-11 w-11 px-0`}
                                >
                                    <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
                                </button>

                                {/* In-page quick booking: opens the modal, never navigates away. */}
                                <button
                                    type="button"
                                    onClick={() => setModal("quick")}
                                    disabled={!snapshot}
                                    className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-teal-600 px-5 text-base font-semibold text-white transition hover:bg-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 focus:ring-offset-white disabled:cursor-not-allowed disabled:opacity-50 dark:focus:ring-offset-slate-950"
                                >
                                    <Plus className="h-5 w-5" />
                                    {bt.quickAppointment}
                                </button>
                            </div>
                        </header>

                        {/* Summary cards */}
                        <section
                            aria-label={bt.pageTitle}
                            className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_minmax(300px,0.95fr)]"
                        >
                            {showSkeleton ? (
                                <>
                                    <KpiSkeleton />
                                    <KpiSkeleton />
                                    <KpiSkeleton />
                                    <div className="space-y-4">
                                        <Skeleton className="h-12 w-full rounded-xl" />
                                        <KpiSkeleton />
                                    </div>
                                </>
                            ) : (
                                <>
                                    <KpiCard
                                        tone="teal"
                                        icon={<ReceiptText className="h-4 w-4" />}
                                        title={isToday ? bt.kpiRevenueToday : bt.kpiRevenue}
                                        value={
                                            <>
                                                <span dir="ltr">{money(summary.revenue)}</span>{" "}
                                                <span className="text-lg font-bold">{bt.sar}</span>
                                            </>
                                        }
                                        sub={fill(bt.kpiMadaCash, {
                                            mada: money(summary.mada),
                                            cash: money(summary.cash),
                                        })}
                                    />

                                    <KpiCard
                                        tone="amber"
                                        icon={<CreditCard className="h-4 w-4" />}
                                        title={bt.kpiPending}
                                        value={fill(
                                            summary.pendingCount === 1 ? bt.kpiUnpaidVisit : bt.kpiUnpaidVisits,
                                            { count: summary.pendingCount },
                                        )}
                                        sub={
                                            summary.pendingCount === 0 ? (
                                                bt.kpiNoUnpaid
                                            ) : (
                                                <span className="font-semibold text-amber-600 dark:text-amber-400">
                                                    <span dir="ltr">~{money(summary.pendingTotal)}</span> {bt.sar}
                                                </span>
                                            )
                                        }
                                    />

                                    <KpiCard
                                        tone="emerald"
                                        icon={<FileText className="h-4 w-4" />}
                                        title={bt.kpiClaims}
                                        value={
                                            <>
                                                <span dir="ltr">{money(summary.claimsTotal)}</span>{" "}
                                                <span className="text-lg font-bold">{bt.sar}</span>
                                            </>
                                        }
                                        sub={
                                            <>
                                                {fill(bt.kpiInsuredVisits, { count: summary.insuredVisits })}
                                                {summary.claimsToRetry > 0 && (
                                                    <span className="ms-2 rounded-full bg-rose-500/15 px-2 py-0.5 text-xs font-semibold text-rose-600 dark:text-rose-400">
                                                        {fill(bt.kpiClaimsRetry, { count: summary.claimsToRetry })}
                                                    </span>
                                                )}
                                            </>
                                        }
                                    />

                                    <div className="flex flex-col gap-3">
                                        <div className="flex flex-wrap items-center gap-3">
                                            <label className="relative inline-flex h-11 min-w-0 flex-1 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20 hover:border-teal-500/60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                                                <CalendarDays className="h-4 w-4 shrink-0 text-teal-500" />
                                                <span className="sr-only">{bt.datePill}</span>
                                                <input
                                                    type="date"
                                                    value={dateValue}
                                                    max={snapshot?.today}
                                                    onChange={(event) => changeDate(event.target.value)}
                                                    className="w-full bg-transparent text-sm outline-none [color-scheme:light] dark:[color-scheme:dark]"
                                                />
                                            </label>

                                            <button
                                                type="button"
                                                onClick={() => setModal("direct")}
                                                className={`${tealButton} h-11 whitespace-nowrap px-4`}
                                            >
                                                <Plus className="h-4 w-4" />
                                                {bt.createDirect}
                                            </button>
                                        </div>

                                        <div className={`${cardSurface} flex flex-1 items-center justify-between gap-3 p-4`}>
                                            <div className="flex min-w-0 items-center gap-3">
                                                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-teal-500/10 text-teal-500">
                                                    <ShieldCheck className="h-5 w-5" />
                                                </span>
                                                <div className="min-w-0">
                                                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                                                        {bt.zatcaTitle}
                                                    </p>
                                                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                                                        <span className="text-slate-700 dark:text-slate-200">
                                                            {fill(bt.zatcaReported, { count: summary.reported })}
                                                        </span>
                                                        {summary.failed > 0 && (
                                                            <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-rose-600 dark:text-rose-400">
                                                                {fill(bt.zatcaFailed, { count: summary.failed })}
                                                            </span>
                                                        )}
                                                        {summary.syncing > 0 && (
                                                            <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-sky-700 dark:text-sky-400">
                                                                {fill(bt.zatcaSyncingChip, { count: summary.syncing })}
                                                            </span>
                                                        )}
                                                    </div>
                                                    {snapshot && (
                                                        <p
                                                            className={`mt-1 text-[11px] font-medium ${snapshot.zatca.ready ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}`}
                                                        >
                                                            {env} · {snapshot.zatca.ready ? bt.zatcaReady : bt.zatcaNotReady}
                                                        </p>
                                                    )}
                                                </div>
                                            </div>

                                            <button
                                                type="button"
                                                onClick={() => void handleSync()}
                                                disabled={syncing || !snapshot}
                                                aria-label={bt.zatcaSync}
                                                title={bt.zatcaSync}
                                                className={`${outlineButton} h-11 w-11 shrink-0 px-0`}
                                            >
                                                <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
                                            </button>
                                        </div>
                                    </div>
                                </>
                            )}
                        </section>

                        {/* Invoices & Billing */}
                        <section className={`${cardSurface} overflow-hidden`}>
                            <div className="space-y-4 p-5">
                                <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">
                                    {bt.invoicesTitle}
                                </h2>

                                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                                    <div
                                        role="tablist"
                                        aria-label={bt.invoicesTitle}
                                        className="flex flex-wrap items-center gap-2"
                                    >
                                        {tabs.map((item) => {
                                            const selected = tab === item.key;

                                            return (
                                                <button
                                                    key={item.key}
                                                    type="button"
                                                    role="tab"
                                                    aria-selected={selected}
                                                    onClick={() => selectTab(item.key)}
                                                    className={`inline-flex h-10 items-center rounded-full border px-4 text-sm font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40 ${selected
                                                        ? "border-teal-500 bg-teal-500/10 text-teal-700 dark:text-teal-300"
                                                        : "border-slate-200 text-slate-600 hover:border-teal-500/60 hover:text-teal-600 dark:border-slate-700 dark:text-slate-300 dark:hover:text-teal-300"
                                                        }`}
                                                >
                                                    {item.label} ({item.count})
                                                </button>
                                            );
                                        })}
                                    </div>

                                    <div className="flex flex-1 items-center gap-2 lg:max-w-xl">
                                        <div className="relative min-w-0 flex-1">
                                            <Search className="pointer-events-none absolute start-3 top-3.5 h-4 w-4 text-slate-400" />
                                            <input
                                                value={query}
                                                onChange={(event) => {
                                                    setQuery(event.target.value);
                                                    setPage(1);
                                                }}
                                                placeholder={bt.search}
                                                aria-label={bt.search}
                                                className={`${baseInput} ps-9`}
                                            />
                                        </div>

                                        {filtersActive && (
                                            <button
                                                type="button"
                                                onClick={resetFilters}
                                                className={`${outlineButton} h-11 shrink-0 whitespace-nowrap`}
                                            >
                                                <RotateCcw className="h-4 w-4" />
                                                {bt.resetFilters}
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {loadError && !covered ? (
                                <div className="space-y-3 px-5 pb-8 text-center">
                                    <ErrorNote message={loadError || bt.loadFailed} />
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setLoading(true);
                                            setLoadError("");
                                            void refresh();
                                        }}
                                        className={`${outlineButton} mx-auto h-10`}
                                    >
                                        <RotateCcw className="h-4 w-4" />
                                        {t.retry}
                                    </button>
                                </div>
                            ) : showSkeleton ? (
                                <TableSkeleton />
                            ) : (
                                <div className="overflow-x-auto">
                                    <table className="w-full min-w-[1120px] text-start">
                                        <thead>
                                            <tr className="bg-slate-100/80 text-sm font-semibold text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
                                                <th scope="col" className="px-5 py-3.5 text-start font-semibold">{bt.colInvoice}</th>
                                                <th scope="col" className="px-5 py-3.5 text-start font-semibold">{bt.colPatient}</th>
                                                <th scope="col" className="px-5 py-3.5 text-start font-semibold">{bt.colService}</th>
                                                <th scope="col" className="px-5 py-3.5 text-start font-semibold">{bt.colBreakdown}</th>
                                                <th scope="col" className="px-5 py-3.5 text-start font-semibold">{bt.colMethod}</th>
                                                <th scope="col" className="px-5 py-3.5 text-start font-semibold">{bt.colZatca}</th>
                                                <th scope="col" className="px-5 py-3.5 text-start font-semibold">{bt.colActions}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {pageRows.map((row) => (
                                                <BillingTableRow
                                                    key={row.rowKey}
                                                    row={row}
                                                    locale={locale}
                                                    t={t}
                                                    bt={bt}
                                                    timezone={timezone}
                                                    busy={busyKeys.includes(row.rowKey)}
                                                    onCollect={(target) => {
                                                        if (target.appointmentId) setCollectId(target.appointmentId);
                                                    }}
                                                    onReceipt={openReceipt}
                                                    onRetryZatca={handleRetryZatca}
                                                    onRetryClaim={handleRetryClaim}
                                                    onCopy={handleCopy}
                                                />
                                            ))}
                                        </tbody>
                                    </table>

                                    {pageRows.length === 0 && (
                                        <div className="flex flex-col items-center gap-3 px-5 py-14 text-center">
                                            <span className="grid h-12 w-12 place-items-center rounded-full bg-slate-100 text-slate-400 dark:bg-slate-800">
                                                <ReceiptText className="h-6 w-6" />
                                            </span>
                                            <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
                                                {filtersActive ? bt.emptyFiltered : bt.empty}
                                            </p>
                                            {filtersActive && (
                                                <button type="button" onClick={resetFilters} className={`${outlineButton} h-10`}>
                                                    <RotateCcw className="h-4 w-4" />
                                                    {bt.resetFilters}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Footer: count + pager */}
                            {!showSkeleton && snapshot && (
                                <div className="flex flex-col items-center justify-between gap-3 border-t border-slate-200 px-5 py-4 dark:border-slate-800 sm:flex-row">
                                    <div className="text-center text-sm text-slate-600 dark:text-slate-300 sm:text-start">
                                        <p className="font-medium">
                                            {filtered.length === 0
                                                ? bt.showingNone
                                                : fill(bt.showing, { from, to, total: filtered.length })}
                                        </p>
                                        {snapshot.truncated && (
                                            <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">{bt.truncated}</p>
                                        )}
                                    </div>

                                    {pageCount > 1 && (
                                        <nav aria-label={t.next} className="flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                aria-label={t.previous}
                                                disabled={safePage <= 1}
                                                onClick={() => setPage(safePage - 1)}
                                                className="grid h-9 w-9 place-items-center rounded-lg border border-slate-200 text-slate-600 transition hover:border-teal-500 hover:text-teal-500 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300"
                                            >
                                                <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
                                            </button>

                                            {pageList(safePage, pageCount).map((entry, index) =>
                                                entry === "…" ? (
                                                    <span key={`gap-${index}`} className="px-1.5 text-slate-400">
                                                        …
                                                    </span>
                                                ) : (
                                                    <button
                                                        key={entry}
                                                        type="button"
                                                        aria-current={entry === safePage ? "page" : undefined}
                                                        onClick={() => setPage(entry)}
                                                        className={`grid h-9 min-w-9 place-items-center rounded-lg px-2 text-sm font-semibold transition ${entry === safePage
                                                            ? "bg-teal-600 text-white"
                                                            : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                                                            }`}
                                                    >
                                                        {entry}
                                                    </button>
                                                ),
                                            )}

                                            <button
                                                type="button"
                                                aria-label={t.next}
                                                disabled={safePage >= pageCount}
                                                onClick={() => setPage(safePage + 1)}
                                                className="grid h-9 w-9 place-items-center rounded-lg border border-slate-200 text-slate-600 transition hover:border-teal-500 hover:text-teal-500 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300"
                                            >
                                                <ChevronRight className="h-4 w-4 rtl:rotate-180" />
                                            </button>
                                        </nav>
                                    )}
                                </div>
                            )}
                        </section>
                    </div>
                </main>
            </div>

            <AnimatePresence>
                {modal === "quick" && snapshot && (
                    <QuickAppointmentModal
                        key="quick-appointment"
                        locale={locale}
                        t={t}
                        timezone={snapshot.timezone}
                        today={snapshot.today}
                        onClose={() => setModal(null)}
                        onDone={(message) => {
                            setModal(null);
                            pushToast("success", message || bt.toastBooked);
                            void refresh();
                        }}
                        onRegisterPatient={() => {
                            setModal(null);
                            router.push("/reception/patients");
                        }}
                    />
                )}

                {modal === "direct" && (
                    <DirectInvoiceModal
                        key="direct-invoice"
                        locale={locale}
                        t={t}
                        bt={bt}
                        onClose={() => setModal(null)}
                        onCreated={handleDirectCreated}
                    />
                )}

                {collectId !== null && (
                    <CollectModal
                        key={`collect-${collectId}`}
                        locale={locale}
                        t={t}
                        bt={bt}
                        appointmentId={collectId}
                        onClose={() => setCollectId(null)}
                        onSettled={handleSettled}
                    />
                )}
            </AnimatePresence>

            {receiptView && (
                <InvoiceReceiptModal
                    key={receiptView.invoiceId ?? "receipt"}
                    locale={locale}
                    t={t}
                    timezone={timezone}
                    receipt={receiptView.receipt}
                    invoiceId={receiptView.invoiceId}
                    onClose={() => setReceiptView(null)}
                />
            )}

            <ToastStack toasts={toasts} onDismiss={dismissToast} closeLabel={t.close} />
        </div>
    );
}