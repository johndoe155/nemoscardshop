import "server-only";
import type { StorageError } from "@supabase/storage-js";
import { db } from "@/lib/db/client";
import { env } from "@/lib/env";

/**
 * Supabase Storage access — SERVER ONLY.
 *
 *   customer-artwork  private bucket: customer uploads live here; the admin downloads them through
 *                    short-lived signed URLs. Nothing in this bucket is publicly readable.
 *   gallery-media     public bucket: finished-card photos published from /admin/gallery.
 */

export class StorageFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageFailure";
  }
}

function fail(op: string, error: StorageError | null): never {
  throw new StorageFailure(`${op}: ${error?.message ?? "unknown storage error"}`);
}

export const ARTWORK_BUCKET = () => env().SUPABASE_ARTWORK_BUCKET;
export const GALLERY_BUCKET = () => env().SUPABASE_GALLERY_BUCKET;
export const SITE_MEDIA_BUCKET = () => env().SUPABASE_SITE_MEDIA_BUCKET;

/** Deterministic, collision-free object path: `<prefix>/<yyyy>/<mm>/<uuid>.<ext>`. */
export function objectPath(prefix: string, ext: string, id: string = crypto.randomUUID()): string {
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const safeExt = ext.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 5) || "bin";
  return `${prefix}/${yyyy}/${mm}/${id}.${safeExt}`;
}

export async function putObject(
  bucket: string,
  path: string,
  body: ArrayBuffer | Uint8Array | Blob,
  contentType: string
): Promise<{ path: string }> {
  const { error } = await db().storage.from(bucket).upload(path, body as Blob, {
    contentType,
    cacheControl: "3600",
    upsert: false,
  });
  if (error) fail(`upload to ${bucket}`, error);
  return { path };
}

/** Download a private object fully into memory (uploads are capped at 10 MB). */
export async function downloadObject(bucket: string, path: string): Promise<Uint8Array> {
  const { data, error } = await db().storage.from(bucket).download(path);
  if (error || !data) throw new StorageFailure(`download ${bucket}/${path}: ${error?.message ?? "no data returned"}`);
  const buffer = await data.arrayBuffer();
  return new Uint8Array(buffer);
}

/** Short-lived download URL for a private object (admin artwork download). */
export async function createSignedUrl(bucket: string, path: string, expiresIn = env().SUPABASE_SIGNED_URL_TTL): Promise<string> {
  const { data, error } = await db().storage.from(bucket).createSignedUrl(path, expiresIn);
  if (error || !data) fail(`sign ${bucket}/${path}`, error);
  return data.signedUrl;
}

/**
 * Signed upload URL: lets the admin browser push a (potentially large) photo straight to Storage
 * without streaming through a serverless function. The returned `signedUrl` is a PUT endpoint that
 * accepts the same multipart body supabase-js sends (field `cacheControl` + the file).
 */
export async function createSignedUploadUrl(
  bucket: string,
  path: string
): Promise<{ signedUrl: string; token: string; path: string }> {
  const { data, error } = await db().storage.from(bucket).createSignedUploadUrl(path, { upsert: false });
  if (error || !data) fail(`create signed upload URL for ${bucket}/${path}`, error);
  return data;
}

export async function objectExists(bucket: string, path: string): Promise<boolean> {
  const { data, error } = await db().storage.from(bucket).exists(path);
  if (error) fail(`stat ${bucket}/${path}`, error);
  return Boolean(data);
}

/**
 * Deletes an object and THROWS unless the only problem is that it is already gone.
 *
 * This used to log a warning and resolve. The retention job treats "no exception" as "deleted", so
 * a Storage outage (bad service-role key, 5xx, network) marked every queued deletion done while the
 * customer's artwork stayed in the bucket for ever — the opposite of the retention promise. The
 * queue now retries anything that throws.
 */
export async function removeObject(bucket: string, path: string): Promise<void> {
  const { error } = await db().storage.from(bucket).remove([path]);
  if (!error) return;
  // A missing object is the desired end state, not a failure.
  if (error.status === 404 || /not found/i.test(error.message)) return;
  fail(`remove ${bucket}/${path}`, error);
}

/**
 * Best-effort delete for cleanup paths where the caller is about to report a different, more useful
 * error (an upload that failed validation, a reverted site-media slot). Never throws.
 */
export async function removeObjectQuietly(bucket: string, path: string): Promise<void> {
  try {
    await removeObject(bucket, path);
  } catch (err) {
    console.warn(`[storage] best-effort remove ${bucket}/${path} failed`, err);
  }
}

export function publicUrl(bucket: string, path: string): string {
  const base = env().SUPABASE_URL;
  if (!base) return "";
  return `${base}/storage/v1/object/public/${bucket}/${path}`;
}
