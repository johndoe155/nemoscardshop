import { z } from "zod";
import { assertRateLimit } from "@/lib/rateLimit";
import { SITE_MEDIA_BUCKET, createSignedUploadUrl, objectPath } from "@/lib/storage";
import { recordSignedUpload } from "@/lib/db/signedUploads";
import { SITE_MEDIA_MAP } from "@/lib/site/registry";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { badRequest, ok, parse, readJson } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/svg+xml"]);
const EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif", "image/svg+xml": "svg",
};

const schema = z.object({
  /** Registry slot key (the default public path). */
  key: z.string().min(1).max(300),
  contentType: z.string().min(3).max(80),
  // 20 MB — matches the site-media bucket limit
  sizeBytes: z.coerce.number().int().positive().max(20 * 1024 * 1024, "Keep it under 20 MB"),
});

/**
 * POST /api/admin/site-content/upload-url — mint a signed upload URL for the PUBLIC site-media
 * bucket so the admin's replacement image goes straight to storage. The returned object path is
 * then registered with POST /api/admin/site-content/media, which verifies it exists before the
 * override goes live. SVG is allowed because several brand slots are vector art.
 */
export const POST = adminRoute(async (req, _ctx, authed) => {
  await requireOwnerApi();
  await assertRateLimit("admin", authed.admin.id);
  const body = parse(schema, await readJson(req));
  if (!SITE_MEDIA_MAP[body.key]) throw badRequest("That isn't a site image slot", { key: "Unknown slot" });

  const type = body.contentType.split(";")[0].trim().toLowerCase();
  if (!ALLOWED.has(type)) {
    throw badRequest("Images only: JPG, PNG, WEBP, GIF, AVIF or SVG", { contentType: "Unsupported image type" });
  }

  const path = objectPath("site", EXT[type]);
  const { signedUrl, token, path: finalPath } = await createSignedUploadUrl(SITE_MEDIA_BUCKET(), path);
  await recordSignedUpload(SITE_MEDIA_BUCKET(), finalPath);
  return ok({ signedUrl, token, path: finalPath, method: "PUT", bucket: SITE_MEDIA_BUCKET() });
});
