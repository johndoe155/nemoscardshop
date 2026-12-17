/**
 * The NEMO'S lockup that the expanded badge spells out (components/ui/NemoWord.tsx, lib/nemoWord.ts).
 * Pure data and arithmetic, no DOM: the component reads it to place the glyphs, the expansion reads it to size the N so
 * the word always fits the viewport.
 *
 * Units
 *   Everything is in "N heights" (u): 1 u is the height of the badge's N as drawn (its white sticker edge included). The
 *   N is 0.987 x the badge radius tall (the mark is drawn at half the diameter; see ui/OrbBadge.tsx), so on screen
 *   1 u = N_HEIGHT_PER_R x --ew-r. Origin: x = the middle of the whole word, y = the middle of the N. y grows downward,
 *   so the shared baseline (the bottom of the N) is at +0.5 and the cap line at -0.5.
 *
 * The N is the badge's own mark (already on the canvas); E, M, O, ' and S are the uploaded SVGs in public/nemo-word/, each
 * cropped to the glyph's outer sticker edge, so `aspect` (width / height of that crop) is exact and the glyphs scale as
 * pure vectors.
 */

/** The N's visible height as a share of the badge radius (mark at half the diameter, 912 / 1000 of its box + sticker edge). */
export const N_HEIGHT_PER_R = 0.987;
/** The N's width / height (its sticker edge included). */
export const N_ASPECT = 0.9106;

/**
 * How a glyph's artwork is read as a stencil by the zoom (lib/nemoZoom.ts). Indices are positions in the SVG's <path> list, in
 * file order. The sticker is stacked: path 0 is the solid #080808 blob, then the rings (white edge, orange body: `rim`), then
 * small highlight shapes on top. The letter's black FACE is the hole in the orange ring, and that face is what becomes a window.
 * Replacing an SVG with one drawn the same way needs no change here; a different stacking needs these indices updated.
 */
export interface GlyphStencil {
  /** Paths that make the rim around the face. They stay put; everything else except the blob (the highlights) dissolves. */
  rim: readonly number[];
  /** The face: subpath `sub` (0 = outer contour, 1 = the hole inside it) of path `path`. */
  face: { path: number; sub: number };
  /** A shape inside the face that is not window (the O's counter, with its ring): subpath `sub` of path `path`. */
  island?: { path: number; sub: number };
}

export interface WordGlyph {
  char: string;
  /** Public path of the glyph SVG. Replace the file (same name) to swap the artwork; no code change needed. */
  src: string;
  /** Width / height of the SVG's viewBox. Update it if a replacement file is cropped differently. */
  aspect: number;
  /** Height in u. 1 = the N's cap height. */
  height: number;
  /** Vertical nudge in u, + is down. Round letters sit a hair below the baseline (optical overshoot). */
  drop: number;
  /** Pin the top edge to the cap line (the apostrophe) instead of the bottom edge to the baseline. */
  hang?: boolean;
  /** Space before this glyph, in u (the kern between it and the one on its left). Negative tucks the sticker edges together. */
  kern: number;
  /** Stencil reading of the artwork (see GlyphStencil). */
  stencil: GlyphStencil;
}

/* --------------------------------------------------------------------------------------------- spacing / size */
/** Optical kerning and sizes. The sticker edges are part of each glyph's box, so a small negative kern is what makes two
 *  letters read as touching rather than set apart. */
export const WORD_GLYPHS: readonly WordGlyph[] = [
  { char: 'E', src: '/nemo-word/e.svg', aspect: 0.7764, height: 1.0, drop: 0, kern: -0.035, stencil: { rim: [1, 2], face: { path: 1, sub: 1 } } },
  { char: 'M', src: '/nemo-word/m.svg', aspect: 1.1123, height: 0.98, drop: 0, kern: -0.045, stencil: { rim: [1, 2], face: { path: 2, sub: 1 } } },
  { char: 'O', src: '/nemo-word/o.svg', aspect: 0.9812, height: 1.03, drop: 0.015, kern: -0.045, stencil: { rim: [1, 2, 3], face: { path: 2, sub: 1 }, island: { path: 3, sub: 0 } } },
  { char: "'", src: '/nemo-word/apostrophe.svg', aspect: 0.812, height: 0.5, drop: 0.03, hang: true, kern: -0.075, stencil: { rim: [1, 2], face: { path: 2, sub: 1 } } },
  { char: 'S', src: '/nemo-word/s.svg', aspect: 0.8189, height: 1.03, drop: 0.015, kern: -0.105, stencil: { rim: [1, 2], face: { path: 2, sub: 1 } } },
] as const;

export interface PlacedGlyph {
  /** Left edge and width, u, from the word's middle. */
  x: number;
  w: number;
  /** Top edge and height, u, from the N's middle. */
  y: number;
  h: number;
}

export interface WordLayout {
  /** The N's slot. `dx` is how far the N must travel from the badge centre to sit in it, u. */
  n: { x: number; w: number; dx: number };
  glyphs: PlacedGlyph[];
  /** Total width of the word, u. */
  width: number;
}

export function layoutWord(glyphs: readonly WordGlyph[] = WORD_GLYPHS): WordLayout {
  let x = 0;
  const nW = N_ASPECT;
  const raw: { x: number; w: number; h: number; y: number }[] = [];
  x += nW;
  for (const g of glyphs) {
    x += g.kern;
    const h = g.height;
    const w = h * g.aspect;
    const y = g.hang ? -0.5 + g.drop : 0.5 - h + g.drop;
    raw.push({ x, w, h, y });
    x += w;
  }
  const width = x;
  const half = width / 2;
  return {
    n: { x: -half, w: nW, dx: -half + nW / 2 },
    glyphs: raw.map((g) => ({ ...g, x: g.x - half })),
    width,
  };
}

export const WORD_WIDTH_U = layoutWord().width;
