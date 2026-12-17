import { describe, expect, it } from "vitest";
import { avifDimensions, imageDimensions } from "@/lib/imageDimensions";

/**
 * Header parsers.
 *
 * The AVIF case is the one that mattered: real files carry a thumbnail `ispe` before the primary
 * one, and taking the first match measured a 4K upload as a 320px thumbnail — so good artwork was
 * rejected for "low resolution" while a genuinely tiny file could pass.
 */

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); // signature
  bytes.set([0, 0, 0, 13], 8); // IHDR length
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

function ispe(width: number, height: number): number[] {
  return [
    0, 0, 0, 20, // box size
    0x69, 0x73, 0x70, 0x65, // 'ispe'
    0, 0, 0, 0, // version + flags
    (width >>> 24) & 0xff, (width >>> 16) & 0xff, (width >>> 8) & 0xff, width & 0xff,
    (height >>> 24) & 0xff, (height >>> 16) & 0xff, (height >>> 8) & 0xff, height & 0xff,
  ];
}

function avif(boxes: number[][]): Uint8Array {
  // Real container: size + 'ftyp' + major brand, then the meta/ipco boxes carrying `ispe`.
  const ftyp = [0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0, 0x61, 0x76, 0x69, 0x66];
  const flat = [...ftyp, ...boxes.flat()];
  return new Uint8Array(flat);
}

describe("PNG", () => {
  it("reads IHDR dimensions", () => {
    expect(imageDimensions(png(1200, 800), "png")).toEqual({ width: 1200, height: 800 });
  });

  it("returns null for a truncated header", () => {
    expect(imageDimensions(new Uint8Array([0x89, 0x50]), "png")).toBeNull();
  });
});

describe("AVIF ispe", () => {
  it("takes the LARGEST ispe, not the first (thumbnail-first files)", () => {
    const file = avif([ispe(320, 320), ispe(4000, 5000)]);
    expect(avifDimensions(file)).toEqual({ width: 4000, height: 5000 });
  });

  it("still works when the primary image comes first", () => {
    const file = avif([ispe(4000, 5000), ispe(160, 200)]);
    expect(avifDimensions(file)).toEqual({ width: 4000, height: 5000 });
  });

  it("returns null when there is no ispe box", () => {
    expect(avifDimensions(avif([]))).toBeNull();
  });

  it("refuses to measure a file that isn't a HEIF/AVIF container", () => {
    const notAvif = new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, ...ispe(4000, 5000)]);
    expect(avifDimensions(notAvif)).toBeNull();
  });

  it("ignores absurd dimensions", () => {
    expect(avifDimensions(avif([ispe(0, 0), ispe(70000, 70000)]))).toBeNull();
  });
});

describe("GIF / WEBP / JPEG guards", () => {
  it("rejects empty input", () => {
    expect(imageDimensions(new Uint8Array(0), "png")).toBeNull();
    expect(imageDimensions(new Uint8Array(0), "avif")).toBeNull();
  });

  it("rejects a non-image buffer for every format", () => {
    const junk = new Uint8Array(64).fill(0x41);
    for (const ext of ["png", "jpg", "gif", "webp", "avif"] as const) {
      expect(imageDimensions(junk, ext)).toBeNull();
    }
  });
});
