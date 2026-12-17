import { z } from "zod";
import { revalidateTag } from "next/cache";
import { CONTENT_TAG, deleteMediaOverride, upsertMediaOverride } from "@/lib/db/siteContent";
import { writeAudit } from "@/lib/db/audit";
import { SITE_MEDIA_BUCKET, objectExists, publicUrl, removeObjectQuietly } from "@/lib/storage";
import { markSignedUploadRegistered } from "@/lib/db/signedUploads";
import { SITE_MEDIA_MAP } from "@/lib/site/registry";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { badRequest, ok, parse, readJson } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const SITE_PATH_PATTERN = /^site\/\d{4}\/\d{2}\/[0-9a-fA-F-]{36}\.(png|jpg|webp|gif|avif|svg)$/;

const postSchema = z.object({
  /** Registry slot key (the default public path). */
  key: z.string().min(1).max(300),
  /** Object path in the site-media bucket returned by /upload-url. */
  path: z.string().regex(SITE_PATH_PATTERN, "That upload reference looks off. Attach the image again"),
  alt: z.string().max(200).optional().nullable(),
});

const deleteSchema = z.object({
  key: z.string().min(1).max(300),
});

/**
 * POST /api/admin/site-content/media — register an uploaded replacement for a site image slot.
 * The object is verified to exist in OUR site-media bucket before the override goes live; the
 * slot keeps rendering the default until this succeeds.
 */
export const POST = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const body = parse(postSchema, await readJson(req));
  if (!SITE_MEDIA_MAP[body.key]) throw badRequest("That isn't a site image slot", { key: "Unknown slot" });

  const exists = await objectExists(SITE_MEDIA_BUCKET(), body.path).catch(() => false);
  if (!exists) throw badRequest("That upload hasn't finished landing yet. Try again in a moment", { path: "File not found in storage" });

  const url = publicUrl(SITE_MEDIA_BUCKET(), body.path);
  const row = await upsertMediaOverride({ key: body.key, url, storageBucket: SITE_MEDIA_BUCKET(), storagePath: body.path, alt: body.alt?.trim() || null, adminId: authed.admin.id });
  revalidateTag(CONTENT_TAG, "max");
  await markSignedUploadRegistered(SITE_MEDIA_BUCKET(), body.path).catch(() => undefined);
  await writeAudit({ actor: authed.admin, action: "site_media.replace", entityType: "site_media", entityId: row.key, entityLabel: SITE_MEDIA_MAP[row.key].label, after: { url: row.url }, ipHash });
  return ok({ override: row });
});

/**
 * DELETE /api/admin/site-content/media?key= — revert a slot to its built-in image. Removes the
 * override row (the site renders the default again immediately) and deletes the uploaded object
 * if — and only if — it lives in our site-media bucket.
 */
export const DELETE = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const key = new URL(req.url).searchParams.get("key") ?? "";
  const body = parse(deleteSchema, { key });
  if (!SITE_MEDIA_MAP[body.key]) throw badRequest("That isn't a site image slot", { key: "Unknown slot" });

  const removed = await deleteMediaOverride(body.key);
  revalidateTag(CONTENT_TAG, "max");
  if (removed?.storage_bucket === SITE_MEDIA_BUCKET() && removed.storage_path) {
    // Best effort: the override row is already gone and the site renders the default again, so a
    // Storage hiccup here must not turn a successful revert into a 500.
    await removeObjectQuietly(SITE_MEDIA_BUCKET(), removed.storage_path);
  }
  await writeAudit({ actor: authed.admin, action: "site_media.revert", entityType: "site_media", entityId: body.key, entityLabel: SITE_MEDIA_MAP[body.key].label, ipHash });
  return ok({ reverted: body.key });
});
