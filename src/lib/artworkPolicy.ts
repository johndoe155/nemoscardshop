/**
 * Shared artwork-ingest policy. Imported by BOTH the browser (Forge) and the server
 * (/api/artwork*), so it must stay free of Node/browser-only APIs and server-only secrets.
 * The server always re-enforces every limit here — client-side checks are for UX only.
 */

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB hard cap
export const MAX_UPLOAD_BYTES_LABEL = "10 MB";

/**
 * Print resolution floor (slab face art area ≈ 2.5"×3.5" at 300 dpi ≈ 750×1050 px).
 * - Hard: any upload whose SHORT side is below MIN_UPLOAD_MIN_SIDE is rejected outright.
 * - Soft: below SOFT_UPLOAD_MIN_SIDE the art is accepted but the customer is warned it may
 *   print soft, and the admin sees the same measured dimensions on the order.
 */
export const MIN_UPLOAD_MIN_SIDE = 600;
export const SOFT_UPLOAD_MIN_SIDE = 900;
export const MAX_IMAGE_DIMENSION = 16_384;

/** content-type -> file extension, for every image we will slab. */
export const ALLOWED_IMAGE_TYPES: Readonly<Record<string, "png" | "jpg" | "webp" | "gif" | "avif">> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
} as const;

export type AllowedImageExt = (typeof ALLOWED_IMAGE_TYPES)[string];

/** Lowercased, resource-load-friendly extension allowlist used to validate storage paths. */
export const ALLOWED_IMAGE_EXTENSIONS = new Set(["png", "jpg", "webp", "gif", "avif"]);

export function normalizeImageContentType(raw: string | null | undefined): string {
  return (raw ?? "").split(";")[0].trim().toLowerCase();
}

export function isAllowedImageType(raw: string | null | undefined): boolean {
  return normalizeImageContentType(raw) in ALLOWED_IMAGE_TYPES;
}

/** Object key shape minted by /api/artwork/upload-url. Anything else is rejected at registration. */
export const PENDING_UPLOAD_PATH_PATTERN = /^artwork\/uploads\/\d{4}\/\d{2}\/[0-9a-fA-F-]{36}\.(png|jpg|webp|gif|avif)$/;

export interface ImageDimensions {
  width: number;
  height: number;
}

/** True when the image clears the hard print floor. */
export function meetsHardPrintFloor(d: ImageDimensions): boolean {
  return d.width >= MIN_UPLOAD_MIN_SIDE && d.height >= MIN_UPLOAD_MIN_SIDE;
}

/** True when the image is printable but likely to look soft at 100% size. */
export function belowSoftPrintTarget(d: ImageDimensions): boolean {
  return Math.min(d.width, d.height) < SOFT_UPLOAD_MIN_SIDE;
}

export function printFloorMessage(d: ImageDimensions): string {
  return `That image is ${d.width}×${d.height}px. We need at least ${MIN_UPLOAD_MIN_SIDE}×${MIN_UPLOAD_MIN_SIDE}px to print it cleanly, so export a larger file and try again.`;
}

export function lowResolutionMessage(d: ImageDimensions): string {
  return `Heads up: ${d.width}×${d.height}px is below our ${SOFT_UPLOAD_MIN_SIDE}px comfort zone, so the print may look soft. It will still be slabbed as-is.`;
}
