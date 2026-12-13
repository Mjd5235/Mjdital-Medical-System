import { getLocale } from "@/lib/i18n/get-locale";
import Appointments from "./appointments";

export const instant = false;

export default async function ReceptionFrontDeskPage() {
    const locale = await getLocale();

    return <Appointments initialLocale={locale} />;
}