import "server-only";

/**
 * Dependency-free image dimension sniffer for PNG, JPEG, GIF, WEBP and AVIF, reading only the
 * header bytes. Used to enforce the print-resolution floor on artwork we accept — we never trust
 * client-reported dimensions without either measuring them (PNG/JPEG/GIF/WEBP) or cross-checking
 * the client report against a server-side AVIF header parse.
 */

export interface Dimensions {
  width: number;
  height: number;
}

/**
 * Parses the AVIF/HEIF `ispe` (ImageSpatialExtents) box.
 *
 * An ISOBMFF file can contain SEVERAL `ispe` boxes: the primary item's, plus one per thumbnail and
 * per alternate/derived image. This used to return the first `ispe` found, which on files with a
 * thumbnail (Apple Photos, many converters) is the 320×320 preview — so a 4000×5000 upload was
 * measured as 320×320 and rejected for "low print resolution" while a genuinely 320px file could
 * pass. The fix: enumerate every `ispe` and take the LARGEST by area, which is the primary/display
 * image in every real encoder.
 */
function readUInt32BE(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

/** PNG signature — checked here so a caller that hasn't sniffed the bytes can't be fooled. */
function isPng(b: Uint8Array): boolean {
  return b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a;
}

function pngDimensions(b: Uint8Array): Dimensions | null {
  // 8-byte signature, then IHDR: length(4) type(4) width(4) height(4)
  if (b.length < 24 || !isPng(b)) return null;
  for (let i = 8; i + 16 <= b.length && i < 64; ) {
    const length = readUInt32BE(b, i);
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    if (type === "IHDR") {
      return { width: readUInt32BE(b, i + 8), height: readUInt32BE(b, i + 12) };
    }
    if (length > 0x7fffffff) return null;
    i += 12 + length;
  }
  return null;
}

/**
 * GIF: `GIF87a` / `GIF89a`, then the logical screen width/height as little-endian uint16.
 *
 * The signature check is not decorative. Without it, ANY 10+ byte buffer whose bytes 6–9 happened to
 * be non-zero was "measured" as a GIF — a 64-byte text file read as 16705×16705 and sailed past the
 * print-resolution floor. This is reachable: the registration endpoint measures downloads whose
 * content-type the remote server controls.
 */
function gifDimensions(b: Uint8Array): Dimensions | null {
  if (b.length < 10) return null;
  const sig = String.fromCharCode(b[0], b[1], b[2], b[3], b[4], b[5]);
  if (sig !== "GIF87a" && sig !== "GIF89a") return null;
  const width = b[6] | (b[7] << 8);
  const height = b[8] | (b[9] << 8);
  return width > 0 && height > 0 ? { width, height } : null;
}

function jpegDimensions(b: Uint8Array): Dimensions | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < b.length) {
    // Skip to the next marker (0xFF followed by a non-zero, non-0xFF byte).
    if (b[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = b[offset + 1];
    while (marker === 0xff && offset + 2 < b.length) {
      offset += 1;
      marker = b[offset + 1];
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x00) {
      offset += 2; // standalone markers carry no length payload
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      // SOF0..SOF15 (excluding DAC/JPG/DAT): precision(1) height(2) width(2)
      const height = (b[offset + 5] << 8) | b[offset + 6];
      const width = (b[offset + 7] << 8) | b[offset + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    const length = (b[offset + 2] << 8) | b[offset + 3];
    if (length < 2) return null;
    offset += 2 + length;
  }
  return null;
}

function webpDimensions(b: Uint8Array): Dimensions | null {
  if (b.length < 25) return null;
  // RIFF container: "RIFF" … "WEBP" … then the VP8/VP8L/VP8X chunk fourcc.
  const riff = String.fromCharCode(b[0], b[1], b[2], b[3]);
  const webp = String.fromCharCode(b[8], b[9], b[10], b[11]);
  if (riff !== "RIFF" || webp !== "WEBP") return null;
  const fourcc = String.fromCharCode(b[12], b[13], b[14], b[15]);
  if (fourcc === "VP8 ") {
    // Lossy: 3-byte frame tag, then 9d 012a (start code), then 14-bit width/height
    if (b.length < 30) return null;
    const width = ((b[27] << 8) | b[26]) & 0x3fff;
    const height = ((b[29] << 8) | b[28]) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (fourcc === "VP8L") {
    // Lossless: signature 0x2f then 14-bit (w-1), 14-bit (h-1) packed little-endian
    if (b[20] !== 0x2f) return null;
    const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { width, height };
  }
  if (fourcc === "VP8X") {
    // Extended: 24-bit (w-1) at 24..26, 24-bit (h-1) at 27..29
    if (b.length < 30) return null;
    const width = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
    const height = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
    return { width, height };
  }
  return null;
}

export function avifDimensions(b: Uint8Array): Dimensions | null {
  // Require an ISOBMFF `ftyp` box branded as AVIF/HEIF before trusting any `ispe` bytes.
  if (b.length < 12) return null;
  const ftyp = String.fromCharCode(b[4], b[5], b[6], b[7]);
  const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
  const HEIF_BRANDS = new Set(["avif", "avis", "mif1", "msf1", "heim", "heic", "heix"]);
  if (ftyp !== "ftyp" || !HEIF_BRANDS.has(brand)) return null;
  // AVIF is an ISOBMFF container. `ispe` carries the full-resolution width/height as big-endian
  // uint32 after a 4-byte version/flags field. Every `ispe` in the file is considered and the
  // largest by area wins (see the note above — the first one is often a thumbnail).
  const limit = Math.min(b.length, 256 * 1024);
  let best: Dimensions | null = null;
  for (let i = 4; i + 16 <= limit; i += 1) {
    if (b[i] === 0x69 && b[i + 1] === 0x73 && b[i + 2] === 0x70 && b[i + 3] === 0x65) {
      const width = readUInt32BE(b, i + 8);
      const height = readUInt32BE(b, i + 12);
      if (width > 0 && width <= 65536 && height > 0 && height <= 65536) {
        if (!best || width * height > best.width * best.height) best = { width, height };
      }
      i += 15; // skip this box's payload; the next `ispe` can't start inside it
    }
  }
  return best;
}

/** Measure the pixel dimensions of an image buffer, or null when the format can't be parsed. */
export function imageDimensions(bytes: Uint8Array, ext: "png" | "jpg" | "webp" | "gif" | "avif"): Dimensions | null {
  if (!bytes || bytes.byteLength === 0) return null;
  switch (ext) {
    case "png": return pngDimensions(bytes);
    case "jpg": return jpegDimensions(bytes);
    case "gif": return gifDimensions(bytes);
    case "webp": return webpDimensions(bytes);
    case "avif": return avifDimensions(bytes);
    default: return null;
  }
}
