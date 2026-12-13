"use client";

// ============================================================================
// app/(reception)/reception/appointments/appointments.tsx
// Clinic Appointments & Shift Schedule (Doctor Timeline / List View) + Book New Appointment modal
// with NPHIES eligibility and the ZATCA VAT breakdown.
//
// Route wrapper (page.tsx):
//   const locale = await getLocale();
//   return <Appointments initialLocale={locale} />;
//
// Data: 100% from ./actions (tenant-scoped server actions). The whole day (clinics, doctors, shift
// windows, appointments + coverage) comes from ONE call (getScheduleAction); visited days are kept
// in an in-memory cache, so prev/next day and returning to a day paint instantly and re-validate
// silently. Mutations (status, book, reschedule) update the UI optimistically; there is no polling
// or realtime stream, the schedule refreshes on tab focus and via the Refresh button.
//
// Entry points: "+ Quick Appointment" (page header) and "+ Book Appointment" (toolbar) open the
// in-page modal; an "+ Available Slot" cell opens it pre-filled with doctor, date and time;
// `?new=true` (sidebar link) opens it on load.
// ============================================================================

import {
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
    CalendarClock,
    CalendarDays,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    CircleAlert,
    Info,
    LayoutGrid,
    List,
    LoaderCircle,
    Plus,
    RefreshCw,
    RotateCcw,
    Search,
    ShieldCheck,
    UserRound,
    X,
} from "lucide-react";
import type { AppointmentStatus } from "@prisma/client";
import type { Locale } from "@/lib/i18n/types";
import ReceptionSidebar from "@/components/ReceptionSidebar/Sidebar";
import ReceptionHeader from "@/components/ReceptionHeader/Header";
import {
    createAppointmentAction,
    getAvailableSlotsAction,
    getBookingQuoteAction,
    getScheduleAction,
    rescheduleAppointmentAction,
    searchPatientsAction,
    updateAppointmentStatusAction,
    type BookingQuote,
    type CoverageState,
    type PatientCoverageInfo,
    type PatientSummary,
    type ScheduleAppointment,
    type ScheduleDoctor,
    type ScheduleShiftWindow,
    type ScheduleSnapshot,
    type SlotOption,
    type VisitTypeValue,
} from "./actions";

/* ------------------------------------------------------------------ */
/* Constants & types                                                  */
/* ------------------------------------------------------------------ */

const APPOINTMENTS_HREF = "/reception/appointments";
const FRONT_DESK_HREF = "/reception/dashboard";
const ALL = "ALL";
const PAGE_SIZE = 10;
const TOAST_MS = 6000;
const TOAST_ACTION_MS = 12_000;
const MAX_TOASTS = 3;
const REFETCH_AFTER_MS = 30_000;
const BOOKING_DAYS_AHEAD = 60;
const TIME_COL_PX = 88;
const DOCTOR_COL_MIN_PX = 260;

type ViewMode = "timeline" | "list";
type StatusFilter =
    | typeof ALL
    | "SCHEDULED"
    | "WAITING"
    | "IN_PROGRESS"
    | "COMPLETED"
    | "CANCELLED"
    | "NO_SHOW"
    | "PRE_AUTH";
type ToastKind = "success" | "error" | "info";
type ToastItem = {
    id: number;
    kind: ToastKind;
    message: string;
    action?: { label: string; onClick: () => void };
};
type Prefill = { doctorId?: string; clinicId?: string; date?: string; startMinute?: number };
type ModalState =
    | { kind: "book"; prefill: Prefill }
    | { kind: "reschedule"; item: ScheduleAppointment };
type ConfirmTarget = { item: ScheduleAppointment; next: "CANCELLED" | "NO_SHOW" };
type MenuState = { item: ScheduleAppointment; anchor: HTMLElement };

/* ------------------------------------------------------------------ */
/* Messages (EN / AR)                                                 */
/* ------------------------------------------------------------------ */

const en = {
    pageTitle: "Clinic Appointments & Shift Schedule",
    breadcrumbRoot: "Reception",
    breadcrumbPage: "Appointments",
    subtitle: "Doctor shifts, bookings and insurance coverage for the day",
    bookAppointment: "Book Appointment",
    today: "Today",
    prevDay: "Previous day",
    nextDay: "Next day",
    backToToday: "Back to today",
    pickDate: "Pick a date",
    allClinics: "All Clinics",
    allDoctors: "All Doctors",
    allStatuses: "All Statuses",
    viewTimeline: "Doctor Timeline",
    viewList: "List View",
    searchPlaceholder: "Search patient, ID, phone, file no…",
    resetFilters: "Reset filters",
    refresh: "Refresh",
    shift: "Shift",
    noShift: "No shift today",
    fee: "Fee",
    sar: "SAR",
    offShift: "Off-Shift",
    availableSlot: "Available Slot",
    slotPassed: "Passed",
    bookedMuted: "Booked",
    legendCheckedIn: "Checked in",
    legendScheduled: "Scheduled",
    legendInClinic: "In Clinic",
    legendNphies: "NPHIES Pending",
    legendOffShift: "Off Shift",
    pillTotal: "Total",
    emptyTimelineTitle: "No doctor shifts or appointments",
    emptyTimelineBody: "There is nothing scheduled for this day with the current filters.",
    emptyListTitle: "No appointments found",
    emptyListBody: "Try another day or reset the filters.",
    loadFailed: "The schedule could not be loaded.",
    retry: "Try again",
    colTime: "Time",
    colPatient: "Patient & ID",
    colDoctor: "Doctor & Clinic",
    colCoverage: "Coverage / Billing",
    colStatus: "Status",
    colActions: "Actions",
    showing: "Showing {from}–{to} of {total}",
    prevPage: "Previous",
    nextPage: "Next",
    cash: "Cash",
    covEligible: "Eligible",
    covPreAuth: "Pre-Auth Pending",
    covNotVerified: "Not verified",
    covExcluded: "Not covered",
    vatPill: "{rate}% VAT",
    paid: "Paid",
    statusLabels: {
        SCHEDULED: "Scheduled",
        CONFIRMED: "Confirmed",
        WAITING: "Checked in",
        IN_PROGRESS: "In Clinic",
        COMPLETED: "Completed",
        CANCELLED: "Cancelled",
        NO_SHOW: "No-show",
    },
    statusFilterLabels: {
        SCHEDULED: "Scheduled",
        WAITING: "Checked in",
        IN_PROGRESS: "In Clinic",
        COMPLETED: "Completed",
        CANCELLED: "Cancelled",
        NO_SHOW: "No-show",
        PRE_AUTH: "NPHIES Pending",
    },
    visitTypeLabels: { NEW_CONSULTATION: "New Consultation", FOLLOW_UP: "Follow-up" },
    menuCheckIn: "Check in & pay (Front Desk)",
    menuConfirm: "Confirm appointment",
    menuInClinic: "Mark In Clinic",
    menuComplete: "Complete visit",
    menuReschedule: "Reschedule",
    menuCancel: "Cancel appointment",
    menuNoShow: "Mark as no-show",
    menuPayFirst: "Payment is required before the patient can enter the clinic.",
    menuNoActions: "No actions available for this visit.",
    cancelTitle: "Cancel this appointment?",
    cancelBody: "The slot will be released for other patients.",
    noShowTitle: "Mark as no-show?",
    noShowBody: "The patient did not arrive. The slot will be released.",
    keep: "Keep appointment",
    confirmCancel: "Cancel appointment",
    confirmNoShow: "Mark no-show",
    working: "Working…",
    toastBooked: "Appointment booked for {patient} at {time}.",
    toastRescheduled: "Appointment moved to {time}.",
    toastStatus: "Status updated: {status}.",
    toastViewDay: "View day",
    modalTitle: "Book New Appointment",
    rescheduleTitle: "Reschedule Appointment",
    selectPatient: "Select Patient",
    patientSearchPlaceholder: "Search National ID, Iqama, Phone, or Patient…",
    searchHint: "Type at least 2 characters to search.",
    searching: "Searching…",
    noPatients: "No registered patient matches your search.",
    changePatient: "Change patient",
    fileNo: "File",
    idLabel: "ID",
    clinicDoctor: "Clinic & Doctor",
    clinic: "Clinic",
    doctor: "Doctor",
    selectClinic: "Select clinic",
    selectDoctor: "Select doctor",
    noDoctors: "No doctors in this clinic",
    consultationFee: "Consultation Fee",
    feeMissing: "This doctor has no consultation fee configured.",
    dateSlots: "Date & Available Shift Slots",
    slotsLoading: "Loading available slots…",
    slotsNone: "No free slots for this doctor on the selected date.",
    slotsPickDoctor: "Select a doctor to see the available slots.",
    visitType: "Visit Type",
    billingTitle: "Estimated Billing & ZATCA Breakdown",
    rowFee: "Consultation Fee:",
    rowInsurance: "Insurance Share",
    rowVat: "VAT",
    rowPayable: "Estimated Patient Payable at Check-In:",
    vatSaudi: "0% Saudi",
    vatZatca: "15% ZATCA",
    saudiExempt: "Saudi (0% VAT Exempt)",
    residentVat: "Resident (15% VAT)",
    pickPatientHint: "Select a patient and a doctor to calculate coverage and VAT.",
    verifyNphies: "Verify with NPHIES",
    verifying: "Verifying…",
    liveOk: "NPHIES confirmed the coverage · ref {ref}",
    liveFailed: "NPHIES could not be reached. The estimate uses the center's contract.",
    liveInfo: "NPHIES check · ref {ref}",
    coPayPct: "{value}% Co-pay",
    coPayFixed: "{value} SAR Co-pay",
    nphiesEligible: "NPHIES Eligible",
    nphiesPreAuth: "Pre-Auth Pending",
    nphiesNotVerified: "Not verified yet",
    nphiesNotCovered: "Not covered here",
    billedCash: "Billed as cash",
    cashPatient: "Cash patient",
    cancel: "Cancel",
    confirmBooking: "Confirm Appointment",
    saveNewTime: "Save New Time",
    saving: "Saving…",
    close: "Close",
    reasons: {
        NO_INSURANCE: "Cash patient: no insurance on file.",
        PROVIDER_INACTIVE: "The insurance company is not active at this center. Billed as cash.",
        CONTRACT_EXPIRED: "The payer contract has lapsed. Billed as cash.",
        POLICY_MISSING: "No insurance class is linked to this patient. Billed as cash.",
        POLICY_INACTIVE: "This insurance class is not accepted at the center. Billed as cash.",
        RULES_NOT_CONFIGURED: "The co-pay rules of this class are not reviewed yet. Billed as cash.",
        CLINIC_EXCLUDED: "This clinic is excluded from the patient's insurance class. Billed as cash.",
        MISSING_MEMBER_ID: "The insurance member ID is missing. Billed as cash.",
        BENEFIT_ENDED: "The patient's NPHIES benefit period has ended. Billed as cash.",
        NPHIES_NOT_COVERED: "Active in NPHIES but not contracted at this center. Billed as cash.",
        NPHIES_NO_ACTIVE: "No active insurance was found in NPHIES. Billed as cash.",
        NPHIES_INELIGIBLE: "NPHIES did not confirm eligibility. Billed as cash.",
        NPHIES_PENDING: "NPHIES eligibility is still under review. Billed as cash until approved.",
        NOT_VERIFIED: "Eligibility has not been verified yet. It is re-checked live at check-in.",
        PRE_APPROVAL_REQUIRED: "This class requires pre-approval for consultations.",
    },
    codes: {
        UNAUTHORIZED: "Your session has expired. Sign in and try again.",
        INVALID_PATIENT: "Select a patient.",
        INVALID_DOCTOR: "Select a valid doctor.",
        INVALID_SLOT: "Select a time slot.",
        INVALID_DATE: "Select a valid date.",
        INVALID_APPOINTMENT: "The selected appointment is invalid.",
        INVALID_STATUS: "The requested status is invalid.",
        SLOT_UNAVAILABLE: "The selected slot is no longer available.",
        SLOT_IN_PAST: "The selected slot is in the past.",
        SLOT_TAKEN: "This slot was just taken. Pick another time.",
        PATIENT_BUSY: "This patient already has an appointment at this time.",
        PATIENT_NOT_FOUND: "The selected patient was not found.",
        DOCTOR_NOT_AVAILABLE: "The selected doctor is not available.",
        CLINIC_NOT_AVAILABLE: "The selected clinic is inactive.",
        RECORD_NOT_FOUND: "The record could not be found. Refresh and try again.",
        LOCKED: "This appointment is locked and cannot be changed.",
        INVALID_TRANSITION: "This status change is not allowed for the current visit state.",
        CLINICAL_ROLE_REQUIRED: "Only the doctor or an administrator can complete a consultation.",
        PAYMENT_REQUIRED: "Payment and a ZATCA invoice are required first. Use Check in & pay at the Front Desk.",
        CONFLICT: "This visit was just updated by someone else. The schedule has been refreshed.",
        NOT_RESCHEDULABLE: "Only scheduled or confirmed visits can be rescheduled.",
        NPHIES_CONFIGURATION: "NPHIES is not configured correctly for this center. Contact your administrator.",
        NO_COVERAGE: "This is a cash patient. There is no insurance coverage to verify.",
        DATABASE_ERROR: "The operation could not be completed. Please try again.",
        DUPLICATE_RECORD: "This record already exists.",
        INVALID_RELATION: "A selected patient, doctor or clinic is no longer available.",
    },
    failed: "The operation could not be completed. Please try again.",
};

const ar: typeof en = {
    pageTitle: "مواعيد العيادات وجدول الدوام",
    breadcrumbRoot: "الاستقبال",
    breadcrumbPage: "المواعيد",
    subtitle: "دوام الأطباء والحجوزات والتغطية التأمينية لليوم",
    bookAppointment: "حجز موعد",
    today: "اليوم",
    prevDay: "اليوم السابق",
    nextDay: "اليوم التالي",
    backToToday: "العودة إلى اليوم",
    pickDate: "اختر تاريخاً",
    allClinics: "كل العيادات",
    allDoctors: "كل الأطباء",
    allStatuses: "كل الحالات",
    viewTimeline: "جدول الأطباء",
    viewList: "عرض القائمة",
    searchPlaceholder: "ابحث بالمريض أو الهوية أو الجوال أو رقم الملف…",
    resetFilters: "إعادة ضبط الفلاتر",
    refresh: "تحديث",
    shift: "الدوام",
    noShift: "لا يوجد دوام اليوم",
    fee: "الكشفية",
    sar: "ر.س",
    offShift: "خارج الدوام",
    availableSlot: "موعد متاح",
    slotPassed: "انقضى",
    bookedMuted: "محجوز",
    legendCheckedIn: "تم الوصول",
    legendScheduled: "مجدول",
    legendInClinic: "داخل العيادة",
    legendNphies: "نفيس قيد المراجعة",
    legendOffShift: "خارج الدوام",
    pillTotal: "الإجمالي",
    emptyTimelineTitle: "لا توجد شفتات أو مواعيد",
    emptyTimelineBody: "لا يوجد شيء مجدول لهذا اليوم مع الفلاتر الحالية.",
    emptyListTitle: "لا توجد مواعيد",
    emptyListBody: "جرّب يوماً آخر أو أعد ضبط الفلاتر.",
    loadFailed: "تعذّر تحميل الجدول.",
    retry: "إعادة المحاولة",
    colTime: "الوقت",
    colPatient: "المريض والهوية",
    colDoctor: "الطبيب والعيادة",
    colCoverage: "التغطية / الفوترة",
    colStatus: "الحالة",
    colActions: "الإجراءات",
    showing: "عرض {from}–{to} من {total}",
    prevPage: "السابق",
    nextPage: "التالي",
    cash: "نقدي",
    covEligible: "مؤهل",
    covPreAuth: "موافقة مسبقة معلّقة",
    covNotVerified: "لم يُتحقق",
    covExcluded: "غير مغطى",
    vatPill: "ضريبة {rate}%",
    paid: "مدفوع",
    statusLabels: {
        SCHEDULED: "مجدول",
        CONFIRMED: "مؤكد",
        WAITING: "تم الوصول",
        IN_PROGRESS: "داخل العيادة",
        COMPLETED: "مكتمل",
        CANCELLED: "ملغى",
        NO_SHOW: "لم يحضر",
    },
    statusFilterLabels: {
        SCHEDULED: "مجدول",
        WAITING: "تم الوصول",
        IN_PROGRESS: "داخل العيادة",
        COMPLETED: "مكتمل",
        CANCELLED: "ملغى",
        NO_SHOW: "لم يحضر",
        PRE_AUTH: "نفيس قيد المراجعة",
    },
    visitTypeLabels: { NEW_CONSULTATION: "كشف جديد", FOLLOW_UP: "مراجعة" },
    menuCheckIn: "تسجيل الوصول والدفع (الاستقبال)",
    menuConfirm: "تأكيد الموعد",
    menuInClinic: "إدخال إلى العيادة",
    menuComplete: "إنهاء الزيارة",
    menuReschedule: "إعادة جدولة",
    menuCancel: "إلغاء الموعد",
    menuNoShow: "تسجيل عدم الحضور",
    menuPayFirst: "يلزم الدفع قبل إدخال المريض إلى العيادة.",
    menuNoActions: "لا توجد إجراءات متاحة لهذه الزيارة.",
    cancelTitle: "إلغاء هذا الموعد؟",
    cancelBody: "سيتم تحرير الموعد لمرضى آخرين.",
    noShowTitle: "تسجيل عدم الحضور؟",
    noShowBody: "لم يحضر المريض. سيتم تحرير الموعد.",
    keep: "الإبقاء على الموعد",
    confirmCancel: "إلغاء الموعد",
    confirmNoShow: "تسجيل عدم الحضور",
    working: "جارٍ التنفيذ…",
    toastBooked: "تم حجز موعد {patient} الساعة {time}.",
    toastRescheduled: "تم نقل الموعد إلى {time}.",
    toastStatus: "تم تحديث الحالة: {status}.",
    toastViewDay: "عرض اليوم",
    modalTitle: "حجز موعد جديد",
    rescheduleTitle: "إعادة جدولة الموعد",
    selectPatient: "اختيار المريض",
    patientSearchPlaceholder: "ابحث بالهوية الوطنية أو الإقامة أو الجوال أو اسم المريض…",
    searchHint: "اكتب حرفين على الأقل للبحث.",
    searching: "جارٍ البحث…",
    noPatients: "لا يوجد مريض مسجّل يطابق بحثك.",
    changePatient: "تغيير المريض",
    fileNo: "الملف",
    idLabel: "الهوية",
    clinicDoctor: "العيادة والطبيب",
    clinic: "العيادة",
    doctor: "الطبيب",
    selectClinic: "اختر العيادة",
    selectDoctor: "اختر الطبيب",
    noDoctors: "لا يوجد أطباء في هذه العيادة",
    consultationFee: "سعر الكشفية",
    feeMissing: "لم يتم ضبط سعر الكشفية لهذا الطبيب.",
    dateSlots: "التاريخ والمواعيد المتاحة",
    slotsLoading: "جارٍ تحميل المواعيد المتاحة…",
    slotsNone: "لا توجد مواعيد شاغرة لهذا الطبيب في التاريخ المحدد.",
    slotsPickDoctor: "اختر طبيباً لعرض المواعيد المتاحة.",
    visitType: "نوع الزيارة",
    billingTitle: "التقدير المالي وتفاصيل ضريبة الزكاة",
    rowFee: "سعر الكشفية:",
    rowInsurance: "حصة التأمين",
    rowVat: "ضريبة القيمة المضافة",
    rowPayable: "المبلغ التقديري على المريض عند الوصول:",
    vatSaudi: "0% سعودي",
    vatZatca: "15% الزكاة",
    saudiExempt: "سعودي (معفى من الضريبة 0%)",
    residentVat: "مقيم (ضريبة 15%)",
    pickPatientHint: "اختر مريضاً وطبيباً لاحتساب التغطية والضريبة.",
    verifyNphies: "تحقق عبر نفيس",
    verifying: "جارٍ التحقق…",
    liveOk: "أكدت نفيس التغطية · مرجع {ref}",
    liveFailed: "تعذّر الوصول إلى نفيس. التقدير مبني على عقد المركز.",
    liveInfo: "فحص نفيس · مرجع {ref}",
    coPayPct: "مشاركة {value}%",
    coPayFixed: "مشاركة {value} ر.س",
    nphiesEligible: "مؤهل في نفيس",
    nphiesPreAuth: "موافقة مسبقة معلّقة",
    nphiesNotVerified: "لم يُتحقق بعد",
    nphiesNotCovered: "غير مغطى هنا",
    billedCash: "يُحاسب نقداً",
    cashPatient: "مريض نقدي",
    cancel: "إلغاء",
    confirmBooking: "تأكيد الموعد",
    saveNewTime: "حفظ الوقت الجديد",
    saving: "جارٍ الحفظ…",
    close: "إغلاق",
    reasons: {
        NO_INSURANCE: "مريض نقدي: لا يوجد تأمين مسجّل.",
        PROVIDER_INACTIVE: "شركة التأمين غير فعّالة في المركز. يُحاسب نقداً.",
        CONTRACT_EXPIRED: "انتهى عقد شركة التأمين. يُحاسب نقداً.",
        POLICY_MISSING: "لا توجد فئة تأمين مرتبطة بالمريض. يُحاسب نقداً.",
        POLICY_INACTIVE: "فئة التأمين هذه غير مقبولة في المركز. يُحاسب نقداً.",
        RULES_NOT_CONFIGURED: "لم تُراجع قواعد المشاركة لهذه الفئة بعد. يُحاسب نقداً.",
        CLINIC_EXCLUDED: "هذه العيادة مستثناة من فئة تأمين المريض. يُحاسب نقداً.",
        MISSING_MEMBER_ID: "رقم عضوية التأمين غير مسجّل. يُحاسب نقداً.",
        BENEFIT_ENDED: "انتهت فترة منافع المريض في نفيس. يُحاسب نقداً.",
        NPHIES_NOT_COVERED: "التأمين فعّال في نفيس لكنه غير متعاقد عليه في المركز. يُحاسب نقداً.",
        NPHIES_NO_ACTIVE: "لا يوجد تأمين فعّال في نفيس. يُحاسب نقداً.",
        NPHIES_INELIGIBLE: "لم تؤكد نفيس الأهلية. يُحاسب نقداً.",
        NPHIES_PENDING: "أهلية نفيس ما زالت قيد المراجعة. يُحاسب نقداً حتى الموافقة.",
        NOT_VERIFIED: "لم يتم التحقق من الأهلية بعد، وسيُعاد فحصها مباشرة عند تسجيل الوصول.",
        PRE_APPROVAL_REQUIRED: "هذه الفئة تتطلب موافقة مسبقة على الكشفيات.",
    },
    codes: {
        UNAUTHORIZED: "انتهت جلستك. سجّل الدخول وحاول مرة أخرى.",
        INVALID_PATIENT: "اختر مريضاً.",
        INVALID_DOCTOR: "اختر طبيباً صالحاً.",
        INVALID_SLOT: "اختر وقتاً للموعد.",
        INVALID_DATE: "اختر تاريخاً صالحاً.",
        INVALID_APPOINTMENT: "الموعد المحدد غير صالح.",
        INVALID_STATUS: "الحالة المطلوبة غير صالحة.",
        SLOT_UNAVAILABLE: "الموعد المحدد لم يعد متاحاً.",
        SLOT_IN_PAST: "الموعد المحدد في الماضي.",
        SLOT_TAKEN: "تم حجز هذا الموعد للتو. اختر وقتاً آخر.",
        PATIENT_BUSY: "لدى المريض موعد آخر في نفس الوقت.",
        PATIENT_NOT_FOUND: "لم يتم العثور على المريض المحدد.",
        DOCTOR_NOT_AVAILABLE: "الطبيب المحدد غير متاح.",
        CLINIC_NOT_AVAILABLE: "العيادة المحددة غير فعّالة.",
        RECORD_NOT_FOUND: "تعذّر العثور على السجل. حدّث الصفحة وحاول مرة أخرى.",
        LOCKED: "هذا الموعد مقفل ولا يمكن تعديله.",
        INVALID_TRANSITION: "لا يُسمح بهذا التغيير في حالة الزيارة الحالية.",
        CLINICAL_ROLE_REQUIRED: "فقط الطبيب أو المدير يمكنه إنهاء الاستشارة.",
        PAYMENT_REQUIRED: "يلزم الدفع وإصدار فاتورة زاتكا أولاً. استخدم تسجيل الوصول والدفع من الاستقبال.",
        CONFLICT: "تم تحديث هذه الزيارة للتو من قبل شخص آخر. تم تحديث الجدول.",
        NOT_RESCHEDULABLE: "يمكن إعادة جدولة الزيارات المجدولة أو المؤكدة فقط.",
        NPHIES_CONFIGURATION: "إعدادات نفيس غير صحيحة لهذا المركز. تواصل مع المسؤول.",
        NO_COVERAGE: "هذا مريض نقدي. لا توجد تغطية تأمينية للتحقق منها.",
        DATABASE_ERROR: "تعذّر إكمال العملية. حاول مرة أخرى.",
        DUPLICATE_RECORD: "هذا السجل موجود مسبقاً.",
        INVALID_RELATION: "المريض أو الطبيب أو العيادة المحددة لم تعد متاحة.",
    },
    failed: "تعذّر إكمال العملية. حاول مرة أخرى.",
};

const messages = { en, ar } as const;
type Messages = typeof en;

/* ------------------------------------------------------------------ */
/* Styles                                                             */
/* ------------------------------------------------------------------ */

const cardSurface =
    "rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900/60";
const baseInput =
    "h-11 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/60 px-3 text-sm text-slate-900 dark:text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 disabled:cursor-not-allowed disabled:opacity-50";
const tealButton =
    "inline-flex items-center justify-center gap-2 rounded-lg bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-slate-950 disabled:cursor-not-allowed disabled:opacity-50";
const outlineButton =
    "inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 text-sm font-semibold text-slate-900 dark:text-slate-100 transition hover:border-teal-500 hover:text-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-slate-950 disabled:cursor-not-allowed disabled:opacity-50";
const dangerButton =
    "inline-flex items-center justify-center gap-2 rounded-lg bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-slate-950 disabled:cursor-not-allowed disabled:opacity-50";
const selectTriggerClass =
    "flex h-11 w-full items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-start text-sm text-slate-900 outline-none transition-colors duration-150 hover:border-teal-500/60 focus-visible:border-teal-500 focus-visible:ring-2 focus-visible:ring-teal-500/20 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-100";
const selectTriggerOpenClass = "!border-teal-500 ring-2 ring-teal-500/20";
const selectPanelClass =
    "z-[160] overflow-y-auto rounded-xl border border-teal-500 bg-white p-1.5 text-sm shadow-2xl shadow-black/40 dark:bg-slate-950";
const selectOptionClass =
    "flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-start text-slate-800 transition-colors duration-150 dark:text-slate-200";

const backdropMotion = {
    initial: { opacity: 0 },
    animate: { opacity: 1 },
    exit: { opacity: 0 },
    transition: { duration: 0.2, ease: "easeOut" },
} as const;

const panelMotion = {
    initial: { opacity: 0, scale: 0.96, y: 16 },
    animate: { opacity: 1, scale: 1, y: 0 },
    exit: { opacity: 0, scale: 0.97, y: 10 },
    transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] },
} as const;

type StatusStyle = { card: string; pill: string; dot: string };

const STATUS_STYLES: Record<AppointmentStatus, StatusStyle> = {
    SCHEDULED: {
        card: "border-blue-200 border-s-blue-500 bg-blue-50 dark:border-blue-500/25 dark:border-s-blue-500 dark:bg-blue-950/60",
        pill: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
        dot: "bg-blue-500",
    },
    CONFIRMED: {
        card: "border-blue-200 border-s-blue-500 bg-blue-50 dark:border-blue-500/25 dark:border-s-blue-500 dark:bg-blue-950/60",
        pill: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
        dot: "bg-blue-500",
    },
    WAITING: {
        card: "border-teal-200 border-s-teal-500 bg-teal-50 dark:border-teal-500/25 dark:border-s-teal-500 dark:bg-teal-950/50",
        pill: "bg-teal-500/15 text-teal-700 dark:text-teal-300",
        dot: "bg-teal-500",
    },
    IN_PROGRESS: {
        card: "border-violet-200 border-s-violet-500 bg-violet-50 dark:border-violet-500/25 dark:border-s-violet-500 dark:bg-violet-950/50",
        pill: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
        dot: "bg-violet-500",
    },
    COMPLETED: {
        card: "border-slate-200 border-s-slate-400 bg-slate-100 dark:border-slate-700 dark:border-s-slate-500 dark:bg-slate-800/60",
        pill: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
        dot: "bg-slate-400",
    },
    CANCELLED: {
        card: "border-rose-200 border-s-rose-400 bg-rose-50 opacity-80 dark:border-rose-500/20 dark:border-s-rose-500 dark:bg-rose-950/30",
        pill: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
        dot: "bg-rose-500",
    },
    NO_SHOW: {
        card: "border-rose-200 border-s-rose-400 bg-rose-50 opacity-80 dark:border-rose-500/20 dark:border-s-rose-500 dark:bg-rose-950/30",
        pill: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
        dot: "bg-rose-500",
    },
};

const PRE_AUTH_CARD =
    "border-amber-200 border-s-amber-500 bg-amber-50 dark:border-amber-500/25 dark:border-s-amber-500 dark:bg-amber-950/40";

const INACTIVE: AppointmentStatus[] = ["CANCELLED", "NO_SHOW"];

function isInactive(status: AppointmentStatus): boolean {
    return INACTIVE.includes(status);
}

/* ------------------------------------------------------------------ */
/* Pure helpers                                                       */
/* ------------------------------------------------------------------ */

function fill(template: string, values: Record<string, string | number>): string {
    return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}

function intlTag(locale: Locale): string {
    return locale === "ar" ? "ar-SA-u-ca-gregory-nu-latn" : "en-US";
}

function formatMinute(minute: number, locale: Locale): string {
    return new Intl.DateTimeFormat(intlTag(locale), {
        timeZone: "UTC",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
    }).format(new Date(Date.UTC(1970, 0, 1, 0, minute)));
}

function formatMoney(value: number, locale: Locale): string {
    return new Intl.NumberFormat(intlTag(locale), {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    }).format(value);
}

function ymdToDate(date: string): Date {
    const [y, m, d] = date.split("-").map(Number);

    return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

function addDays(date: string, days: number): string {
    const base = ymdToDate(date);

    return new Date(
        Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + days),
    )
        .toISOString()
        .slice(0, 10);
}

function formatDayLabel(date: string, today: string, locale: Locale, t: Messages): string {
    const base = new Intl.DateTimeFormat(intlTag(locale), {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
        year: "numeric",
    }).format(ymdToDate(date));

    if (date === today) return `${t.today}, ${base}`;

    const weekday = new Intl.DateTimeFormat(intlTag(locale), {
        timeZone: "UTC",
        weekday: "short",
    }).format(ymdToDate(date));

    return `${weekday}, ${base}`;
}

function zonedNow(timeZone: string): { date: string; minute: number } {
    try {
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone,
            hourCycle: "h23",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
        }).formatToParts(new Date());
        const read = (type: Intl.DateTimeFormatPartTypes): string =>
            parts.find((part) => part.type === type)?.value ?? "0";

        return {
            date: `${read("year")}-${read("month")}-${read("day")}`,
            minute: (Number(read("hour")) % 24) * 60 + Number(read("minute")),
        };
    } catch {
        return { date: "", minute: 0 };
    }
}

function errorText(t: Messages, code: string | undefined, fallback: string | undefined): string {
    if (code !== undefined && Object.prototype.hasOwnProperty.call(t.codes, code)) {
        return t.codes[code as keyof Messages["codes"]];
    }

    return fallback ?? t.failed;
}

function displayDoctor(name: string, locale: Locale): string {
    if (/^(dr\.?|د\.?)\s/i.test(name)) return name;

    return locale === "ar" ? `د. ${name}` : `Dr. ${name}`;
}

function nameOf(entity: { fullNameEn: string; fullNameAr: string }, locale: Locale): string {
    return locale === "ar" ? entity.fullNameAr || entity.fullNameEn : entity.fullNameEn || entity.fullNameAr;
}

function copayText(
    copay: PatientCoverageInfo["copay"] | BookingQuote["copay"],
    locale: Locale,
    t: Messages,
): string | null {
    if (!copay) return null;

    const value = Number.isInteger(copay.value) ? String(copay.value) : formatMoney(copay.value, locale);

    return copay.type === "PERCENTAGE"
        ? fill(t.coPayPct, { value })
        : fill(t.coPayFixed, { value });
}

function coveragePill(
    patient: PatientSummary,
    t: Messages,
): { label: string; className: string } {
    const coverage = patient.coverage.coverage;

    switch (coverage) {
        case "ELIGIBLE":
            return {
                label: t.covEligible,
                className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
            };
        case "PRE_AUTH_PENDING":
            return {
                label: t.covPreAuth,
                className: "bg-amber-500/20 text-amber-700 dark:text-amber-300",
            };
        case "NOT_VERIFIED":
            return {
                label: t.covNotVerified,
                className: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
            };
        case "EXCLUDED":
            return {
                label: t.covExcluded,
                className: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
            };
        default:
            return {
                label: fill(t.vatPill, { rate: patient.vatRate }),
                className: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
            };
    }
}

function payerLabel(patient: PatientSummary, locale: Locale, t: Messages): string {
    const cov = patient.coverage;

    if (cov.billingMode !== "INSURED") return t.cash;

    return (locale === "ar" ? cov.payerNameAr : cov.payerNameEn) ?? cov.payerNameEn ?? t.cash;
}

function cardClassOf(item: ScheduleAppointment): string {
    if (
        item.patient.coverage.coverage === "PRE_AUTH_PENDING" &&
        (item.status === "SCHEDULED" || item.status === "CONFIRMED")
    ) {
        return PRE_AUTH_CARD;
    }

    return STATUS_STYLES[item.status].card;
}

function matchesStatus(item: ScheduleAppointment, filter: StatusFilter): boolean {
    switch (filter) {
        case ALL:
            return true;
        case "SCHEDULED":
            return item.status === "SCHEDULED" || item.status === "CONFIRMED";
        case "PRE_AUTH":
            return item.patient.coverage.coverage === "PRE_AUTH_PENDING" && !isInactive(item.status);
        default:
            return item.status === filter;
    }
}

function matchesQuery(item: ScheduleAppointment, query: string): boolean {
    const term = query.trim().toLowerCase();

    if (term === "") return true;

    const p = item.patient;

    return [p.fullNameEn, p.fullNameAr, p.fileNumber, p.phone ?? "", p.nationalIdMasked].some(
        (value) => value.toLowerCase().includes(term),
    );
}

/* ------------------------------------------------------------------ */
/* Timeline grid model                                                */
/* ------------------------------------------------------------------ */

interface GridBlock {
    kind: "slot" | "off";
    startRow: number;
    span: number;
    minute: number;
    shift: ScheduleShiftWindow | null;
    appts: ScheduleAppointment[];
}

interface GridColumn {
    doctor: ScheduleDoctor;
    blocks: GridBlock[];
}

interface GridModel {
    rangeStart: number;
    step: number;
    rows: number;
    labelEveryRows: number;
    rowPx: number;
    columns: GridColumn[];
}

function gcd(a: number, b: number): number {
    return b === 0 ? a : gcd(b, a % b);
}

function slotStartAt(doctor: ScheduleDoctor, minute: number): ScheduleShiftWindow | null {
    return (
        doctor.shifts.find(
            (shift) =>
                minute >= shift.startMinute &&
                minute + shift.slotDurationMinutes <= shift.endMinute &&
                (minute - shift.startMinute) % shift.slotDurationMinutes === 0,
        ) ?? null
    );
}

function buildGrid(doctors: ScheduleDoctor[], appointments: ScheduleAppointment[]): GridModel | null {
    const shifts = doctors.flatMap((doctor) => doctor.shifts);
    const apptMinutes = appointments.map((item) => item.startMinute);

    if (shifts.length === 0 && apptMinutes.length === 0) return null;

    const durations = shifts.map((shift) => shift.slotDurationMinutes).filter((value) => value > 0);
    const minDur = durations.length > 0 ? Math.min(...durations) : 30;
    let step = minDur;

    for (const shift of shifts) {
        step = gcd(step, shift.startMinute);
        step = gcd(step, shift.endMinute);
        step = gcd(step, shift.slotDurationMinutes);
    }

    step = Math.max(5, step);

    const lows = [...shifts.map((shift) => shift.startMinute), ...apptMinutes];
    const highs = [...shifts.map((shift) => shift.endMinute), ...apptMinutes.map((m) => m + step)];
    const rangeStart = Math.floor(Math.min(...lows) / step) * step;
    const rangeEnd = Math.ceil(Math.max(...highs) / step) * step;
    const rows = Math.max(1, Math.round((rangeEnd - rangeStart) / step));
    const rowPx = Math.max(22, Math.round((76 * step) / minDur));

    const columns: GridColumn[] = doctors.map((doctor) => {
        const blocks: GridBlock[] = [];
        let row = 0;

        while (row < rows) {
            const minute = rangeStart + row * step;
            const shift = slotStartAt(doctor, minute);

            if (shift) {
                const span = Math.min(rows - row, Math.max(1, Math.round(shift.slotDurationMinutes / step)));

                blocks.push({ kind: "slot", startRow: row, span, minute, shift, appts: [] });
                row += span;
                continue;
            }

            let end = row + 1;

            while (end < rows && !slotStartAt(doctor, rangeStart + end * step)) end++;

            blocks.push({ kind: "off", startRow: row, span: end - row, minute, shift: null, appts: [] });
            row = end;
        }

        for (const item of appointments) {
            if (item.doctorId !== doctor.id) continue;

            const target = Math.min(
                rows - 1,
                Math.max(0, Math.floor((item.startMinute - rangeStart) / step)),
            );
            const block = blocks.find(
                (candidate) => target >= candidate.startRow && target < candidate.startRow + candidate.span,
            );

            block?.appts.push(item);
        }

        return { doctor, blocks };
    });

    return {
        rangeStart,
        step,
        rows,
        labelEveryRows: Math.max(1, Math.round(minDur / step)),
        rowPx,
        columns,
    };
}

/* ------------------------------------------------------------------ */
/* SelectBox (custom listbox)                                         */
/* ------------------------------------------------------------------ */

interface SelectOption {
    value: string;
    label: string;
    disabled?: boolean;
}

interface SelectPlacement {
    top: number;
    left: number;
    width: number;
    maxHeight: number;
    rtl: boolean;
}

const SELECT_MAX_HEIGHT = 288;
const SELECT_GAP = 6;
const SELECT_MARGIN = 8;

/**
 * Dark slate-950 panel with a teal-500 border while open, rounded corners, hover / keyboard
 * highlight, teal highlight + ✓ on the selected option, scrollable overflow, flips above the
 * trigger when needed and follows RTL/LTR. The panel is portalled to <body>.
 */
function SelectBox({
    value,
    onChange,
    options,
    placeholder = "",
    disabled = false,
    ariaLabel,
    icon: Icon,
    className = "",
}: {
    value: string;
    onChange: (value: string) => void;
    options: SelectOption[];
    placeholder?: string;
    disabled?: boolean;
    ariaLabel?: string;
    icon?: typeof UserRound;
    className?: string;
}) {
    const listId = useId();
    const [open, setOpen] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const [placement, setPlacement] = useState<SelectPlacement | null>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);

    const optionId = useCallback((index: number) => `${listId}-opt-${index}`, [listId]);
    const selectedIndex = options.findIndex((option) => option.value === value);
    const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

    const firstEnabled = useCallback(
        (): number => options.findIndex((option) => !option.disabled),
        [options],
    );

    const step = useCallback(
        (from: number, direction: 1 | -1): number => {
            if (options.length === 0) return -1;

            let index = from;

            for (let count = 0; count < options.length; count++) {
                index = (index + direction + options.length) % options.length;

                if (!options[index]?.disabled) return index;
            }

            return from;
        },
        [options],
    );

    const place = useCallback(() => {
        const button = buttonRef.current;

        if (!button) return;

        const rect = button.getBoundingClientRect();
        const rtl = window.getComputedStyle(button).direction === "rtl";
        const desired = Math.min(panelRef.current?.scrollHeight ?? SELECT_MAX_HEIGHT, SELECT_MAX_HEIGHT);
        const spaceBelow = window.innerHeight - rect.bottom - SELECT_MARGIN - SELECT_GAP;
        const spaceAbove = rect.top - SELECT_MARGIN - SELECT_GAP;
        const openUp = spaceBelow < Math.min(desired, 200) && spaceAbove > spaceBelow;
        const maxHeight = Math.max(120, Math.min(SELECT_MAX_HEIGHT, openUp ? spaceAbove : spaceBelow));
        const height = Math.min(desired, maxHeight);
        const top = openUp ? rect.top - SELECT_GAP - height : rect.bottom + SELECT_GAP;

        setPlacement({ top, left: rect.left, width: rect.width, maxHeight, rtl });
    }, []);

    const openList = useCallback(() => {
        if (disabled || options.length === 0) return;

        setActiveIndex(
            selectedIndex >= 0 && !options[selectedIndex]?.disabled ? selectedIndex : firstEnabled(),
        );
        setOpen(true);
    }, [disabled, options, selectedIndex, firstEnabled]);

    const choose = useCallback(
        (option: SelectOption | undefined) => {
            if (!option || option.disabled) return;

            onChange(option.value);
            setOpen(false);
            buttonRef.current?.focus();
        },
        [onChange],
    );

    useLayoutEffect(() => {
        if (open) place();
    }, [open, place]);

    useEffect(() => {
        if (!open) {
            setPlacement(null);
            return;
        }

        const onPointerDown = (event: MouseEvent | TouchEvent) => {
            const target = event.target as Node;

            if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;

            setOpen(false);
        };
        const onViewport = () => place();

        document.addEventListener("mousedown", onPointerDown);
        document.addEventListener("touchstart", onPointerDown);
        window.addEventListener("resize", onViewport);
        window.addEventListener("scroll", onViewport, true);

        return () => {
            document.removeEventListener("mousedown", onPointerDown);
            document.removeEventListener("touchstart", onPointerDown);
            window.removeEventListener("resize", onViewport);
            window.removeEventListener("scroll", onViewport, true);
        };
    }, [open, place]);

    useEffect(() => {
        if (disabled && open) setOpen(false);
    }, [disabled, open]);

    useEffect(() => {
        if (!open || activeIndex < 0) return;

        document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: "nearest" });
    }, [open, activeIndex, optionId]);

    function handleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
        if (disabled) return;

        switch (event.key) {
            case "ArrowDown":
            case "ArrowUp":
                event.preventDefault();

                if (!open) openList();
                else {
                    setActiveIndex((current) =>
                        current < 0 ? firstEnabled() : step(current, event.key === "ArrowDown" ? 1 : -1),
                    );
                }
                break;
            case "Enter":
            case " ":
                if (open) {
                    event.preventDefault();
                    choose(options[activeIndex]);
                }
                break;
            case "Escape":
                if (open) {
                    // Keep a surrounding modal open: only the list closes.
                    event.preventDefault();
                    event.stopPropagation();
                    setOpen(false);
                }
                break;
            case "Tab":
                if (open) setOpen(false);
                break;
            default:
                break;
        }
    }

    return (
        <span className="relative block">
            {Icon && (
                <Icon className="pointer-events-none absolute start-3 top-1/2 z-10 h-5 w-5 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
            )}

            <button
                ref={buttonRef}
                type="button"
                role="combobox"
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? listId : undefined}
                aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
                aria-label={ariaLabel}
                disabled={disabled}
                onClick={() => (open ? setOpen(false) : openList())}
                onKeyDown={handleKeyDown}
                className={`${selectTriggerClass} ${open ? selectTriggerOpenClass : ""} ${Icon ? "ps-11" : ""
                    } ${className}`}
            >
                <span
                    className={`min-w-0 flex-1 truncate ${selected ? "" : "text-slate-500 dark:text-slate-400"
                        }`}
                >
                    {selected ? selected.label : placeholder}
                </span>
                <ChevronDown
                    className={`h-4 w-4 shrink-0 text-slate-500 transition-transform duration-200 dark:text-slate-400 ${open ? "rotate-180" : ""
                        }`}
                />
            </button>

            {open &&
                placement &&
                typeof document !== "undefined" &&
                createPortal(
                    <div
                        ref={panelRef}
                        id={listId}
                        role="listbox"
                        dir={placement.rtl ? "rtl" : "ltr"}
                        className={selectPanelClass}
                        style={{
                            position: "fixed",
                            top: placement.top,
                            left: placement.left,
                            width: placement.width,
                            maxHeight: placement.maxHeight,
                        }}
                    >
                        {options.map((option, index) => {
                            const isSelected = option.value === value;
                            const isActive = index === activeIndex;

                            return (
                                <div
                                    key={`${option.value}-${index}`}
                                    id={optionId(index)}
                                    role="option"
                                    aria-selected={isSelected}
                                    aria-disabled={option.disabled || undefined}
                                    onMouseEnter={() => !option.disabled && setActiveIndex(index)}
                                    onMouseDown={(event) => event.preventDefault()}
                                    onClick={() => choose(option)}
                                    className={`${selectOptionClass} ${option.disabled
                                        ? "cursor-not-allowed opacity-40"
                                        : "cursor-pointer"
                                        } ${isSelected
                                            ? "bg-teal-500/15 font-semibold text-teal-700 dark:text-teal-300"
                                            : isActive
                                                ? "bg-teal-500/10"
                                                : ""
                                        }`}
                                >
                                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                                    {isSelected && <Check className="h-4 w-4 shrink-0 text-teal-500" />}
                                </div>
                            );
                        })}
                    </div>,
                    document.body,
                )}
        </span>
    );
}

/* ------------------------------------------------------------------ */
/* Small components                                                   */
/* ------------------------------------------------------------------ */

function Skeleton({ className = "" }: { className?: string }) {
    return <div className={`animate-pulse rounded-lg bg-slate-200 dark:bg-slate-800 ${className}`} />;
}

function PillsSkeleton() {
    return (
        <div className="flex flex-wrap gap-2" aria-hidden>
            {Array.from({ length: 6 }).map((_, index) => (
                <Skeleton key={index} className="h-8 w-28 rounded-full" />
            ))}
        </div>
    );
}

function TimelineSkeleton() {
    return (
        <div className={`${cardSurface} overflow-hidden`} aria-busy="true">
            <div className="grid" style={{ gridTemplateColumns: `${TIME_COL_PX}px repeat(3, 1fr)` }}>
                <div className="border-b border-slate-200 p-4 dark:border-slate-800" />
                {[0, 1, 2].map((column) => (
                    <div key={column} className="space-y-2 border-b border-s border-slate-200 p-4 dark:border-slate-800">
                        <Skeleton className="h-5 w-3/4" />
                        <Skeleton className="h-3 w-2/3" />
                    </div>
                ))}
                {Array.from({ length: 8 }).map((_, row) => (
                    <div key={row} className="contents">
                        <div className="flex items-center justify-center border-b border-slate-100 p-3 dark:border-slate-800/60">
                            <Skeleton className="h-4 w-14" />
                        </div>
                        {[0, 1, 2].map((column) => (
                            <div
                                key={column}
                                className="border-b border-s border-slate-100 p-1.5 dark:border-slate-800/60"
                            >
                                <Skeleton className={`h-[64px] w-full ${(row + column) % 3 === 0 ? "opacity-100" : "opacity-50"}`} />
                            </div>
                        ))}
                    </div>
                ))}
            </div>
        </div>
    );
}

function ListSkeleton() {
    return (
        <div className={`${cardSurface} divide-y divide-slate-100 dark:divide-slate-800`} aria-busy="true">
            {Array.from({ length: 6 }).map((_, index) => (
                <div key={index} className="flex items-center gap-4 p-4">
                    <Skeleton className="h-5 w-20" />
                    <div className="flex-1 space-y-2">
                        <Skeleton className="h-4 w-1/3" />
                        <Skeleton className="h-3 w-1/4" />
                    </div>
                    <Skeleton className="hidden h-5 w-28 sm:block" />
                    <Skeleton className="h-6 w-24 rounded-full" />
                </div>
            ))}
        </div>
    );
}

function CoverageBadge({ patient, t }: { patient: PatientSummary; t: Messages }) {
    const pill = coveragePill(patient, t);

    return (
        <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ${pill.className}`}
        >
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            {pill.label}
        </span>
    );
}

function StatusPill({ status, t }: { status: AppointmentStatus; t: Messages }) {
    return (
        <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLES[status].pill}`}
        >
            <span className={`h-1.5 w-1.5 rounded-full ${STATUS_STYLES[status].dot}`} />
            {t.statusLabels[status]}
        </span>
    );
}

function AppointmentCard({
    item,
    locale,
    t,
    busy,
    onOpen,
}: {
    item: ScheduleAppointment;
    locale: Locale;
    t: Messages;
    busy: boolean;
    onOpen: (item: ScheduleAppointment, anchor: HTMLElement) => void;
}) {
    return (
        <button
            type="button"
            onClick={(event) => onOpen(item, event.currentTarget)}
            title={t.statusLabels[item.status]}
            className={`relative flex h-full min-h-[56px] w-full flex-col justify-center gap-0.5 rounded-lg border border-s-4 px-3 py-2 text-start shadow-sm transition hover:brightness-105 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${cardClassOf(item)} ${busy ? "opacity-60" : ""
                }`}
        >
            <span className="flex items-start justify-between gap-2">
                <span
                    className={`min-w-0 truncate text-sm font-semibold text-slate-900 dark:text-slate-50 ${isInactive(item.status) ? "line-through" : ""
                        }`}
                >
                    {nameOf(item.patient, locale)}
                </span>
                <CoverageBadge patient={item.patient} t={t} />
            </span>
            <span className="flex items-center gap-1 truncate text-xs text-slate-600 dark:text-slate-300">
                {formatMinute(item.startMinute, locale)}
                <span aria-hidden>•</span>
                <span className="truncate">{payerLabel(item.patient, locale, t)}</span>
                {busy && <LoaderCircle className="ms-auto h-3.5 w-3.5 animate-spin" />}
            </span>
        </button>
    );
}

function FloatingMenu({
    anchor,
    isRtl,
    onClose,
    children,
}: {
    anchor: HTMLElement;
    isRtl: boolean;
    onClose: () => void;
    children: ReactNode;
}) {
    const panelRef = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

    useLayoutEffect(() => {
        const rect = anchor.getBoundingClientRect();
        const width = 272;
        const height = panelRef.current?.offsetHeight ?? 240;
        let left = isRtl ? rect.right - width : rect.left;

        left = Math.max(8, Math.min(left, window.innerWidth - width - 8));

        const below = rect.bottom + 6;
        const top =
            below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below;

        setPos({ top, left });
    }, [anchor, isRtl]);

    useEffect(() => {
        const onPointerDown = (event: MouseEvent | TouchEvent) => {
            const target = event.target as Node;

            if (panelRef.current?.contains(target) || anchor.contains(target)) return;

            onClose();
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };

        document.addEventListener("mousedown", onPointerDown);
        document.addEventListener("touchstart", onPointerDown);
        document.addEventListener("keydown", onKey);
        window.addEventListener("resize", onClose);
        window.addEventListener("scroll", onClose, true);

        return () => {
            document.removeEventListener("mousedown", onPointerDown);
            document.removeEventListener("touchstart", onPointerDown);
            document.removeEventListener("keydown", onKey);
            window.removeEventListener("resize", onClose);
            window.removeEventListener("scroll", onClose, true);
        };
    }, [anchor, onClose]);

    return createPortal(
        <div
            ref={panelRef}
            role="menu"
            dir={isRtl ? "rtl" : "ltr"}
            style={{
                position: "fixed",
                top: pos?.top ?? -9999,
                left: pos?.left ?? -9999,
                width: 272,
                visibility: pos ? "visible" : "hidden",
            }}
            className="z-[170] overflow-hidden rounded-xl border border-teal-500 bg-white shadow-2xl shadow-black/40 dark:bg-slate-950"
        >
            {children}
        </div>,
        document.body,
    );
}

function MenuItemButton({
    label,
    tone = "default",
    disabled = false,
    onClick,
}: {
    label: string;
    tone?: "default" | "danger";
    disabled?: boolean;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            role="menuitem"
            disabled={disabled}
            onClick={onClick}
            className={`flex w-full items-center rounded-lg px-3 py-2.5 text-start text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${tone === "danger"
                ? "text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
                : "text-slate-800 hover:bg-teal-500/10 dark:text-slate-100"
                }`}
        >
            {label}
        </button>
    );
}

function ModalShell({
    isRtl,
    labelledBy,
    onClose,
    wide = false,
    children,
}: {
    isRtl: boolean;
    labelledBy: string;
    onClose: () => void;
    wide?: boolean;
    children: ReactNode;
}) {
    useEffect(() => {
        const previous = document.body.style.overflow;

        document.body.style.overflow = "hidden";

        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };

        document.addEventListener("keydown", onKey);

        return () => {
            document.body.style.overflow = previous;
            document.removeEventListener("keydown", onKey);
        };
    }, [onClose]);

    if (typeof document === "undefined") return null;

    return createPortal(
        <motion.div
            {...backdropMotion}
            className="fixed inset-0 z-[150] flex items-center justify-center bg-slate-950/70 p-3 sm:p-6"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <motion.div
                {...panelMotion}
                role="dialog"
                aria-modal="true"
                aria-labelledby={labelledBy}
                dir={isRtl ? "rtl" : "ltr"}
                className={`flex max-h-[94vh] w-full flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 ${wide ? "max-w-4xl" : "max-w-md"
                    }`}
            >
                {children}
            </motion.div>
        </motion.div>,
        document.body,
    );
}

/* ------------------------------------------------------------------ */
/* Confirm modal (cancel / no-show)                                   */
/* ------------------------------------------------------------------ */

function ConfirmModal({
    t,
    locale,
    isRtl,
    target,
    busy,
    onConfirm,
    onClose,
}: {
    t: Messages;
    locale: Locale;
    isRtl: boolean;
    target: ConfirmTarget;
    busy: boolean;
    onConfirm: () => void;
    onClose: () => void;
}) {
    const titleId = useId();
    const isCancel = target.next === "CANCELLED";

    return (
        <ModalShell isRtl={isRtl} labelledBy={titleId} onClose={busy ? () => undefined : onClose}>
            <div className="space-y-4 p-6">
                <div className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-500/15 text-rose-500">
                        <CircleAlert className="h-5 w-5" />
                    </span>
                    <div>
                        <h2 id={titleId} className="text-lg font-bold">
                            {isCancel ? t.cancelTitle : t.noShowTitle}
                        </h2>
                        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                            {isCancel ? t.cancelBody : t.noShowBody}
                        </p>
                    </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950/60">
                    <div className="font-semibold">{nameOf(target.item.patient, locale)}</div>
                    <div className="text-slate-500 dark:text-slate-400">
                        {formatMinute(target.item.startMinute, locale)}
                    </div>
                </div>

                <div className="flex justify-end gap-3">
                    <button type="button" onClick={onClose} disabled={busy} className={`${outlineButton} h-11`}>
                        {t.keep}
                    </button>
                    <button type="button" onClick={onConfirm} disabled={busy} className={`${dangerButton} h-11`}>
                        {busy && <LoaderCircle className="h-4 w-4 animate-spin" />}
                        {busy ? t.working : isCancel ? t.confirmCancel : t.confirmNoShow}
                    </button>
                </div>
            </div>
        </ModalShell>
    );
}

/* ------------------------------------------------------------------ */
/* Book New Appointment modal                                         */
/* ------------------------------------------------------------------ */

type SlotsState = {
    status: "idle" | "loading" | "ready" | "error";
    slots: SlotOption[];
    error: string;
};
type QuoteState = { loading: boolean; verifying: boolean; data: BookingQuote | null; error: string };

function BookingModal({
    t,
    locale,
    isRtl,
    snapshot,
    prefill,
    reschedule,
    onClose,
    onDone,
}: {
    t: Messages;
    locale: Locale;
    isRtl: boolean;
    snapshot: ScheduleSnapshot;
    prefill: Prefill;
    reschedule: ScheduleAppointment | null;
    onClose: () => void;
    onDone: (item: ScheduleAppointment, kind: "booked" | "rescheduled") => void;
}) {
    const titleId = useId();
    const tRef = useRef(t);
    const today = snapshot.today;
    const maxDate = addDays(today, BOOKING_DAYS_AHEAD);

    const [query, setQuery] = useState("");
    const [results, setResults] = useState<PatientSummary[]>([]);
    const [searching, setSearching] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);
    const [patient, setPatient] = useState<PatientSummary | null>(reschedule?.patient ?? null);
    const [clinicId, setClinicId] = useState(reschedule?.clinicId ?? prefill.clinicId ?? "");
    const [doctorId, setDoctorId] = useState(reschedule?.doctorId ?? prefill.doctorId ?? "");
    const [date, setDate] = useState(() => {
        const wanted = prefill.date ?? snapshot.date;

        return wanted < today ? today : wanted > maxDate ? maxDate : wanted;
    });
    const [slotKey, setSlotKey] = useState("");
    const [slotsState, setSlotsState] = useState<SlotsState>({ status: "idle", slots: [], error: "" });
    const [visitType, setVisitType] = useState<VisitTypeValue>("NEW_CONSULTATION");
    const [quote, setQuote] = useState<QuoteState>({ loading: false, verifying: false, data: null, error: "" });
    const [submitting, setSubmitting] = useState(false);
    const [formError, setFormError] = useState("");
    const preferredMinute = useRef<number | null>(prefill.startMinute ?? null);
    const quoteSeq = useRef(0);

    useEffect(() => {
        tRef.current = t;
    }, [t]);

    const doctor = useMemo(
        () => snapshot.doctors.find((item) => item.id === doctorId) ?? null,
        [snapshot.doctors, doctorId],
    );

    const clinicOptions = useMemo<SelectOption[]>(() => {
        const withDoctors = new Set(snapshot.doctors.map((item) => item.clinicId));

        return snapshot.clinics
            .filter((clinic) => withDoctors.has(clinic.id))
            .map((clinic) => ({
                value: clinic.id,
                label: locale === "ar" ? clinic.nameAr || clinic.nameEn : clinic.nameEn || clinic.nameAr,
            }));
    }, [snapshot.clinics, snapshot.doctors, locale]);

    const doctorOptions = useMemo<SelectOption[]>(
        () =>
            snapshot.doctors
                .filter((item) => item.clinicId === clinicId)
                .map((item) => ({
                    value: item.id,
                    label: displayDoctor(nameOf(item, locale), locale),
                })),
        [snapshot.doctors, clinicId, locale],
    );

    /* Debounced patient search (race-safe). */
    useEffect(() => {
        if (reschedule) return;

        const term = query.trim();

        if (term.length < 2) {
            setResults([]);
            setSearching(false);
            return;
        }

        let cancelled = false;

        setSearching(true);

        const timer = window.setTimeout(async () => {
            const res = await searchPatientsAction(term);

            if (cancelled) return;

            setResults(res.success && res.data ? res.data : []);
            setSearching(false);
        }, 250);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [query, reschedule]);

    /* Available slots for doctor + date. */
    useEffect(() => {
        if (!doctorId || !date) {
            setSlotsState({ status: "idle", slots: [], error: "" });
            setSlotKey("");
            return;
        }

        let cancelled = false;

        setSlotsState({ status: "loading", slots: [], error: "" });
        setSlotKey("");

        void (async () => {
            const res = await getAvailableSlotsAction({
                doctorId,
                date,
                excludeAppointmentId: reschedule?.id,
            });

            if (cancelled) return;

            if (!res.success || !res.data) {
                setSlotsState({
                    status: "error",
                    slots: [],
                    error: errorText(tRef.current, res.code, res.error),
                });
                return;
            }

            const slots = res.data.slots;

            setSlotsState({ status: "ready", slots, error: "" });

            if (preferredMinute.current !== null) {
                const match = slots.find((slot) => slot.startMinute === preferredMinute.current);

                if (match) setSlotKey(`${match.shiftId}:${match.startMinute}`);

                preferredMinute.current = null;
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [doctorId, date, reschedule?.id]);

    /* Estimated billing (local contract rules + saved NPHIES snapshot); live check on demand. */
    const fetchQuote = useCallback(
        async (live: boolean) => {
            if (!patient || !doctorId) {
                setQuote({ loading: false, verifying: false, data: null, error: "" });
                return;
            }

            const seq = ++quoteSeq.current;

            setQuote((current) => ({
                ...current,
                loading: !live,
                verifying: live,
                error: "",
            }));

            const res = await getBookingQuoteAction({ patientId: patient.id, doctorId, verifyLive: live });

            if (seq !== quoteSeq.current) return;

            if (!res.success || !res.data) {
                setQuote((current) => ({
                    loading: false,
                    verifying: false,
                    data: live ? current.data : null,
                    error: errorText(tRef.current, res.code, res.error),
                }));
                return;
            }

            setQuote({ loading: false, verifying: false, data: res.data, error: "" });
        },
        [patient, doctorId],
    );

    useEffect(() => {
        void fetchQuote(false);
    }, [fetchQuote]);

    const selectedSlot = slotsState.slots.find((slot) => `${slot.shiftId}:${slot.startMinute}` === slotKey);
    const canSubmit =
        !submitting &&
        patient !== null &&
        doctorId !== "" &&
        selectedSlot !== undefined &&
        !quote.verifying;

    async function submit() {
        if (!canSubmit || !patient || !selectedSlot) return;

        setSubmitting(true);
        setFormError("");

        const res = reschedule
            ? await rescheduleAppointmentAction({
                appointmentId: reschedule.id,
                shiftId: selectedSlot.shiftId,
                date,
                startMinute: selectedSlot.startMinute,
            })
            : await createAppointmentAction({
                patientId: patient.id,
                doctorId,
                shiftId: selectedSlot.shiftId,
                date,
                startMinute: selectedSlot.startMinute,
                visitType,
            });

        setSubmitting(false);

        if (!res.success || !res.data) {
            setFormError(errorText(t, res.code, res.error));

            // The slot may have just been taken: refresh the pills.
            if (res.code === "SLOT_TAKEN" || res.code === "SLOT_UNAVAILABLE") {
                setSlotKey("");
                const refreshed = await getAvailableSlotsAction({
                    doctorId,
                    date,
                    excludeAppointmentId: reschedule?.id,
                });

                if (refreshed.success && refreshed.data) {
                    setSlotsState({ status: "ready", slots: refreshed.data.slots, error: "" });
                }
            }

            return;
        }

        onDone(res.data, reschedule ? "rescheduled" : "booked");
    }

    const data = quote.data;
    const fee = data?.consultationFee ?? doctor?.consultationFee ?? 0;
    const percentCopay =
        data?.billingMode === "INSURED" && data.copay?.type === "PERCENTAGE" ? data.copay.value : null;
    const insuranceLabel =
        percentCopay !== null
            ? `${t.rowInsurance} (${Math.round((100 - percentCopay) * 100) / 100}%):`
            : `${t.rowInsurance}:`;
    const isSaudi = patient?.isSaudi ?? false;
    const vatLabel = `${t.rowVat} (${isSaudi ? t.vatSaudi : t.vatZatca}):`;

    const insuranceSummary = (() => {
        if (!patient) return null;

        const cov = patient.coverage;
        const payer = (locale === "ar" ? cov.payerNameAr : cov.payerNameEn) ?? cov.payerNameEn;

        if (!payer) return { tone: "slate" as const, text: t.cashPatient };

        const parts: string[] = [payer];

        if (cov.policyName) parts.push(cov.policyName);

        if (cov.billingMode === "CASH") {
            parts.push(cov.coverage === "EXCLUDED" ? t.nphiesNotCovered : t.billedCash);

            return { tone: "amber" as const, text: parts.join(" • ") };
        }

        parts.push(
            cov.coverage === "ELIGIBLE"
                ? t.nphiesEligible
                : cov.coverage === "PRE_AUTH_PENDING"
                    ? t.nphiesPreAuth
                    : t.nphiesNotVerified,
        );

        const copay = copayText(cov.copay, locale, t);
        const text = copay ? `${parts.join(" • ")} (${copay})` : parts.join(" • ");

        return { tone: cov.coverage === "ELIGIBLE" ? ("emerald" as const) : ("amber" as const), text };
    })();

    const toneClass = {
        emerald: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
        slate: "bg-slate-500/10 text-slate-700 dark:text-slate-300",
    };

    return (
        <ModalShell isRtl={isRtl} labelledBy={titleId} onClose={submitting ? () => undefined : onClose} wide>
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
                <h2 id={titleId} className="text-xl font-bold">
                    {reschedule ? t.rescheduleTitle : t.modalTitle}
                </h2>
                <button
                    type="button"
                    onClick={onClose}
                    disabled={submitting}
                    aria-label={t.close}
                    className="rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
                >
                    <X className="h-5 w-5" />
                </button>
            </div>

            <div className="grid flex-1 gap-8 overflow-y-auto p-6 lg:grid-cols-2">
                {/* Left column: patient + clinic & doctor */}
                <div className="space-y-6">
                    <section className="space-y-3">
                        <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">{t.selectPatient}</h3>

                        {patient ? (
                            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950/50">
                                <div className="flex items-start gap-3">
                                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                        <UserRound className="h-5 w-5" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-x-2 text-sm">
                                            <span className="font-semibold">{nameOf(patient, locale)}</span>
                                            <span className="text-slate-500 dark:text-slate-400" dir="ltr">
                                                • {t.idLabel}: {patient.nationalIdMasked}
                                            </span>
                                        </div>
                                        <div className="text-xs text-slate-600 dark:text-slate-300">
                                            {patient.isSaudi ? t.saudiExempt : t.residentVat}
                                            <span className="text-slate-400"> · </span>
                                            <span dir="ltr">
                                                {t.fileNo} {patient.fileNumber}
                                            </span>
                                        </div>
                                    </div>
                                    {!reschedule && (
                                        <div className="flex items-center gap-1">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setPatient(null);
                                                    setQuote({ loading: false, verifying: false, data: null, error: "" });
                                                }}
                                                aria-label={t.changePatient}
                                                title={t.changePatient}
                                                className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-200 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
                                            >
                                                <RotateCcw className="h-4 w-4" />
                                            </button>
                                        </div>
                                    )}
                                </div>
                                {insuranceSummary && (
                                    <div
                                        className={`flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ${toneClass[insuranceSummary.tone]}`}
                                    >
                                        {insuranceSummary.tone === "emerald" ? (
                                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                        ) : (
                                            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                        )}
                                        <span>{insuranceSummary.text}</span>
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="relative">
                                <Search className="pointer-events-none absolute start-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-500" />
                                <input
                                    type="text"
                                    value={query}
                                    onChange={(event) => {
                                        setQuery(event.target.value);
                                        setSearchOpen(true);
                                    }}
                                    onFocus={() => setSearchOpen(true)}
                                    placeholder={t.patientSearchPlaceholder}
                                    autoFocus
                                    className={`${baseInput} ps-10`}
                                    aria-label={t.selectPatient}
                                />

                                {searchOpen && query.trim().length > 0 && (
                                    <div className="absolute inset-x-0 top-full z-30 mt-1.5 max-h-64 overflow-y-auto rounded-xl border border-teal-500 bg-white p-1.5 shadow-2xl shadow-black/30 dark:bg-slate-950">
                                        {query.trim().length < 2 ? (
                                            <p className="px-3 py-2.5 text-sm text-slate-500">{t.searchHint}</p>
                                        ) : searching ? (
                                            <p className="flex items-center gap-2 px-3 py-2.5 text-sm text-slate-500">
                                                <LoaderCircle className="h-4 w-4 animate-spin" />
                                                {t.searching}
                                            </p>
                                        ) : results.length === 0 ? (
                                            <p className="px-3 py-2.5 text-sm text-slate-500">{t.noPatients}</p>
                                        ) : (
                                            results.map((row) => (
                                                <button
                                                    key={row.id}
                                                    type="button"
                                                    onClick={() => {
                                                        setPatient(row);
                                                        setQuery("");
                                                        setResults([]);
                                                        setSearchOpen(false);
                                                    }}
                                                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-start transition hover:bg-teal-500/10"
                                                >
                                                    <span className="min-w-0 flex-1">
                                                        <span className="block truncate text-sm font-semibold">
                                                            {nameOf(row, locale)}
                                                        </span>
                                                        <span className="block truncate text-xs text-slate-500 dark:text-slate-400" dir="ltr">
                                                            {row.fileNumber} · {row.nationalIdMasked}
                                                            {row.phone ? ` · ${row.phone}` : ""}
                                                        </span>
                                                    </span>
                                                    <CoverageBadge patient={row} t={t} />
                                                </button>
                                            ))
                                        )}
                                    </div>
                                )}
                            </div>
                        )}
                    </section>

                    <section className="space-y-3 border-t border-slate-200 pt-5 dark:border-slate-800">
                        <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">{t.clinicDoctor}</h3>

                        <div className="grid gap-3 sm:grid-cols-2">
                            <SelectBox
                                value={clinicId}
                                onChange={(value) => {
                                    setClinicId(value);
                                    setDoctorId("");
                                }}
                                options={clinicOptions}
                                placeholder={t.selectClinic}
                                ariaLabel={t.clinic}
                                disabled={reschedule !== null}
                            />
                            <SelectBox
                                value={doctorId}
                                onChange={(value) => setDoctorId(value)}
                                options={doctorOptions}
                                placeholder={clinicId && doctorOptions.length === 0 ? t.noDoctors : t.selectDoctor}
                                ariaLabel={t.doctor}
                                disabled={reschedule !== null || clinicId === "" || doctorOptions.length === 0}
                            />
                        </div>

                        {doctor && (
                            <div
                                className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold ${doctor.consultationFee > 0
                                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                    : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                    }`}
                            >
                                <CalendarDays className="h-4 w-4" />
                                {doctor.consultationFee > 0
                                    ? `${t.consultationFee}: ${formatMoney(doctor.consultationFee, locale)} ${t.sar}`
                                    : t.feeMissing}
                            </div>
                        )}
                    </section>
                </div>

                {/* Right column: date & slots, visit type, billing */}
                <div className="space-y-6">
                    <section className="space-y-3">
                        <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">{t.dateSlots}</h3>

                        <div className="relative">
                            <CalendarDays className="pointer-events-none absolute start-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-500" />
                            <input
                                type="date"
                                value={date}
                                min={today}
                                max={maxDate}
                                onChange={(event) => {
                                    const value = event.target.value;

                                    if (value) setDate(value < today ? today : value > maxDate ? maxDate : value);
                                }}
                                lang={locale}
                                aria-label={t.dateSlots}
                                className={`${baseInput} ps-10 [color-scheme:light] dark:[color-scheme:dark]`}
                            />
                        </div>

                        <div className="min-h-[44px]">
                            {!doctorId ? (
                                <p className="text-sm text-slate-500 dark:text-slate-400">{t.slotsPickDoctor}</p>
                            ) : slotsState.status === "loading" ? (
                                <div className="flex flex-wrap gap-2" aria-busy="true">
                                    {Array.from({ length: 4 }).map((_, index) => (
                                        <Skeleton key={index} className="h-10 w-24 rounded-full" />
                                    ))}
                                </div>
                            ) : slotsState.status === "error" ? (
                                <p className="text-sm text-rose-600 dark:text-rose-400">{slotsState.error}</p>
                            ) : slotsState.slots.length === 0 ? (
                                <p className="text-sm text-slate-500 dark:text-slate-400">{t.slotsNone}</p>
                            ) : (
                                <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto pe-1" role="radiogroup" aria-label={t.dateSlots}>
                                    {slotsState.slots.map((slot) => {
                                        const key = `${slot.shiftId}:${slot.startMinute}`;
                                        const active = key === slotKey;

                                        return (
                                            <button
                                                key={key}
                                                type="button"
                                                role="radio"
                                                aria-checked={active}
                                                title={locale === "ar" ? slot.serviceNameAr : slot.serviceNameEn}
                                                onClick={() => setSlotKey(key)}
                                                className={`h-10 rounded-full border px-4 text-sm font-semibold transition ${active
                                                    ? "border-teal-500 bg-teal-500 text-white shadow-md shadow-teal-500/30"
                                                    : "border-slate-200 bg-white text-slate-800 hover:border-teal-500 dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-100"
                                                    }`}
                                            >
                                                {formatMinute(slot.startMinute, locale)}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </section>

                    {!reschedule && (
                        <section className="space-y-3 border-t border-slate-200 pt-5 dark:border-slate-800">
                            <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">{t.visitType}</h3>
                            <div
                                role="radiogroup"
                                aria-label={t.visitType}
                                className="grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1 dark:border-slate-700 dark:bg-slate-950/60"
                            >
                                {(["NEW_CONSULTATION", "FOLLOW_UP"] as const).map((type) => (
                                    <button
                                        key={type}
                                        type="button"
                                        role="radio"
                                        aria-checked={visitType === type}
                                        onClick={() => setVisitType(type)}
                                        className={`h-10 rounded-lg text-sm font-semibold transition ${visitType === type
                                            ? "bg-teal-500 text-white shadow"
                                            : "text-slate-700 hover:bg-slate-200 dark:text-slate-200 dark:hover:bg-slate-800"
                                            }`}
                                    >
                                        {t.visitTypeLabels[type]}
                                    </button>
                                ))}
                            </div>
                        </section>
                    )}

                    {/* Estimated billing & ZATCA */}
                    <section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-950/50">
                        <div className="flex items-center justify-between gap-2">
                            <h3 className="flex items-center gap-2 text-sm font-semibold">
                                <ShieldCheck className="h-4 w-4 text-teal-500" />
                                {t.billingTitle}
                            </h3>
                            {patient && doctorId && patient.coverage.billingMode === "INSURED" && (
                                <button
                                    type="button"
                                    onClick={() => void fetchQuote(true)}
                                    disabled={quote.verifying || quote.loading}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-teal-500/50 px-2.5 py-1 text-xs font-semibold text-teal-600 transition hover:bg-teal-500/10 disabled:opacity-50 dark:text-teal-300"
                                >
                                    {quote.verifying ? (
                                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                        <RefreshCw className="h-3.5 w-3.5" />
                                    )}
                                    {quote.verifying ? t.verifying : t.verifyNphies}
                                </button>
                            )}
                        </div>

                        {!patient || !doctorId ? (
                            <p className="text-sm text-slate-500 dark:text-slate-400">{t.pickPatientHint}</p>
                        ) : quote.loading && !data ? (
                            <div className="space-y-2" aria-busy="true">
                                <Skeleton className="h-5 w-full" />
                                <Skeleton className="h-5 w-full" />
                                <Skeleton className="h-5 w-full" />
                                <Skeleton className="h-6 w-full" />
                            </div>
                        ) : (
                            <>
                                <dl className="space-y-2 text-sm">
                                    <div className="flex items-center justify-between">
                                        <dt>{t.rowFee}</dt>
                                        <dd className="font-semibold" dir="ltr">
                                            {formatMoney(fee, locale)} {t.sar}
                                        </dd>
                                    </div>
                                    <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                                        <dt>{insuranceLabel}</dt>
                                        <dd dir="ltr">
                                            {data && data.insuranceShare > 0 ? "-" : ""}
                                            {formatMoney(data?.insuranceShare ?? 0, locale)} {t.sar}
                                        </dd>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <dt>{vatLabel}</dt>
                                        <dd className="font-semibold" dir="ltr">
                                            {formatMoney(data?.vatAmount ?? 0, locale)} {t.sar}
                                        </dd>
                                    </div>
                                    <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-base font-bold text-teal-600 dark:border-slate-700 dark:text-teal-400">
                                        <dt className="pe-3">{t.rowPayable}</dt>
                                        <dd dir="ltr" className="shrink-0">
                                            {formatMoney(data?.totalDue ?? 0, locale)} {t.sar}
                                        </dd>
                                    </div>
                                </dl>

                                {data && data.reasonCode && (
                                    <p
                                        className={`flex items-start gap-1.5 rounded-lg px-2.5 py-2 text-xs ${data.convertedToCash || data.reasonCode === "PRE_APPROVAL_REQUIRED"
                                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                            : "bg-slate-500/10 text-slate-600 dark:text-slate-300"
                                            }`}
                                    >
                                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                        <span>{t.reasons[data.reasonCode]}</span>
                                    </p>
                                )}

                                {data && !data.feeConfigured && (
                                    <p className="flex items-start gap-1.5 rounded-lg bg-rose-500/15 px-2.5 py-2 text-xs text-rose-700 dark:text-rose-300">
                                        <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                        <span>{t.feeMissing}</span>
                                    </p>
                                )}

                                {data?.liveCheck && (
                                    <p
                                        className={`flex items-start gap-1.5 rounded-lg px-2.5 py-2 text-xs ${data.liveCheck.status === "ELIGIBLE"
                                            ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                            : data.liveCheck.status === "ERROR"
                                                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                                : "bg-slate-500/10 text-slate-600 dark:text-slate-300"
                                            }`}
                                    >
                                        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                        <span>
                                            {data.liveCheck.status === "ELIGIBLE"
                                                ? fill(t.liveOk, { ref: data.liveCheck.referenceNumber ?? "—" })
                                                : data.liveCheck.status === "ERROR"
                                                    ? t.liveFailed
                                                    : fill(t.liveInfo, { ref: data.liveCheck.referenceNumber ?? "—" })}
                                            {data.liveCheck.status !== "ELIGIBLE" &&
                                                data.liveCheck.status !== "ERROR" &&
                                                (locale === "ar" ? data.liveCheck.messageAr : data.liveCheck.messageEn)
                                                ? ` — ${locale === "ar" ? data.liveCheck.messageAr : data.liveCheck.messageEn}`
                                                : ""}
                                        </span>
                                    </p>
                                )}
                            </>
                        )}

                        {quote.error && (
                            <p className="text-xs text-rose-600 dark:text-rose-400" role="alert">
                                {quote.error}
                            </p>
                        )}
                    </section>
                </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 px-6 py-4 dark:border-slate-800">
                {formError && (
                    <p className="me-auto flex items-center gap-1.5 text-sm text-rose-600 dark:text-rose-400" role="alert">
                        <CircleAlert className="h-4 w-4 shrink-0" />
                        {formError}
                    </p>
                )}
                <button type="button" onClick={onClose} disabled={submitting} className={`${outlineButton} h-11`}>
                    {t.cancel}
                </button>
                <button type="button" onClick={() => void submit()} disabled={!canSubmit} className={`${tealButton} h-11 px-5`}>
                    {submitting && <LoaderCircle className="h-4 w-4 animate-spin" />}
                    {submitting ? t.saving : reschedule ? t.saveNewTime : t.confirmBooking}
                </button>
            </div>
        </ModalShell>
    );
}

/* ------------------------------------------------------------------ */
/* Timeline & list views                                              */
/* ------------------------------------------------------------------ */

function shiftSummary(doctor: ScheduleDoctor, locale: Locale, t: Messages): string {
    if (doctor.shifts.length === 0) return t.noShift;

    return `${t.shift}: ${doctor.shifts
        .map((shift) => `${formatMinute(shift.startMinute, locale)} – ${formatMinute(shift.endMinute, locale)}`)
        .join(" · ")}`;
}

const OFF_SHIFT_STYLE = {
    backgroundImage:
        "repeating-linear-gradient(135deg, rgba(148,163,184,0.18) 0 6px, transparent 6px 12px)",
} as const;

function TimelineView({
    t,
    locale,
    grid,
    snapshot,
    clinicNames,
    matches,
    hasFilter,
    busyId,
    nowMinute,
    isToday,
    onOpen,
    onBook,
}: {
    t: Messages;
    locale: Locale;
    grid: GridModel;
    snapshot: ScheduleSnapshot;
    clinicNames: Map<string, string>;
    matches: (item: ScheduleAppointment) => boolean;
    hasFilter: boolean;
    busyId: string | null;
    nowMinute: number;
    isToday: boolean;
    onOpen: (item: ScheduleAppointment, anchor: HTMLElement) => void;
    onBook: (prefill: Prefill) => void;
}) {
    const columnsTemplate = `${TIME_COL_PX}px repeat(${grid.columns.length}, minmax(${DOCTOR_COL_MIN_PX}px, 1fr))`;
    const showInactiveWhenMatched = (item: ScheduleAppointment) => !isInactive(item.status) || hasFilter;

    return (
        <div className={`${cardSurface} overflow-hidden`}>
            <div className="overflow-x-auto">
                <div style={{ minWidth: TIME_COL_PX + grid.columns.length * DOCTOR_COL_MIN_PX }}>
                    {/* Doctor headers */}
                    <div
                        className="grid border-b border-slate-200 dark:border-slate-800"
                        style={{ gridTemplateColumns: columnsTemplate }}
                    >
                        <div className="sticky start-0 z-20 bg-white dark:bg-slate-900" />
                        {grid.columns.map(({ doctor }) => (
                            <div
                                key={doctor.id}
                                className="min-w-0 border-s border-slate-200 px-4 py-4 dark:border-slate-800"
                            >
                                <div className="truncate text-base font-bold text-slate-900 dark:text-white">
                                    {displayDoctor(nameOf(doctor, locale), locale)}
                                    <span className="text-slate-400"> • </span>
                                    {clinicNames.get(doctor.clinicId) ?? ""}
                                </div>
                                <div className="mt-1 truncate text-xs text-slate-500 dark:text-slate-400">
                                    {shiftSummary(doctor, locale, t)}
                                    <span> • </span>
                                    {t.fee}: {formatMoney(doctor.consultationFee, locale).replace(/\.00$/, "")} {t.sar}
                                </div>
                            </div>
                        ))}
                    </div>

                    {/* Body */}
                    <div
                        className="grid"
                        style={{
                            gridTemplateColumns: columnsTemplate,
                            gridTemplateRows: `repeat(${grid.rows}, minmax(${grid.rowPx}px, auto))`,
                        }}
                    >
                        {Array.from({ length: grid.rows }).map((_, row) => {
                            const minute = grid.rangeStart + row * grid.step;
                            const labelled = row % grid.labelEveryRows === 0;

                            return (
                                <div
                                    key={`time-${row}`}
                                    style={{ gridColumn: 1, gridRow: row + 1 }}
                                    className="sticky start-0 z-10 flex items-center justify-center border-b border-slate-100 bg-white px-2 text-sm font-semibold text-slate-600 dark:border-slate-800/60 dark:bg-slate-900 dark:text-slate-300"
                                >
                                    {labelled ? formatMinute(minute, locale) : ""}
                                </div>
                            );
                        })}

                        {grid.columns.map((column, columnIndex) =>
                            column.blocks.map((block) => {
                                const placement = {
                                    gridColumn: columnIndex + 2,
                                    gridRow: `${block.startRow + 1} / span ${block.span}`,
                                };
                                const blockKey = `${column.doctor.id}-${block.startRow}`;
                                const shown = block.appts.filter(
                                    (item) => matches(item) && showInactiveWhenMatched(item),
                                );
                                const active = block.appts.filter((item) => !isInactive(item.status));
                                const past = isToday && block.minute <= nowMinute;

                                let content: ReactNode;

                                if (shown.length > 0) {
                                    content = (
                                        <div className="flex h-full flex-col gap-1.5">
                                            {shown.map((item) => (
                                                <AppointmentCard
                                                    key={item.id}
                                                    item={item}
                                                    locale={locale}
                                                    t={t}
                                                    busy={busyId === item.id}
                                                    onOpen={onOpen}
                                                />
                                            ))}
                                            {block.kind === "slot" &&
                                                active.length === 0 &&
                                                !past && (
                                                    <AvailableCell
                                                        t={t}
                                                        compact
                                                        onClick={() =>
                                                            onBook({
                                                                doctorId: column.doctor.id,
                                                                clinicId: column.doctor.clinicId,
                                                                date: snapshot.date,
                                                                startMinute: block.minute,
                                                            })
                                                        }
                                                    />
                                                )}
                                        </div>
                                    );
                                } else if (active.length > 0) {
                                    content = (
                                        <div className="flex h-full min-h-[56px] items-center justify-center rounded-lg border border-dashed border-slate-300 text-xs font-medium text-slate-400 dark:border-slate-700 dark:text-slate-500">
                                            {t.bookedMuted}
                                        </div>
                                    );
                                } else if (block.kind === "off") {
                                    content = (
                                        <div
                                            style={OFF_SHIFT_STYLE}
                                            className="flex h-full min-h-[40px] items-center justify-center rounded-lg border border-slate-200 bg-slate-100/60 text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-400"
                                        >
                                            {t.offShift}
                                        </div>
                                    );
                                } else if (past) {
                                    content = (
                                        <div className="flex h-full min-h-[56px] items-center justify-center rounded-lg border border-dashed border-slate-200 text-xs text-slate-300 dark:border-slate-800 dark:text-slate-600">
                                            {t.slotPassed}
                                        </div>
                                    );
                                } else {
                                    content = (
                                        <AvailableCell
                                            t={t}
                                            onClick={() =>
                                                onBook({
                                                    doctorId: column.doctor.id,
                                                    clinicId: column.doctor.clinicId,
                                                    date: snapshot.date,
                                                    startMinute: block.minute,
                                                })
                                            }
                                        />
                                    );
                                }

                                return (
                                    <div
                                        key={blockKey}
                                        style={placement}
                                        className="min-w-0 border-b border-s border-slate-100 p-1.5 dark:border-slate-800/60"
                                    >
                                        {content}
                                    </div>
                                );
                            }),
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

function AvailableCell({
    t,
    onClick,
    compact = false,
}: {
    t: Messages;
    onClick: () => void;
    compact?: boolean;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-slate-300 text-sm font-medium text-slate-500 transition hover:border-teal-500 hover:bg-teal-500/5 hover:text-teal-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 dark:border-slate-700 dark:text-slate-400 dark:hover:text-teal-300 ${compact ? "h-9" : "h-full min-h-[56px]"
                }`}
        >
            <Plus className="h-4 w-4" />
            {t.availableSlot}
        </button>
    );
}

function ListView({
    t,
    locale,
    items,
    page,
    clinicNames,
    doctorsById,
    busyId,
    onPage,
    onOpen,
}: {
    t: Messages;
    locale: Locale;
    items: ScheduleAppointment[];
    page: number;
    clinicNames: Map<string, string>;
    doctorsById: Map<string, ScheduleDoctor>;
    busyId: string | null;
    onPage: (page: number) => void;
    onOpen: (item: ScheduleAppointment, anchor: HTMLElement) => void;
}) {
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    const current = Math.min(page, pages);
    const from = (current - 1) * PAGE_SIZE;
    const slice = items.slice(from, from + PAGE_SIZE);

    if (items.length === 0) {
        return (
            <div className={`${cardSurface} flex flex-col items-center gap-2 px-6 py-14 text-center`}>
                <CalendarClock className="h-10 w-10 text-slate-400" strokeWidth={1.5} />
                <h3 className="text-base font-semibold">{t.emptyListTitle}</h3>
                <p className="text-sm text-slate-500 dark:text-slate-400">{t.emptyListBody}</p>
            </div>
        );
    }

    return (
        <div className={`${cardSurface} overflow-hidden`}>
            <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] text-sm">
                    <thead>
                        <tr className="border-b border-slate-200 text-start text-xs font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                            <th className="px-4 py-3 text-start">{t.colTime}</th>
                            <th className="px-4 py-3 text-start">{t.colPatient}</th>
                            <th className="px-4 py-3 text-start">{t.colDoctor}</th>
                            <th className="px-4 py-3 text-start">{t.colCoverage}</th>
                            <th className="px-4 py-3 text-start">{t.colStatus}</th>
                            <th className="px-4 py-3 text-end">{t.colActions}</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {slice.map((item) => {
                            const doctor = doctorsById.get(item.doctorId);

                            return (
                                <tr key={item.id} className="transition hover:bg-slate-50 dark:hover:bg-slate-800/40">
                                    <td className="whitespace-nowrap px-4 py-3 font-semibold">
                                        {formatMinute(item.startMinute, locale)}
                                        <div className="text-xs font-normal text-slate-500 dark:text-slate-400">
                                            {t.visitTypeLabels[item.visitType]}
                                        </div>
                                    </td>
                                    <td className="px-4 py-3">
                                        <div className="font-semibold">{nameOf(item.patient, locale)}</div>
                                        <div className="text-xs text-slate-500 dark:text-slate-400" dir="ltr">
                                            {item.patient.fileNumber} · {item.patient.nationalIdMasked}
                                        </div>
                                    </td>
                                    <td className="px-4 py-3">
                                        <div className="font-medium">
                                            {doctor ? displayDoctor(nameOf(doctor, locale), locale) : "—"}
                                        </div>
                                        <div className="text-xs text-slate-500 dark:text-slate-400">
                                            {clinicNames.get(item.clinicId) ?? ""}
                                        </div>
                                    </td>
                                    <td className="px-4 py-3">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <CoverageBadge patient={item.patient} t={t} />
                                            <span className="text-xs text-slate-500 dark:text-slate-400">
                                                {payerLabel(item.patient, locale, t)}
                                            </span>
                                            {item.paid && (
                                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                                    {t.paid}
                                                </span>
                                            )}
                                        </div>
                                    </td>
                                    <td className="px-4 py-3">
                                        <StatusPill status={item.status} t={t} />
                                    </td>
                                    <td className="px-4 py-3 text-end">
                                        <button
                                            type="button"
                                            disabled={busyId === item.id}
                                            onClick={(event) => onOpen(item, event.currentTarget)}
                                            className={`${outlineButton} h-9 px-3 text-xs`}
                                        >
                                            {busyId === item.id ? (
                                                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                                            ) : (
                                                t.colActions
                                            )}
                                        </button>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-sm dark:border-slate-800">
                <span className="text-slate-500 dark:text-slate-400">
                    {fill(t.showing, {
                        from: from + 1,
                        to: Math.min(from + PAGE_SIZE, items.length),
                        total: items.length,
                    })}
                </span>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        disabled={current <= 1}
                        onClick={() => onPage(current - 1)}
                        className={`${outlineButton} h-9 px-3 text-xs`}
                    >
                        <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
                        {t.prevPage}
                    </button>
                    <span className="min-w-[3rem] text-center font-semibold" dir="ltr">
                        {current} / {pages}
                    </span>
                    <button
                        type="button"
                        disabled={current >= pages}
                        onClick={() => onPage(current + 1)}
                        className={`${outlineButton} h-9 px-3 text-xs`}
                    >
                        {t.nextPage}
                        <ChevronRight className="h-4 w-4 rtl:rotate-180" />
                    </button>
                </div>
            </div>
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* Page                                                               */
/* ------------------------------------------------------------------ */

export default function Appointments({ initialLocale }: { initialLocale: Locale }) {
    const router = useRouter();
    const [locale, setLocale] = useState<Locale>(initialLocale);
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [snapshot, setSnapshot] = useState<ScheduleSnapshot | null>(null);
    const [selectedDate, setSelectedDate] = useState<string | null>(null);
    const [todayDate, setTodayDate] = useState("");
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [view, setView] = useState<ViewMode>("timeline");
    const [clinicFilter, setClinicFilter] = useState<string>(ALL);
    const [doctorFilter, setDoctorFilter] = useState<string>(ALL);
    const [statusFilter, setStatusFilter] = useState<StatusFilter>(ALL);
    const [query, setQuery] = useState("");
    const [page, setPage] = useState(1);
    const [modal, setModal] = useState<ModalState | null>(null);
    const [menu, setMenu] = useState<MenuState | null>(null);
    const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
    const [confirmBusy, setConfirmBusy] = useState(false);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [toasts, setToasts] = useState<ToastItem[]>([]);
    const [nowTick, setNowTick] = useState(0);

    const t = messages[locale];
    const isRtl = locale === "ar";
    const tRef = useRef<Messages>(t);
    const cacheRef = useRef<Map<string, ScheduleSnapshot>>(new Map());
    const fetchedAtRef = useRef(0);
    const seqRef = useRef(0);
    const toastIdRef = useRef(0);
    const snapshotRef = useRef<ScheduleSnapshot | null>(null);
    const dateInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        tRef.current = t;
    }, [t]);

    useEffect(() => {
        snapshotRef.current = snapshot;
    }, [snapshot]);

    /* Keep locale in sync with the app-level language switch (html[lang]). */
    useEffect(() => {
        const root = document.documentElement;
        const sync = () => setLocale(root.lang === "en" ? "en" : "ar");

        sync();

        const observer = new MutationObserver(sync);

        observer.observe(root, { attributes: true, attributeFilter: ["lang", "dir"] });

        return () => observer.disconnect();
    }, []);

    /* Minute ticker so past slots grey out without a reload. */
    useEffect(() => {
        const timer = window.setInterval(() => setNowTick((value) => value + 1), 60_000);

        return () => window.clearInterval(timer);
    }, []);

    /* ------------------------------ toasts ------------------------------ */

    const dismissToast = useCallback((id: number) => {
        setToasts((current) => current.filter((toast) => toast.id !== id));
    }, []);

    const pushToast = useCallback(
        (kind: ToastKind, message: string, action?: ToastItem["action"]) => {
            const id = ++toastIdRef.current;

            setToasts((current) => [...current, { id, kind, message, action }].slice(-MAX_TOASTS));
            window.setTimeout(() => dismissToast(id), action ? TOAST_ACTION_MS : TOAST_MS);
        },
        [dismissToast],
    );

    /* ------------------------------- data ------------------------------- */

    const load = useCallback(
        async (target?: string, options?: { silent?: boolean }) => {
            const seq = ++seqRef.current;
            const cached = target ? cacheRef.current.get(target) : undefined;

            if (cached) {
                setSnapshot(cached);
                setLoading(false);
                setLoadError("");
            } else if (!options?.silent) {
                setLoading(true);
            }

            setRefreshing(true);

            const res = await getScheduleAction(target ? { date: target } : {});

            if (seq !== seqRef.current) return;

            setRefreshing(false);

            if (!res.success || !res.data) {
                setLoading(false);

                if (!cached && !snapshotRef.current) {
                    setLoadError(errorText(tRef.current, res.code, res.error));
                } else {
                    pushToast("error", errorText(tRef.current, res.code, res.error));
                }

                return;
            }

            const data = res.data;

            cacheRef.current.set(data.date, data);
            fetchedAtRef.current = Date.now();
            setTodayDate(data.today);
            setSelectedDate((current) => current ?? data.date);
            setSnapshot(data);
            setLoading(false);
            setLoadError("");
        },
        [pushToast],
    );

    /* First load (today in the center timezone). */
    useEffect(() => {
        void load();
    }, [load]);

    /* `?new=true` (sidebar link) opens the booking modal on load. */
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);

        if (params.get("new") === "true") {
            setModal({ kind: "book", prefill: {} });
            router.replace(APPOINTMENTS_HREF);
        }
    }, [router]);

    /* Silent re-validation when the tab regains focus (no polling / realtime overhead). */
    useEffect(() => {
        const onFocus = () => {
            if (document.visibilityState !== "visible") return;
            if (Date.now() - fetchedAtRef.current < REFETCH_AFTER_MS) return;

            const current = snapshotRef.current;

            if (current) void load(current.date, { silent: true });
        };

        window.addEventListener("focus", onFocus);
        document.addEventListener("visibilitychange", onFocus);

        return () => {
            window.removeEventListener("focus", onFocus);
            document.removeEventListener("visibilitychange", onFocus);
        };
    }, [load]);

    const mutateSnapshot = useCallback((fn: (current: ScheduleSnapshot) => ScheduleSnapshot) => {
        setSnapshot((previous) => {
            if (!previous) return previous;

            const next = fn(previous);

            cacheRef.current.set(next.date, next);

            return next;
        });
    }, []);

    const goToDate = useCallback(
        (date: string) => {
            setSelectedDate(date);
            setPage(1);
            setMenu(null);
            void load(date);
        },
        [load],
    );

    /* ----------------------------- derived ----------------------------- */

    const activeDate = selectedDate ?? snapshot?.date ?? "";
    const today = snapshot?.today ?? todayDate;
    const nowInfo = useMemo(() => {
        void nowTick;

        return snapshot ? zonedNow(snapshot.timezone) : { date: "", minute: 0 };
    }, [snapshot, nowTick]);
    const isToday = snapshot !== null && snapshot.date === nowInfo.date;
    const showSkeleton = loading || snapshot === null;

    const clinicNames = useMemo(() => {
        const map = new Map<string, string>();

        for (const clinic of snapshot?.clinics ?? []) {
            map.set(clinic.id, locale === "ar" ? clinic.nameAr || clinic.nameEn : clinic.nameEn || clinic.nameAr);
        }

        return map;
    }, [snapshot?.clinics, locale]);

    const doctorsById = useMemo(
        () => new Map((snapshot?.doctors ?? []).map((doctor) => [doctor.id, doctor] as const)),
        [snapshot?.doctors],
    );

    const clinicSelectOptions = useMemo<SelectOption[]>(
        () => [
            { value: ALL, label: t.allClinics },
            ...(snapshot?.clinics ?? []).map((clinic) => ({
                value: clinic.id,
                label: clinicNames.get(clinic.id) ?? clinic.nameEn,
            })),
        ],
        [snapshot?.clinics, clinicNames, t.allClinics],
    );

    const doctorSelectOptions = useMemo<SelectOption[]>(
        () => [
            { value: ALL, label: t.allDoctors },
            ...(snapshot?.doctors ?? [])
                .filter((doctor) => clinicFilter === ALL || doctor.clinicId === clinicFilter)
                .map((doctor) => ({
                    value: doctor.id,
                    label: displayDoctor(nameOf(doctor, locale), locale),
                })),
        ],
        [snapshot?.doctors, clinicFilter, locale, t.allDoctors],
    );

    const statusSelectOptions = useMemo<SelectOption[]>(
        () => [
            { value: ALL, label: t.allStatuses },
            ...(["SCHEDULED", "WAITING", "IN_PROGRESS", "COMPLETED", "PRE_AUTH", "CANCELLED", "NO_SHOW"] as const).map(
                (value) => ({ value, label: t.statusFilterLabels[value] }),
            ),
        ],
        [t],
    );

    const filtersActive =
        clinicFilter !== ALL || doctorFilter !== ALL || statusFilter !== ALL || query.trim() !== "";

    const resetFilters = useCallback(() => {
        setClinicFilter(ALL);
        setDoctorFilter(ALL);
        setStatusFilter(ALL);
        setQuery("");
        setPage(1);
    }, []);

    useEffect(() => {
        setPage(1);
    }, [clinicFilter, doctorFilter, statusFilter, query, view]);

    const matches = useCallback(
        (item: ScheduleAppointment) => matchesStatus(item, statusFilter) && matchesQuery(item, query),
        [statusFilter, query],
    );

    /* Appointments limited by the clinic / doctor filters (status + search are applied on top). */
    const scoped = useMemo(
        () =>
            (snapshot?.appointments ?? []).filter(
                (item) =>
                    (clinicFilter === ALL || item.clinicId === clinicFilter) &&
                    (doctorFilter === ALL || item.doctorId === doctorFilter),
            ),
        [snapshot?.appointments, clinicFilter, doctorFilter],
    );

    const showInactive = statusFilter === "CANCELLED" || statusFilter === "NO_SHOW";

    const visibleDoctors = useMemo(() => {
        const withAppointments = new Set(scoped.map((item) => item.doctorId));

        return (snapshot?.doctors ?? []).filter(
            (doctor) =>
                (clinicFilter === ALL || doctor.clinicId === clinicFilter) &&
                (doctorFilter === ALL || doctor.id === doctorFilter) &&
                (doctor.shifts.length > 0 || withAppointments.has(doctor.id) || doctorFilter === doctor.id),
        );
    }, [snapshot?.doctors, scoped, clinicFilter, doctorFilter]);

    const gridModel = useMemo(() => {
        const ids = new Set(visibleDoctors.map((doctor) => doctor.id));
        const gridAppointments = scoped.filter(
            (item) => ids.has(item.doctorId) && (!isInactive(item.status) || showInactive),
        );

        return visibleDoctors.length === 0 ? null : buildGrid(visibleDoctors, gridAppointments);
    }, [visibleDoctors, scoped, showInactive]);

    const listItems = useMemo(() => scoped.filter(matches), [scoped, matches]);

    const pills = useMemo(() => {
        const active = scoped.filter((item) => !isInactive(item.status));

        return [
            { key: ALL as StatusFilter, label: t.pillTotal, count: active.length, dot: "bg-slate-400" },
            {
                key: "SCHEDULED" as StatusFilter,
                label: t.legendScheduled,
                count: scoped.filter((item) => item.status === "SCHEDULED" || item.status === "CONFIRMED").length,
                dot: "bg-blue-500",
            },
            {
                key: "WAITING" as StatusFilter,
                label: t.legendCheckedIn,
                count: scoped.filter((item) => item.status === "WAITING").length,
                dot: "bg-teal-500",
            },
            {
                key: "IN_PROGRESS" as StatusFilter,
                label: t.legendInClinic,
                count: scoped.filter((item) => item.status === "IN_PROGRESS").length,
                dot: "bg-violet-500",
            },
            {
                key: "COMPLETED" as StatusFilter,
                label: t.statusFilterLabels.COMPLETED,
                count: scoped.filter((item) => item.status === "COMPLETED").length,
                dot: "bg-slate-500",
            },
            {
                key: "PRE_AUTH" as StatusFilter,
                label: t.legendNphies,
                count: active.filter((item) => item.patient.coverage.coverage === "PRE_AUTH_PENDING").length,
                dot: "bg-amber-500",
            },
        ];
    }, [scoped, t]);

    /* ----------------------------- mutations ---------------------------- */

    const changeStatus = useCallback(
        async (item: ScheduleAppointment, next: AppointmentStatus): Promise<boolean> => {
            const previous = item.status;
            const patch = (status: AppointmentStatus) =>
                mutateSnapshot((current) => ({
                    ...current,
                    appointments: current.appointments.map((entry) =>
                        entry.id === item.id ? { ...entry, status } : entry,
                    ),
                }));

            setBusyId(item.id);
            patch(next);

            const res = await updateAppointmentStatusAction({ appointmentId: item.id, status: next });

            setBusyId(null);

            if (!res.success) {
                patch(previous);
                pushToast("error", errorText(tRef.current, res.code, res.error));

                if (res.code === "CONFLICT" || res.code === "RECORD_NOT_FOUND") {
                    const current = snapshotRef.current;

                    if (current) void load(current.date, { silent: true });
                }

                return false;
            }

            pushToast(
                "success",
                fill(tRef.current.toastStatus, { status: tRef.current.statusLabels[next] }),
            );

            return true;
        },
        [mutateSnapshot, pushToast, load],
    );

    const confirmStatus = useCallback(async () => {
        if (!confirmTarget) return;

        setConfirmBusy(true);
        await changeStatus(confirmTarget.item, confirmTarget.next);
        setConfirmBusy(false);
        setConfirmTarget(null);
    }, [confirmTarget, changeStatus]);

    const handleDone = useCallback(
        (item: ScheduleAppointment, kind: "booked" | "rescheduled") => {
            const current = snapshotRef.current;

            setModal(null);

            if (!current) return;

            const itemDate = dateInZone(item.scheduledAt, current.timezone);
            const time = formatMinute(item.startMinute, locale);
            const sameDay = itemDate === current.date;

            cacheRef.current.delete(itemDate === current.date ? "" : itemDate);

            mutateSnapshot((snap) => {
                const others = snap.appointments.filter((entry) => entry.id !== item.id);
                const appointments = sameDay ? [...others, item] : others;

                appointments.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));

                return { ...snap, appointments };
            });

            const message =
                kind === "booked"
                    ? fill(t.toastBooked, { patient: nameOf(item.patient, locale), time })
                    : fill(t.toastRescheduled, { time });

            pushToast(
                "success",
                message,
                sameDay ? undefined : { label: t.toastViewDay, onClick: () => goToDate(itemDate) },
            );

            void load(current.date, { silent: true });
        },
        [mutateSnapshot, pushToast, goToDate, load, locale, t],
    );

    const openBook = useCallback((prefill: Prefill = {}) => {
        setMenu(null);
        setModal({ kind: "book", prefill });
    }, []);

    function openBookFromToolbar() {
        const doctor =
            doctorFilter !== ALL ? snapshot?.doctors.find((item) => item.id === doctorFilter) : undefined;

        openBook({
            doctorId: doctor?.id,
            clinicId: doctor?.clinicId ?? (clinicFilter !== ALL ? clinicFilter : undefined),
            date: snapshot?.date,
        });
    }

    const openMenu = useCallback((item: ScheduleAppointment, anchor: HTMLElement) => {
        setMenu({ item, anchor });
    }, []);

    function openDatePicker() {
        const input = dateInputRef.current;

        if (!input) return;

        try {
            input.showPicker();
        } catch {
            input.focus();
            input.click();
        }
    }

    function shiftDay(delta: number) {
        if (!activeDate || !today) return;

        const next = addDays(activeDate, delta);

        if (next < addDays(today, -365) || next > addDays(today, 180)) return;

        goToDate(next);
    }

    /* ------------------------------ menu body ------------------------------ */

    const menuItem = menu ? (snapshot?.appointments.find((entry) => entry.id === menu.item.id) ?? menu.item) : null;

    function renderMenuItems(item: ScheduleAppointment): ReactNode {
        const closeThen = (run: () => void) => () => {
            setMenu(null);
            run();
        };
        const canNoShow = snapshot !== null && snapshot.date <= nowInfo.date;
        const entries: ReactNode[] = [];

        if (item.status === "SCHEDULED" || item.status === "CONFIRMED") {
            if (isToday) {
                entries.push(
                    <MenuItemButton
                        key="checkin"
                        label={t.menuCheckIn}
                        onClick={closeThen(() => router.push(FRONT_DESK_HREF))}
                    />,
                );
            }

            if (item.status === "SCHEDULED") {
                entries.push(
                    <MenuItemButton
                        key="confirm"
                        label={t.menuConfirm}
                        onClick={closeThen(() => void changeStatus(item, "CONFIRMED"))}
                    />,
                );
            }

            if (item.paid) {
                entries.push(
                    <MenuItemButton
                        key="inclinic"
                        label={t.menuInClinic}
                        onClick={closeThen(() => void changeStatus(item, "IN_PROGRESS"))}
                    />,
                );
            }

            entries.push(
                <MenuItemButton
                    key="reschedule"
                    label={t.menuReschedule}
                    onClick={closeThen(() => setModal({ kind: "reschedule", item }))}
                />,
            );
        }

        if (item.status === "WAITING") {
            entries.push(
                <MenuItemButton
                    key="inclinic"
                    label={t.menuInClinic}
                    onClick={closeThen(() => void changeStatus(item, "IN_PROGRESS"))}
                />,
            );
        }

        if (item.status === "IN_PROGRESS" && snapshot?.canComplete) {
            entries.push(
                <MenuItemButton
                    key="complete"
                    label={t.menuComplete}
                    onClick={closeThen(() => void changeStatus(item, "COMPLETED"))}
                />,
            );
        }

        if (item.status === "SCHEDULED" || item.status === "CONFIRMED" || item.status === "WAITING") {
            entries.push(
                <MenuItemButton
                    key="cancel"
                    tone="danger"
                    label={t.menuCancel}
                    onClick={closeThen(() => setConfirmTarget({ item, next: "CANCELLED" }))}
                />,
            );

            if (canNoShow) {
                entries.push(
                    <MenuItemButton
                        key="noshow"
                        tone="danger"
                        label={t.menuNoShow}
                        onClick={closeThen(() => setConfirmTarget({ item, next: "NO_SHOW" }))}
                    />,
                );
            }
        }

        return (
            <>
                <div className="border-b border-slate-200 px-3 py-2.5 dark:border-slate-800">
                    <div className="truncate text-sm font-bold">{nameOf(item.patient, locale)}</div>
                    <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>{formatMinute(item.startMinute, locale)}</span>
                        <StatusPill status={item.status} t={t} />
                    </div>
                </div>
                <div className="p-1.5">
                    {entries.length > 0 ? (
                        entries
                    ) : (
                        <p className="px-3 py-2.5 text-sm text-slate-500 dark:text-slate-400">{t.menuNoActions}</p>
                    )}
                    {(item.status === "SCHEDULED" || item.status === "CONFIRMED") && !item.paid && (
                        <p className="px-3 pb-1 pt-2 text-[11px] leading-4 text-slate-500 dark:text-slate-400">
                            {t.menuPayFirst}
                        </p>
                    )}
                </div>
            </>
        );
    }

    /* ------------------------------- render ------------------------------- */

    return (
        <div
            dir={isRtl ? "rtl" : "ltr"}
            lang={locale}
            className="min-h-screen bg-slate-50 text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100"
        >
            <div className="flex min-h-screen">
                <ReceptionSidebar
                    locale={locale}
                    activeHref={APPOINTMENTS_HREF}
                    open={sidebarOpen}
                    onClose={() => setSidebarOpen(false)}
                />

                <main className="min-w-0 flex-1">
                    <ReceptionHeader locale={locale} onMenuOpen={() => setSidebarOpen(true)} />

                    <div className="mx-auto max-w-[1800px] space-y-5 p-4 sm:p-6 xl:p-8">
                        {/* Page header + in-page Quick Appointment */}
                        <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                            <div>
                                <div className="mb-2 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                                    <span>{t.breadcrumbRoot}</span>
                                    <span>/</span>
                                    <span className="text-teal-700 dark:text-teal-400">{t.breadcrumbPage}</span>
                                </div>
                                <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
                                    {t.pageTitle}
                                </h1>
                                <p className="mt-2 text-base text-slate-600 dark:text-slate-300">{t.subtitle}</p>
                            </div>
                        </header>

                        {/* Toolbar: date switcher, filters, view switcher, Book Appointment */}
                        <section className="flex flex-wrap items-center gap-3" aria-label={t.pageTitle}>
                            <div className="relative flex h-11 items-center rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
                                <button
                                    type="button"
                                    onClick={() => shiftDay(-1)}
                                    aria-label={t.prevDay}
                                    disabled={!activeDate}
                                    className="flex h-full w-10 items-center justify-center rounded-s-lg text-slate-600 transition hover:bg-slate-100 hover:text-teal-600 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800"
                                >
                                    <ChevronLeft className="h-5 w-5 rtl:rotate-180" />
                                </button>
                                <button
                                    type="button"
                                    onClick={openDatePicker}
                                    aria-label={t.pickDate}
                                    disabled={!activeDate}
                                    className="h-full min-w-[12rem] px-3 text-center text-base font-semibold transition hover:text-teal-600 dark:hover:text-teal-300"
                                >
                                    {activeDate ? formatDayLabel(activeDate, today, locale, t) : <Skeleton className="mx-auto h-5 w-40" />}
                                </button>
                                <input
                                    ref={dateInputRef}
                                    type="date"
                                    value={activeDate}
                                    min={today ? addDays(today, -365) : undefined}
                                    max={today ? addDays(today, 180) : undefined}
                                    onChange={(event) => {
                                        if (event.target.value) goToDate(event.target.value);
                                    }}
                                    tabIndex={-1}
                                    aria-hidden
                                    className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
                                />
                                <button
                                    type="button"
                                    onClick={() => shiftDay(1)}
                                    aria-label={t.nextDay}
                                    disabled={!activeDate}
                                    className="flex h-full w-10 items-center justify-center rounded-e-lg text-slate-600 transition hover:bg-slate-100 hover:text-teal-600 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800"
                                >
                                    <ChevronRight className="h-5 w-5 rtl:rotate-180" />
                                </button>
                            </div>

                            {today && activeDate !== today && (
                                <button type="button" onClick={() => goToDate(today)} className={`${outlineButton} h-11`}>
                                    {t.backToToday}
                                </button>
                            )}

                            <div className="w-44">
                                <SelectBox
                                    value={clinicFilter}
                                    onChange={(value) => {
                                        setClinicFilter(value);

                                        const doctor = doctorsById.get(doctorFilter);

                                        if (doctor && value !== ALL && doctor.clinicId !== value) setDoctorFilter(ALL);
                                    }}
                                    options={clinicSelectOptions}
                                    ariaLabel={t.allClinics}
                                />
                            </div>
                            <div className="w-52">
                                <SelectBox
                                    value={doctorFilter}
                                    onChange={setDoctorFilter}
                                    options={doctorSelectOptions}
                                    ariaLabel={t.allDoctors}
                                />
                            </div>
                            <div className="w-48">
                                <SelectBox
                                    value={statusFilter}
                                    onChange={(value) => setStatusFilter(value as StatusFilter)}
                                    options={statusSelectOptions}
                                    ariaLabel={t.allStatuses}
                                />
                            </div>

                            <div
                                role="tablist"
                                className="flex h-11 items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900"
                            >
                                {(
                                    [
                                        { key: "timeline" as const, label: t.viewTimeline, Icon: LayoutGrid },
                                        { key: "list" as const, label: t.viewList, Icon: List },
                                    ]
                                ).map(({ key, label, Icon }) => (
                                    <button
                                        key={key}
                                        type="button"
                                        role="tab"
                                        aria-selected={view === key}
                                        onClick={() => setView(key)}
                                        className={`inline-flex h-full items-center gap-2 rounded-md px-3 text-sm font-semibold transition ${view === key
                                            ? "bg-slate-100 text-teal-700 dark:bg-slate-800 dark:text-teal-300"
                                            : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                                            }`}
                                    >
                                        <Icon className="h-4 w-4" />
                                        <span className="hidden sm:inline">{label}</span>
                                    </button>
                                ))}
                            </div>

                            <div className="ms-auto flex items-center gap-3">
                                <button
                                    type="button"
                                    onClick={() => void load(snapshot?.date ?? selectedDate ?? undefined, { silent: true })}
                                    aria-label={t.refresh}
                                    title={t.refresh}
                                    className={`${outlineButton} h-11 w-11 px-0`}
                                >
                                    <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
                                </button>

                                <button
                                    type="button"
                                    onClick={openBookFromToolbar}
                                    className={`${tealButton} h-11 px-5`}
                                >
                                    <Plus className="h-5 w-5" />
                                    {t.bookAppointment}
                                </button>
                            </div>
                        </section>

                        {/* Search + smart filter reset */}
                        <div className="flex flex-wrap items-center gap-3">
                            <div className="relative min-w-[240px] max-w-md flex-1">
                                <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                                <input
                                    type="search"
                                    value={query}
                                    onChange={(event) => setQuery(event.target.value)}
                                    placeholder={t.searchPlaceholder}
                                    aria-label={t.searchPlaceholder}
                                    className={`${baseInput} ps-9`}
                                />
                            </div>

                            {filtersActive && (
                                <button
                                    type="button"
                                    onClick={resetFilters}
                                    className={`${outlineButton} h-11 border-teal-500/60 text-teal-700 dark:text-teal-300`}
                                >
                                    <RotateCcw className="h-4 w-4" />
                                    {t.resetFilters}
                                </button>
                            )}
                        </div>

                        {/* Summary pills */}
                        {showSkeleton ? (
                            <PillsSkeleton />
                        ) : (
                            <div className="flex flex-wrap gap-2">
                                {pills.map((pill) => {
                                    const active = statusFilter === pill.key;

                                    return (
                                        <button
                                            key={pill.key}
                                            type="button"
                                            onClick={() => setStatusFilter(active ? ALL : pill.key)}
                                            aria-pressed={active}
                                            className={`inline-flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-semibold transition ${active
                                                ? "border-teal-500 bg-teal-500/10 text-teal-700 dark:text-teal-300"
                                                : "border-slate-200 bg-white text-slate-700 hover:border-teal-500/60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                                }`}
                                        >
                                            <span className={`h-2 w-2 rounded-full ${pill.dot}`} />
                                            {pill.label}
                                            <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] dark:bg-slate-800" dir="ltr">
                                                {pill.count}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {/* Body */}
                        {loadError && !snapshot ? (
                            <div className={`${cardSurface} flex flex-col items-center gap-3 px-6 py-14 text-center`}>
                                <CircleAlert className="h-10 w-10 text-rose-500" strokeWidth={1.5} />
                                <p className="text-base font-semibold">{t.loadFailed}</p>
                                <p className="text-sm text-slate-500 dark:text-slate-400">{loadError}</p>
                                <button
                                    type="button"
                                    onClick={() => void load(selectedDate ?? undefined)}
                                    className={`${tealButton} h-11`}
                                >
                                    <RefreshCw className="h-4 w-4" />
                                    {t.retry}
                                </button>
                            </div>
                        ) : showSkeleton ? (
                            view === "timeline" ? <TimelineSkeleton /> : <ListSkeleton />
                        ) : view === "timeline" ? (
                            gridModel ? (
                                <TimelineView
                                    t={t}
                                    locale={locale}
                                    grid={gridModel}
                                    snapshot={snapshot}
                                    clinicNames={clinicNames}
                                    matches={matches}
                                    hasFilter={showInactive}
                                    busyId={busyId}
                                    nowMinute={nowInfo.minute}
                                    isToday={isToday}
                                    onOpen={openMenu}
                                    onBook={openBook}
                                />
                            ) : (
                                <div className={`${cardSurface} flex flex-col items-center gap-2 px-6 py-14 text-center`}>
                                    <CalendarClock className="h-10 w-10 text-slate-400" strokeWidth={1.5} />
                                    <h3 className="text-base font-semibold">{t.emptyTimelineTitle}</h3>
                                    <p className="text-sm text-slate-500 dark:text-slate-400">{t.emptyTimelineBody}</p>
                                    {filtersActive && (
                                        <button type="button" onClick={resetFilters} className={`${outlineButton} mt-2 h-10`}>
                                            <RotateCcw className="h-4 w-4" />
                                            {t.resetFilters}
                                        </button>
                                    )}
                                </div>
                            )
                        ) : (
                            <ListView
                                t={t}
                                locale={locale}
                                items={listItems}
                                page={page}
                                clinicNames={clinicNames}
                                doctorsById={doctorsById}
                                busyId={busyId}
                                onPage={setPage}
                                onOpen={openMenu}
                            />
                        )}

                        {/* Legend */}
                        <footer className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-1 text-sm text-slate-600 dark:text-slate-300">
                            <LegendItem dot="bg-teal-500" label={t.legendCheckedIn} />
                            <LegendItem dot="bg-blue-500" label={t.legendScheduled} />
                            <LegendItem dot="bg-violet-500" label={t.legendInClinic} />
                            <LegendItem dot="bg-amber-500" label={t.legendNphies} />
                            <span className="inline-flex items-center gap-2">
                                <span
                                    style={OFF_SHIFT_STYLE}
                                    className="h-4 w-6 rounded border border-slate-300 bg-slate-100 dark:border-slate-700 dark:bg-slate-800"
                                />
                                {t.legendOffShift}
                            </span>
                        </footer>
                    </div>
                </main>
            </div>

            {/* Row action menu */}
            {menu && menuItem && (
                <FloatingMenu anchor={menu.anchor} isRtl={isRtl} onClose={() => setMenu(null)}>
                    {renderMenuItems(menuItem)}
                </FloatingMenu>
            )}

            {/* Book / reschedule modal */}
            <AnimatePresence>
                {modal && snapshot && (
                    <BookingModal
                        key={modal.kind === "reschedule" ? `reschedule-${modal.item.id}` : "book"}
                        t={t}
                        locale={locale}
                        isRtl={isRtl}
                        snapshot={snapshot}
                        prefill={modal.kind === "book" ? modal.prefill : { date: snapshot.date }}
                        reschedule={modal.kind === "reschedule" ? modal.item : null}
                        onClose={() => setModal(null)}
                        onDone={handleDone}
                    />
                )}
            </AnimatePresence>

            {/* Cancel / no-show confirmation */}
            <AnimatePresence>
                {confirmTarget && (
                    <ConfirmModal
                        t={t}
                        locale={locale}
                        isRtl={isRtl}
                        target={confirmTarget}
                        busy={confirmBusy}
                        onConfirm={() => void confirmStatus()}
                        onClose={() => setConfirmTarget(null)}
                    />
                )}
            </AnimatePresence>

            {/* Toasts */}
            <div
                className="pointer-events-none fixed bottom-4 end-4 z-[200] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
                aria-live="polite"
            >
                {toasts.map((toast) => (
                    <div
                        key={toast.id}
                        role="status"
                        className={`pointer-events-auto flex items-start gap-3 rounded-xl border px-4 py-3 text-sm shadow-xl ${toast.kind === "success"
                            ? "border-emerald-500/40 bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                            : toast.kind === "error"
                                ? "border-rose-500/40 bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                                : "border-slate-300 bg-white text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                            }`}
                    >
                        {toast.kind === "success" ? (
                            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
                        ) : toast.kind === "error" ? (
                            <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-500" />
                        ) : (
                            <Info className="mt-0.5 h-5 w-5 shrink-0 text-teal-500" />
                        )}
                        <div className="min-w-0 flex-1">
                            <p>{toast.message}</p>
                            {toast.action && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        toast.action?.onClick();
                                        dismissToast(toast.id);
                                    }}
                                    className="mt-1 text-sm font-semibold text-teal-600 hover:underline dark:text-teal-300"
                                >
                                    {toast.action.label}
                                </button>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => dismissToast(toast.id)}
                            aria-label={t.close}
                            className="rounded p-0.5 text-slate-400 transition hover:text-slate-700 dark:hover:text-slate-200"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                ))}
            </div>
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* Module-level helpers used by the page component                    */
/* ------------------------------------------------------------------ */

function dateInZone(iso: string, timeZone: string): string {
    try {
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        }).formatToParts(new Date(iso));
        const read = (type: Intl.DateTimeFormatPartTypes): string =>
            parts.find((part) => part.type === type)?.value ?? "00";

        return `${read("year")}-${read("month")}-${read("day")}`;
    } catch {
        return iso.slice(0, 10);
    }
}

function LegendItem({ dot, label }: { dot: string; label: string }) {
    return (
        <span className="inline-flex items-center gap-2">
            <span className={`h-2.5 w-2.5 rounded-full ${dot}`} />
            {label}
        </span>
    );
}