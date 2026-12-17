/**
 * Gallery upload rules shared by the admin screens (pure: no React, no server-only imports).
 * They mirror the bucket policy in scripts/setup/create-buckets.mjs (stills 10 MB, video 200 MB)
 * and the allow-list in /api/admin/gallery/upload-url, which remains the authority.
 */

export const ACCEPTED_IMAGES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"] as const;
export const ACCEPTED_VIDEO = ["video/mp4", "video/webm", "video/quicktime"] as const;
export const ACCEPTED_MEDIA: readonly string[] = [...ACCEPTED_IMAGES, ...ACCEPTED_VIDEO];

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

/** Most files one batch can hold, so a stray folder drop cannot freeze the page. */
export const MAX_BATCH_FILES = 100;

export interface FileLike {
  name: string;
  type: string;
  size: number;
}

export const isVideoType = (type: string): boolean => (ACCEPTED_VIDEO as readonly string[]).includes(type.toLowerCase());
export const isImageType = (type: string): boolean => (ACCEPTED_IMAGES as readonly string[]).includes(type.toLowerCase());

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Why a file cannot be uploaded as gallery media, or `null` when it is fine. */
export function mediaProblem(file: FileLike): string | null {
  const type = file.type.toLowerCase();
  const video = isVideoType(type);
  if (!video && !isImageType(type)) {
    return "Unsupported type. Use PNG, JPG, WEBP, GIF or AVIF stills, or MP4, WEBM or MOV video.";
  }
  if (file.size <= 0) return "That file is empty.";
  if (file.size > (video ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) {
    return video
      ? `Too large (${formatBytes(file.size)}). Videos can be up to 200 MB: trim or compress it.`
      : `Too large (${formatBytes(file.size)}). Stills can be up to 10 MB: shrink it a little.`;
  }
  return null;
}

/** Why a file cannot be a video's poster frame, or `null` when it is fine. */
export function posterProblem(file: FileLike): string | null {
  if (!isImageType(file.type)) return "The poster must be a still image (PNG, JPG, WEBP, GIF or AVIF).";
  if (file.size <= 0) return "That file is empty.";
  if (file.size > MAX_IMAGE_BYTES) return `The poster is too large (${formatBytes(file.size)}). Stills can be up to 10 MB.`;
  return null;
}

/** `"chrome_punk-7804.final.PNG"` → `"chrome punk 7804.final"`; never shorter than 2 characters. */
export function titleFromFilename(name: string): string {
  const base = name.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  const title = base.slice(0, 120);
  return title.length >= 2 ? title : "Untitled slab";
}

/** Stable identity for "the same file picked twice". */
export const fileSignature = (file: File | FileLike & { lastModified?: number }): string =>
  `${file.name}|${file.size}|${(file as { lastModified?: number }).lastModified ?? 0}`;
