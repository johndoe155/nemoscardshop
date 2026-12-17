import "server-only";
import { db, DbError } from "./client";
import { env } from "@/lib/env";

/**
 * Ledger of every signed upload URL this shop hands out.
 *
 * The signed-URL flow lets a browser push a file straight into a bucket; the object only becomes
 * "known" when something registers it (an `artwork_assets` row, a gallery item, a site-media
 * override). An object that is uploaded but never registered — the customer abandons the form, the
 * registration request fails, a script mints URLs and never follows through — was invisible to the
 * orphan sweep, which only ever looked at `artwork_assets`. Those objects stayed in the bucket for
 * ever: free storage for anyone who asked for an upload URL.
 *
 * Every minted URL is recorded here, and the retention job deletes anything still unregistered past
 * the orphan TTL. The sweep re-checks the three tables that can reference an object before it
 * deletes, so a missed `registered_at` stamp can never take a live image down.
 */

export async function recordSignedUpload(bucket: string, path: string): Promise<void> {
  const { error } = await db()
    .from("signed_uploads")
    .upsert({ bucket, path, registered_at: null, swept_at: null }, { onConflict: "bucket,path" });
  if (error) throw new DbError(`recordSignedUpload: ${error.message}`, error.code, error.hint, error.details);
}

export async function markSignedUploadRegistered(bucket: string, path: string): Promise<void> {
  const { error } = await db().from("signed_uploads").update({ registered_at: new Date().toISOString() }).eq("bucket", bucket).eq("path", path);
  // A missing row means the URL was minted before this table existed, or the insert failed: nothing
  // to mark, and the reference check in the sweep covers the object either way.
  if (error) throw new DbError(`markSignedUploadRegistered: ${error.message}`, error.code, error.hint, error.details);
}

export interface StaleSignedUpload {
  bucket: string;
  path: string;
}

/** Uploads that were never registered and are older than the orphan TTL. */
export async function findStaleSignedUploads(olderThanHours = env().ORPHAN_UPLOAD_TTL_HOURS, limit = 200): Promise<StaleSignedUpload[]> {
  const cutoff = new Date(Date.now() - olderThanHours * 3_600_000).toISOString();
  const { data, error } = await db()
    .from("signed_uploads")
    .select("bucket, path")
    .is("registered_at", null)
    .is("swept_at", null)
    .lt("created_at", cutoff)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) throw new DbError(`findStaleSignedUploads: ${error.message}`, error.code, error.hint, error.details);
  return (data ?? []).map((row) => ({ bucket: row.bucket as string, path: row.path as string }));
}

/**
 * Is this object referenced by anything?
 *
 * The ledger's `registered_at` is a convenience; this is the authority. A registration that
 * succeeded while its ledger update failed must not be swept, so every candidate is checked against
 * the table that could own it.
 *
 * Every check is scoped to the object's bucket and uses an equality filter, never an interpolated
 * `.or()` string: the gallery lookup used to match `storage_path` / `poster_path` in ANY bucket (so
 * an unrelated object with the same path kept a dead upload alive) and built its filter by pasting
 * the path into PostgREST's expression grammar, which a path containing `,` or `.` would break.
 */
export async function isSignedUploadReferenced(bucket: string, path: string): Promise<boolean> {
  const supabase = db();
  const head = { count: "exact" as const, head: true };
  const [artwork, galleryMedia, galleryPoster, media] = await Promise.all([
    supabase.from("artwork_assets").select("id", head).eq("storage_bucket", bucket).eq("storage_path", path),
    supabase.from("gallery_items").select("id", head).eq("storage_bucket", bucket).eq("storage_path", path),
    // A poster frame is a gallery-bucket object as well; `poster_path` has no bucket column of its
    // own, so the row's bucket is the one that counts.
    supabase.from("gallery_items").select("id", head).eq("storage_bucket", bucket).eq("poster_path", path),
    supabase.from("site_media_overrides").select("key", head).eq("storage_bucket", bucket).eq("storage_path", path),
  ]);
  for (const result of [artwork, galleryMedia, galleryPoster, media]) {
    if (result.error) throw new DbError(`isSignedUploadReferenced: ${result.error.message}`, result.error.code, result.error.hint, result.error.details);
    if ((result.count ?? 0) > 0) return true;
  }
  return false;
}

/** Marks a candidate handled — swept, or found to be referenced after all. */
export async function markSignedUploadSwept(bucket: string, path: string, registered = false): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await db()
    .from("signed_uploads")
    .update(registered ? { registered_at: now, swept_at: now } : { swept_at: now })
    .eq("bucket", bucket)
    .eq("path", path);
  if (error) throw new DbError(`markSignedUploadSwept: ${error.message}`, error.code, error.hint, error.details);
}

export async function pruneSignedUploads(olderThanDays = 30): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanDays * 86_400_000).toISOString();
  const { data, error } = await db().from("signed_uploads").delete().lt("created_at", cutoff).not("swept_at", "is", null).select("path");
  if (error) throw new DbError(`pruneSignedUploads: ${error.message}`, error.code, error.hint, error.details);
  return (data ?? []).length;
}
