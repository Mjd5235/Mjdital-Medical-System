// app/(reception)/reception/dashboard/FrontDeskExtras.ts
// Bilingual (EN / العربية) strings for the "In Clinic" workflow and the NPHIES claim status shown
// on the Front Desk page. Kept next to FrontDeskShared.tsx.
import type { ClaimStatusValue } from "./actions";

export const extras = {
    en: {
        markInClinic: "Mark In Clinic",
        markCompleted: "Complete visit",
        toastInClinic: "Patient marked In Clinic.",
        toastCompleted: "Visit completed.",
        claimStatusLabels: {
            UNDER_REVIEW: "Claim under review",
            APPROVED: "Claim accepted",
            PARTIALLY_APPROVED: "Claim partially accepted",
            REJECTED: "Claim rejected",
            FAILED: "Claim not sent",
        } satisfies Record<ClaimStatusValue, string>,
        retryClaim: "Retry claim",
        toastClaimSubmitted: "NPHIES claim #{ref} submitted — {status}.",
        toastClaimFailed:
            "Payment received, but the NPHIES claim could not be sent. Use “Retry claim”.",
        toastClaimRetried: "NPHIES claim #{ref} submitted — {status}.",
        toastClaimRetryFailed: "The claim could not be sent. Try again shortly.",
    },
    ar: {
        markInClinic: "إدخال إلى العيادة",
        markCompleted: "إنهاء الزيارة",
        toastInClinic: "تم تسجيل المريض في العيادة.",
        toastCompleted: "تم إنهاء الزيارة.",
        claimStatusLabels: {
            UNDER_REVIEW: "المطالبة قيد المراجعة",
            APPROVED: "المطالبة مقبولة",
            PARTIALLY_APPROVED: "المطالبة مقبولة جزئياً",
            REJECTED: "المطالبة مرفوضة",
            FAILED: "لم تُرسل المطالبة",
        } satisfies Record<ClaimStatusValue, string>,
        retryClaim: "إعادة إرسال المطالبة",
        toastClaimSubmitted: "تم إرسال مطالبة نفيس #{ref} — {status}.",
        toastClaimFailed:
            "تم استلام الدفع، لكن تعذّر إرسال مطالبة نفيس. استخدم «إعادة إرسال المطالبة».",
        toastClaimRetried: "تم إرسال مطالبة نفيس #{ref} — {status}.",
        toastClaimRetryFailed: "تعذّر إرسال المطالبة. حاول مرة أخرى بعد قليل.",
    },
} as const;