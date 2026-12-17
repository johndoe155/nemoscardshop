import { cubicBezier } from '@/lib/cubicBezier';

/**
 * Maths behind the NEMO'S zoom (lib/nemoZoom.ts). No DOM, no clock, no module state: every function is a deterministic
 * function of its arguments, so the focal point, the scale that clears the screen and the curves can be reasoned about
 * (and tested) on their own.
 *
 * Space: "world" is CSS px of the resting lockup (the screen as it is just before the zoom starts). The camera is a pure
 * scale about the focal point F, so a world point w lands on the screen at F + s (w - F).
 */

export type Pt = readonly [number, number];
/** Affine map [a b c d e f]: x' = a x + c y + e, y' = b x + d y + f (the SVG matrix order). */
export type Affine = readonly [number, number, number, number, number, number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** `m` applied after `n` (so a point goes through n first). */
export function compose(m: Affine, n: Affine): Affine {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
export const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];
export const scale = (k: number): Affine => [k, 0, 0, k, 0, 0];
export const apply = (m: Affine, p: Pt): Pt => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];

/* ------------------------------------------------------------------------------------------------ path data */
/** One string per subpath ("M ... Z"). The artwork is absolute M / C / Z only (see public/nemo-word and ui/nemoMarkPaths.ts). */
export function splitSubpaths(d: string): string[] {
  return (d.match(/M[^M]*/g) ?? []).map((s) => s.trim()).filter(Boolean);
}

/** A subpath's outline as a polygon: each cubic is sampled `steps` times. Anything that is not M / C / Z / L is ignored. */
export function flattenSubpath(d: string, steps = 6): Pt[] {
  const tokens = d.match(/[MCLZ]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? [];
  const out: Pt[] = [];
  let i = 0;
  let cur: Pt = [0, 0];
  let cmd = '';
  const num = () => parseFloat(tokens[i++]);
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^[MCLZ]$/i.test(t)) {
      cmd = t.toUpperCase();
      i++;
      if (cmd === 'Z') continue;
    }
    if (cmd === 'M' || cmd === 'L') {
      cur = [num(), num()];
      out.push(cur);
      if (cmd === 'M') cmd = 'L';
    } else if (cmd === 'C') {
      const p1: Pt = [num(), num()];
      const p2: Pt = [num(), num()];
      const p3: Pt = [num(), num()];
      for (let s = 1; s <= steps; s++) {
        const u = s / steps;
        const v = 1 - u;
        out.push([
          v * v * v * cur[0] + 3 * v * v * u * p1[0] + 3 * v * u * u * p2[0] + u * u * u * p3[0],
          v * v * v * cur[1] + 3 * v * v * u * p1[1] + 3 * v * u * u * p2[1] + u * u * u * p3[1],
        ]);
      }
      cur = p3;
    } else {
      i++; // stray token: skip it rather than loop
    }
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------ geometry */
export function pointInPolygon(p: Pt, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from p to the outline, positive inside the polygon and negative outside. */
export function signedDistance(p: Pt, ring: readonly Pt[]): number {
  let min = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j];
    const [bx, by] = ring[i];
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    let t = len ? ((p[0] - ax) * dx + (p[1] - ay) * dy) / len : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + t * dx - p[0];
    const ey = ay + t * dy - p[1];
    const d = ex * ex + ey * ey;
    if (d < min) min = d;
  }
  const dist = Math.sqrt(min);
  return pointInPolygon(p, ring) ? dist : -dist;
}

/**
 * Pole of inaccessibility: the point inside the polygon farthest from its outline (the centre of the biggest circle that
 * fits). Branch-and-bound over a shrinking grid, the same idea as Mapbox's polylabel. `radius` is that circle's radius.
 */
export function poleOfInaccessibility(ring: readonly Pt[], precision = 0.5): { x: number; y: number; radius: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of ring) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  const size = Math.min(x1 - x0, y1 - y0);
  if (!(size > 0)) return { x: x0, y: y0, radius: 0 };
  interface Cell {
    x: number;
    y: number;
    h: number;
    d: number;
    max: number;
  }
  const make = (x: number, y: number, h: number): Cell => {
    const d = signedDistance([x, y], ring);
    return { x, y, h, d, max: d + h * Math.SQRT2 };
  };
  let h = size / 2;
  const queue: Cell[] = [];
  for (let x = x0; x < x1; x += size) for (let y = y0; y < y1; y += size) queue.push(make(x + h, y + h, h));
  let best = make((x0 + x1) / 2, (y0 + y1) / 2, 0);
  for (const c of queue) if (c.d > best.d) best = c;
  while (queue.length) {
    let k = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].max > queue[k].max) k = i;
    const cell = queue[k];
    queue[k] = queue[queue.length - 1];
    queue.pop();
    if (cell.d > best.d) best = cell;
    if (cell.max - best.d <= precision) continue;
    h = cell.h / 2;
    queue.push(make(cell.x - h, cell.y - h, h), make(cell.x + h, cell.y - h, h), make(cell.x - h, cell.y + h, h), make(cell.x + h, cell.y + h, h));
  }
  return { x: best.x, y: best.y, radius: best.d };
}

/** Does the segment a-b touch the axis-aligned rectangle (Liang-Barsky)? */
function segmentHitsRect(a: Pt, b: Pt, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const p = [-dx, dx, -dy, dy];
  const q = [a[0] - x0, x1 - a[0], a[1] - y0, y1 - a[1]];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return true;
}

/**
 * The smallest camera scale about `f` at which the whole viewport (0,0)-(w,h) lies inside `ring`, i.e. the point from which
 * nothing but the inside of that outline is on screen. The viewport seen through a scale-s camera is the rectangle
 * f + (viewport - f) / s, which only shrinks as s grows, so "inside" is monotone and a bisection on log s finds the edge.
 * Falls back to `max` if even that is not enough (f outside the outline, say).
 */
export function solveCoverScale(ring: readonly Pt[], f: Pt, w: number, h: number, max = 600): number {
  const covers = (s: number) => {
    const x0 = f[0] + (0 - f[0]) / s;
    const x1 = f[0] + (w - f[0]) / s;
    const y0 = f[1] + (0 - f[1]) / s;
    const y1 = f[1] + (h - f[1]) / s;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if (segmentHitsRect(ring[j], ring[i], x0, y0, x1, y1)) return false;
    return pointInPolygon(f, ring);
  };
  if (covers(1)) return 1;
  if (!covers(max)) return max;
  let lo = Math.log(1);
  let hi = Math.log(max);
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (covers(Math.exp(mid))) hi = mid;
    else lo = mid;
  }
  return Math.exp(hi);
}

/* ------------------------------------------------------------------------------------------------ curves */
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Zoom progress -> how far along the log-scale the camera is. A slow, soft start (the first scroll should feel like leaning in,
 * not like a jump), a long glide, and a gentle landing so the last rim leaves the screen without a hard stop.
 */
export const ZOOM_EASE = cubicBezier(0.42, 0, 0.5, 1);

/** Camera scale for zoom progress z (0..1) and the scale that clears the screen. Exponential, so the apparent speed is even. */
export function zoomScale(z: number, sEnd: number): number {
  return Math.exp(Math.log(Math.max(1, sEnd)) * ZOOM_EASE(clamp(z, 0, 1)));
}

/** The black faces dissolve into the hero over this stretch of zoom progress (0 = solid, 1 = gone). */
export const OPEN_FROM = 0.035;
export const OPEN_TO = 0.22;
export const openness = (z: number) => smoothstep(OPEN_FROM, OPEN_TO, z);

/** The camera matrix about f: p -> f + s (p - f), as SVG matrix(). */
export function cameraMatrix(f: Pt, s: number): Affine {
  return [s, 0, 0, s, f[0] * (1 - s), f[1] * (1 - s)];
}
