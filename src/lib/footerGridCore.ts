/**
 * Footer grid (components/footerGrid.css, lib/footerGrid.ts): the pure maths and artwork. No DOM, no clock.
 *
 * The grid is the background of the NEMO'S page (the paper the badge opens out into, lib/eraserExpand.ts). Its geometry is a
 * function of the viewport alone, so the DOM grid, the zoom stage's copy of its lines (lib/nemoZoom.ts) and the pointer
 * hit-test all agree to the pixel.
 */

export interface GridMetrics {
  /** Cell edge, whole CSS px. */
  s: number;
  /** Where the first vertical / horizontal line sits, 0 <= ox, oy < s. A cell is centred on the screen. */
  ox: number;
  oy: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const mod = (v: number, m: number) => ((v % m) + m) % m;

/** About eight cells across a phone, capped on large screens. Whole pixels so the 1px lines stay crisp. */
export function gridMetrics(w: number, h: number): GridMetrics {
  const W = Math.max(1, Math.round(w));
  const H = Math.max(1, Math.round(h));
  const s = clamp(Math.round(Math.min(W, H * 1.6) / 8), 44, 84);
  return { s, ox: mod(Math.round(W / 2 - s / 2), s), oy: mod(Math.round(H / 2 - s / 2), s) };
}

export interface CellRef {
  col: number;
  row: number;
}

export const cellAt = (m: GridMetrics, x: number, y: number): CellRef => ({
  col: Math.floor((x - m.ox) / m.s),
  row: Math.floor((y - m.oy) / m.s),
});

export const cellKey = (c: CellRef) => `${c.col},${c.row}`;

/** Centre of a cell, CSS px. */
export const cellCenter = (m: GridMetrics, c: CellRef) => ({
  x: m.ox + (c.col + 0.5) * m.s,
  y: m.oy + (c.row + 0.5) * m.s,
});

/**
 * Every cell a pointer passes through going from (x0, y0) to (x1, y1), in order, the starting cell first. A fast flick across a
 * few cells must light all of them, not only the ones a sample happened to land in.
 */
export function cellsAlong(m: GridMetrics, x0: number, y0: number, x1: number, y1: number): CellRef[] {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(dist / (m.s / 3)));
  const out: CellRef[] = [];
  let last = '';
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const c = cellAt(m, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
    const k = cellKey(c);
    if (k !== last) {
      out.push(c);
      last = k;
    }
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------ the fills */
/**
 * The fills are pixel-art tiles on a 60 x 60 unit square, after the reference: a solid base with a stepped checker, or thin bars
 * in two columns, or a stack of bars with a few accent lines. Layers (painted by components/footerGrid.css from the site's tokens):
 *   b  the base (orange)           l  light marks (paper)
 *   w  warm accent (orange-muted)  k  dark accent (ink)
 */
export type FillLayer = 'l' | 'w' | 'k';
export interface FillRect {
  t: FillLayer;
  x: number;
  y: number;
  w: number;
  h: number;
}

const sq = (t: FillLayer, pts: Array<[number, number]>): FillRect[] => pts.map(([x, y]) => ({ t, x: x * 10, y: y * 10, w: 10, h: 10 }));

const CHECKER: FillRect[] = sq('l', [
  [3, 0], [4, 1], [1, 2], [3, 2], [5, 2], [2, 3], [4, 3], [1, 4], [3, 4], [5, 4], [0, 5], [2, 5], [4, 5],
]);
const DIAGONAL: FillRect[] = sq('l', [
  [4, 0], [5, 1], [3, 1], [2, 2], [4, 2], [1, 3], [3, 3], [0, 4], [2, 4], [4, 4], [1, 5], [5, 5],
]);
const BARS: FillRect[] = [
  { t: 'w', x: 0, y: 24, w: 26, h: 3 },
  { t: 'l', x: 0, y: 36, w: 26, h: 3 },
  { t: 'l', x: 0, y: 50, w: 26, h: 3 },
  { t: 'l', x: 0, y: 56, w: 26, h: 2 },
  { t: 'l', x: 32, y: 6, w: 28, h: 3 },
  { t: 'l', x: 32, y: 14, w: 28, h: 3 },
  { t: 'l', x: 32, y: 19, w: 28, h: 3 },
  { t: 'w', x: 32, y: 34, w: 28, h: 3 },
  { t: 'l', x: 32, y: 44, w: 28, h: 2 },
];
const STACK: FillRect[] = [
  { t: 'l', x: 0, y: 0, w: 30, h: 6 },
  { t: 'l', x: 0, y: 36, w: 30, h: 8 },
  { t: 'l', x: 0, y: 46, w: 30, h: 4 },
  { t: 'w', x: 0, y: 52, w: 30, h: 2 },
  { t: 'k', x: 0, y: 56, w: 30, h: 2 },
  { t: 'l', x: 32, y: 42, w: 28, h: 4 },
  { t: 'l', x: 32, y: 48, w: 28, h: 4 },
  { t: 'k', x: 32, y: 54, w: 28, h: 2 },
];

const mirror = (rects: FillRect[]): FillRect[] => rects.map((r) => ({ ...r, x: 60 - r.x - r.w }));

export const FILL_VARIANTS: FillRect[][] = [CHECKER, BARS, DIAGONAL, STACK, mirror(CHECKER), mirror(BARS), mirror(DIAGONAL), mirror(STACK)];

/** One tile's inner SVG markup (static, built from constants only). */
export function fillMarkup(variant: number): string {
  const rects = FILL_VARIANTS[((variant % FILL_VARIANTS.length) + FILL_VARIANTS.length) % FILL_VARIANTS.length];
  const body = rects.map((r) => `<rect class="${r.t}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/>`).join('');
  return `<svg viewBox="0 0 60 60" preserveAspectRatio="none" shape-rendering="crispEdges" focusable="false" aria-hidden="true"><rect class="b" width="60" height="60"/>${body}</svg>`;
}

/* ----------------------------------------------------------------------------------------------- the motion */
/** The wipe in (left edge to right border), the hold, and the wipe out (the left edge dragged to the right border). */
export const GRID_ENTER_MS = 280;
export const GRID_HOLD_MS = 700;
export const GRID_EXIT_MS = 340;

export type CellPhase = 'in' | 'hold' | 'out' | 'back';

export interface CellMotion {
  phase: CellPhase;
  /** Enter progress 0..1 (the leading, right edge). */
  u: number;
  /** Exit progress 0..1 (the trailing, left edge). */
  v: number;
  /** ms left of the hold. */
  hold: number;
}

export const startMotion = (): CellMotion => ({ phase: 'in', u: 0, v: 0, hold: GRID_HOLD_MS });

/**
 * A cell is touched again. Never snaps: the edges stay where they are and carry on from there.
 *   in    keeps wiping in; the hold starts afresh once it lands.
 *   hold  the hold starts over.
 *   out   the left edge, partway to the right border, turns round and comes back to the left edge ('back'), then holds.
 *   back  keeps coming back.
 */
export function retouch(m: CellMotion): void {
  m.hold = GRID_HOLD_MS;
  if (m.phase === 'out') m.phase = 'back';
}

/** Advance by dt ms. Returns false once the cell has fully left (the fill is gone and can be released). */
export function stepMotion(m: CellMotion, dt: number): boolean {
  switch (m.phase) {
    case 'in':
      m.u = Math.min(1, m.u + dt / GRID_ENTER_MS);
      if (m.u >= 1) {
        m.phase = 'hold';
        m.hold = GRID_HOLD_MS;
      }
      return true;
    case 'hold':
      m.hold -= dt;
      if (m.hold <= 0) {
        m.phase = 'out';
        m.v = 0;
      }
      return true;
    case 'out':
      m.v = Math.min(1, m.v + dt / GRID_EXIT_MS);
      return m.v < 1;
    case 'back':
      m.v = Math.max(0, m.v - dt / (GRID_ENTER_MS * 0.6));
      if (m.v <= 0) {
        m.phase = 'hold';
        m.hold = GRID_HOLD_MS;
      }
      return true;
  }
}
