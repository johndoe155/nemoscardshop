import { z } from "zod";
import { GALLERY_BUCKET, createSignedUploadUrl, objectPath } from "@/lib/storage";
import { recordSignedUpload } from "@/lib/db/signedUploads";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { badRequest, ok, parse, readJson } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "video/mp4", "video/webm", "video/quicktime"]);
const EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};

const schema = z.object({
  filename: z.string().min(1).max(200),
  contentType: z.string().min(3).max(80),
  sizeBytes: z.coerce.number().int().positive().max(200 * 1024 * 1024).optional(),
});

/**
 * POST /api/admin/gallery/upload-url — mint a signed upload URL so the admin browser can push a
 * (large) photo straight into the public gallery bucket without streaming through a serverless
 * function. Upload with:  PUT <signedUrl>  body = FormData { cacheControl: "3600", "": file }.
 */
export const POST = adminRoute(async (req) => {
  await requireOwnerApi();
  const body = parse(schema, await readJson(req));
  const type = body.contentType.split(";")[0].trim().toLowerCase();
  if (!ALLOWED.has(type)) throw badRequest(`Unsupported media type ${type}`, { contentType: "Use JPG, PNG, WEBP, GIF, AVIF, MP4, WEBP or MOV" });

  const path = objectPath("gallery", EXT[type]);
  const { signedUrl, token, path: finalPath } = await createSignedUploadUrl(GALLERY_BUCKET(), path);
  await recordSignedUpload(GALLERY_BUCKET(), finalPath);
  return ok({ signedUrl, token, path: finalPath, method: "PUT", bucket: GALLERY_BUCKET() });
});
