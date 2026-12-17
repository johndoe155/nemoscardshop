import "server-only";
import { unstable_cache } from "next/cache";
import { db, DbError } from "@/lib/db/client";
import { defaultClaimValues, SITE_CLAIM_MAP, SITE_MEDIA_MAP } from "@/lib/site/registry";

/**
 * Server-side access to site_claims + site_media_overrides. Every read that feeds the PUBLIC site
 * merges the registry defaults, so a missing row or an empty table renders today's content.
 * Admin writes go through the /api/admin/site-content routes (session + audit).
 */

export interface ClaimRow { key: string; value: string; updated_at: string; updated_by: string | null }
export interface MediaOverrideRow { key: string; url: string; storage_bucket: string | null; storage_path: string | null; alt: string | null; updated_at: string; updated_by: string | null }

/**
 * Public content reads are wrapped in `unstable_cache`.
 *
 * `generateMetadata()` in the root layout reads claims + media, which made EVERY page in the site
 * dynamic — including fully static marketing pages — because Next cannot statically render a page
 * whose metadata depends on an uncached database call. Caching these two reads under a tag (which
 * the admin writers invalidate) lets the marketing surface prerender again while the admin still
 * sees its own writes immediately (admin pages read the same functions but revalidate their own
 * path on save, and the tag is busted on every write).
 */
export const CONTENT_TAG = "site-content";

const cachedClaims = unstable_cache(readClaims, ["site-claims"], { tags: [CONTENT_TAG], revalidate: 300 });
const cachedMedia = unstable_cache(readMedia, ["site-media"], { tags: [CONTENT_TAG], revalidate: 300 });

export async function getClaimValues(): Promise<Record<string, string>> {
  return cachedClaims();
}

async function readClaims(): Promise<Record<string, string>> {

  const merged = defaultClaimValues();
  const { data, error } = await db().from("site_claims").select("key, value");
  if (error) throw new DbError(error.message, error.code, error.hint);
  for (const row of data ?? []) {
    if (row.key in merged && typeof row.value === "string" && row.value.length > 0) merged[row.key] = row.value;
  }
  return merged;
}

/** Public read: default path -> override URL (only overridden slots are present). */
export async function getMediaOverrideUrls(): Promise<Record<string, string>> {
  return cachedMedia();
}

async function readMedia(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const { data, error } = await db().from("site_media_overrides").select("key, url");
  if (error) throw new DbError(error.message, error.code, error.hint);
  for (const row of data ?? []) {
    if (SITE_MEDIA_MAP[row.key] && typeof row.url === "string" && row.url.length > 0) out[row.key] = row.url;
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Admin reads (raw rows, for the /admin/content UI)
 * ------------------------------------------------------------------ */

export async function listClaimRows(): Promise<ClaimRow[]> {
  const { data, error } = await db().from("site_claims").select("*");
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data ?? [];
}

export async function listMediaOverrideRows(): Promise<MediaOverrideRow[]> {
  const { data, error } = await db().from("site_media_overrides").select("*").order("key");
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data ?? [];
}

/* ------------------------------------------------------------------ *
 * Admin writes
 * ------------------------------------------------------------------ */

export async function setClaimValue(key: string, value: string, adminId: string): Promise<ClaimRow> {
  const def = SITE_CLAIM_MAP[key];
  if (!def) throw new DbError(`Unknown claim key ${key}`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > def.maxLength) {
    throw new DbError(`Value must be 1–${def.maxLength} characters`);
  }
  const { data, error } = await db()
    .from("site_claims")
    .upsert({ key, value: trimmed, updated_by: adminId, updated_at: new Date().toISOString() }, { onConflict: "key" })
    .select("*")
    .single();
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data as ClaimRow;
}

export async function resetClaimToDefault(key: string, adminId: string): Promise<ClaimRow> {
  const def = SITE_CLAIM_MAP[key];
  if (!def) throw new DbError(`Unknown claim key ${key}`);
  return setClaimValue(key, def.defaultValue, adminId);
}

export async function upsertMediaOverride(input: {
  key: string;
  url: string;
  storageBucket: string;
  storagePath: string;
  alt: string | null;
  adminId: string;
}): Promise<MediaOverrideRow> {
  if (!SITE_MEDIA_MAP[input.key]) throw new DbError(`Unknown media slot ${input.key}`);
  const { data, error } = await db()
    .from("site_media_overrides")
    .upsert(
      {
        key: input.key,
        url: input.url,
        storage_bucket: input.storageBucket,
        storage_path: input.storagePath,
        alt: input.alt,
        updated_by: input.adminId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "key" }
    )
    .select("*")
    .single();
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data as MediaOverrideRow;
}

export async function deleteMediaOverride(key: string): Promise<MediaOverrideRow | null> {
  const { data, error } = await db().from("site_media_overrides").delete().eq("key", key).select("*").maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  return (data as MediaOverrideRow | null) ?? null;
}
