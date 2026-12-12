// src/lib/branding/logo.ts
/**
 * Resolves an organization's clinic logo from the private/public `center-branding` bucket.
 * Server-side only (uses SUPABASE_SERVICE_ROLE_KEY). Never import this from a client component.
 *
 * Resolution order (always tenant-scoped: the storage path must start with `<organizationId>/`):
 *   1. CenterSettings.logoUrl for the organization. It may be a public URL, a signed URL,
 *      an authenticated URL or a bare storage path; it is normalised to `<organizationId>/<file>`.
 *   2. If that file is missing (or no logo is saved), the newest `logo-*` file inside the
 *      `center-branding/<organizationId>/` folder.
 *
 * The found file is returned as a `data:` URI when it is small (works in a private bucket and in
 * print / PDF with no extra request), otherwise as a signed URL, otherwise as a public URL.
 * Returns null when there is no usable logo, so the UI falls back to the clinic monogram.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/db/prisma";

export const BRANDING_BUCKET = "center-branding";

const INLINE_MAX_BYTES = 350 * 1024;
const SIGNED_URL_TTL_SECONDS = 60 * 60;
const HIT_TTL_MS = 60_000;
const MISS_TTL_MS = 15_000;
const LOGO_FILE_PATTERN = /^logo-[0-9a-f-]{36}\.(png|jpe?g|webp)$/i;

const MIME_BY_EXTENSION: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
};

export interface ResolvedOrganizationLogo {
    /** `data:` URI, signed URL or public URL, ready for an <img src>. */
    url: string;
    /** Storage path inside the bucket: `<organizationId>/<file>`. */
    path: string;
    inlined: boolean;
}

let storageClient: SupabaseClient | null = null;

function getStorageClient(): SupabaseClient {
    if (storageClient) return storageClient;

    const url = process.env["NEXT_PUBLIC_SUPABASE_URL"] ?? process.env["SUPABASE_URL"];
    const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];

    if (!url || !key) {
        throw new Error("Supabase storage is not configured.");
    }

    storageClient = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
    });

    return storageClient;
}

/** Accepts a public / signed / authenticated URL or a bare path and returns `<org>/<file>` or null. */
function extractStoragePath(raw: string, organizationId: string): string | null {
    let value = raw.trim();

    if (value === "") return null;

    if (/^https?:\/\//i.test(value)) {
        let pathname: string;

        try {
            pathname = decodeURIComponent(new URL(value).pathname);
        } catch {
            return null;
        }

        const marker = `/${BRANDING_BUCKET}/`;
        const index = pathname.indexOf(marker);

        if (index === -1) return null;

        value = pathname.slice(index + marker.length);
    } else {
        value = (value.split("?")[0] ?? "").replace(/^\/+/, "");

        if (value.startsWith(`${BRANDING_BUCKET}/`)) {
            value = value.slice(BRANDING_BUCKET.length + 1);
        }
    }

    const segments = value.split("/");

    if (segments.length !== 2 || segments[0] !== organizationId) return null;

    const file = segments[1] ?? "";

    if (file === "" || file === "." || file === "..") return null;

    return `${organizationId}/${file}`;
}

async function materialize(path: string): Promise<ResolvedOrganizationLogo | null> {
    const extension = (path.split(".").pop() ?? "").toLowerCase();
    const mime = MIME_BY_EXTENSION[extension];

    if (!mime) return null;

    const bucket = getStorageClient().storage.from(BRANDING_BUCKET);
    const { data: blob, error } = await bucket.download(path);

    if (error || !blob || blob.size === 0) return null;

    if (blob.size <= INLINE_MAX_BYTES) {
        const bytes = Buffer.from(await blob.arrayBuffer());

        return { path, url: `data:${mime};base64,${bytes.toString("base64")}`, inlined: true };
    }

    const signed = await bucket.createSignedUrl(path, SIGNED_URL_TTL_SECONDS);

    if (signed.data?.signedUrl) {
        return { path, url: signed.data.signedUrl, inlined: false };
    }

    const { data: publicData } = bucket.getPublicUrl(path);

    return publicData.publicUrl ? { path, url: publicData.publicUrl, inlined: false } : null;
}

async function findNewestLogoPath(organizationId: string): Promise<string | null> {
    const { data, error } = await getStorageClient()
        .storage.from(BRANDING_BUCKET)
        .list(organizationId, { limit: 100, sortBy: { column: "created_at", order: "desc" } });

    if (error || !data) return null;

    const match = data.find((entry) => LOGO_FILE_PATTERN.test(entry.name));

    return match ? `${organizationId}/${match.name}` : null;
}

const cache = new Map<string, { expiresAt: number; value: ResolvedOrganizationLogo | null }>();

export async function resolveOrganizationLogo(
    organizationId: string,
): Promise<ResolvedOrganizationLogo | null> {
    const cached = cache.get(organizationId);

    if (cached && cached.expiresAt > Date.now()) return cached.value;

    let value: ResolvedOrganizationLogo | null = null;

    try {
        const settings = await prisma.centerSettings.findUnique({
            where: { organizationId },
            select: { logoUrl: true },
        });

        const savedPath = settings?.logoUrl
            ? extractStoragePath(settings.logoUrl, organizationId)
            : null;

        if (savedPath) value = await materialize(savedPath);

        if (!value) {
            const newest = await findNewestLogoPath(organizationId);

            if (newest && newest !== savedPath) value = await materialize(newest);
        }
    } catch (error) {
        console.error("[resolveOrganizationLogo]", error);
        value = null;
    }

    cache.set(organizationId, {
        value,
        expiresAt: Date.now() + (value ? HIT_TTL_MS : MISS_TTL_MS),
    });

    return value;
}

export async function resolveOrganizationLogoUrl(organizationId: string): Promise<string | null> {
    return (await resolveOrganizationLogo(organizationId))?.url ?? null;
}

export function clearOrganizationLogoCache(organizationId: string): void {
    cache.delete(organizationId);
}