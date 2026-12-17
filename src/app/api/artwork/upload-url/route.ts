import { z } from "zod";
import { assertRateLimit } from "@/lib/rateLimit";
import { ARTWORK_BUCKET, createSignedUploadUrl, objectPath } from "@/lib/storage";
import { recordSignedUpload } from "@/lib/db/signedUploads";
import { ApiError, badRequest, getClientIp, ok, parse, readJson, route, serviceUnavailable } from "@/lib/api/http";
import { verifyTurnstile } from "@/lib/turnstile";
import {
  ALLOWED_IMAGE_TYPES,
  MAX_IMAGE_DIMENSION,
  MAX_UPLOAD_BYTES,
  MIN_UPLOAD_MIN_SIDE,
  isAllowedImageType,
  normalizeImageContentType,
  printFloorMessage,
} from "@/lib/artworkPolicy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const schema = z.object({
  filename: z.string().max(200).optional().nullable(),
  contentType: z.string().min(3).max(80),
  sizeBytes: z.coerce.number().int().positive().max(MAX_UPLOAD_BYTES, `Image is larger than 10 MB`),
  // Client-measured at preview time; re-verified server-side from the actual bytes at registration.
  width: z.coerce.number().int().min(1).max(MAX_IMAGE_DIMENSION),
  height: z.coerce.number().int().min(1).max(MAX_IMAGE_DIMENSION),
  /** Cloudflare Turnstile token — required before we hand out write access to a storage bucket. */
  turnstileToken: z.string().min(1).optional(),
  website: z.string().max(200).optional(),
});

/**
 * POST /api/artwork/upload-url — mint a signed upload URL for the PRIVATE artwork bucket so the
 * browser can push the original file straight to Storage. The server enforces the type allowlist,
 * the 10 MB cap and the print-resolution floor HERE (so hopeless files never upload) and AGAIN
 * at registration (/api/artwork, kind `upload`), where the bytes are re-sniffed and measured.
 * The client-reported dimensions are a hint, never the authority.
 */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  await assertRateLimit("artwork", ip);

  const body = parse(schema, await readJson(req));

  // An upload URL is WRITE ACCESS to our private bucket. It used to be handed to anyone who asked:
  // no Turnstile, no captcha, no session — so a script could mint unlimited 10 MB objects and use
  // the shop as free file hosting (and as an anonymous image proxy through the NFT path).
  if (body.website && body.website.length > 0) throw badRequest("Please check the highlighted fields", { _form: "Submission rejected" });
  const turnstile = await verifyTurnstile(body.turnstileToken, ip);
  if (!turnstile.ok) {
    if (turnstile.reason === "not_configured") throw serviceUnavailable("Uploads are not available right now");
    if (turnstile.reason === "unreachable") throw new ApiError(503, "Spam check is unavailable, please try again", "turnstile_unreachable");
    throw badRequest("Please complete the spam check before uploading", { turnstile: "Complete the spam check" });
  }

  const type = normalizeImageContentType(body.contentType);
  if (!isAllowedImageType(type)) {
    throw badRequest("Images only: PNG, JPG, WEBP, GIF or AVIF", { contentType: "Unsupported image type" });
  }
  if (Math.min(body.width, body.height) < MIN_UPLOAD_MIN_SIDE) {
    throw badRequest(printFloorMessage({ width: body.width, height: body.height }));
  }

  const path = objectPath("artwork/uploads", ALLOWED_IMAGE_TYPES[type]);
  const { signedUrl, token, path: finalPath } = await createSignedUploadUrl(ARTWORK_BUCKET(), path);
  // Ledger entry: an object that is uploaded but never registered would otherwise be invisible to
  // the orphan sweep and stay in the bucket for ever.
  await recordSignedUpload(ARTWORK_BUCKET(), finalPath);
  return ok({ signedUrl, token, path: finalPath, method: "PUT", bucket: ARTWORK_BUCKET() });
});
