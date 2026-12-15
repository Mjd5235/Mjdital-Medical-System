import { getLocale } from "@/lib/i18n/get-locale";
import Billing from "./billing";

export const instant = false;

export default async function ReceptionFrontDeskPage() {
    const locale = await getLocale();

    return <Billing initialLocale={locale} />;
}