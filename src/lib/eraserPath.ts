/**
 * Eraser wipe: the path the eraser travels.
 *
 * Pure geometry, no DOM. Given a viewport size it returns a dense, fixed set of samples that the controller
 * (lib/eraserWipe.ts) indexes by scroll progress 0..1. Because the samples are fixed and seeded, progress -> position
 * is a pure function: scrolling back up retraces exactly the same strokes in reverse, and a resize rebuilds the
 * same stroke "personality" for the new size.
 *
 * Shape of the run
 *   - Strokes lie along the top-left -> bottom-right diagonal and alternate direction (down-right, up-left, ...).
 *   - They step across the screen from the bottom-left corner to the top-right corner, one footprint-width apart
 *     (with overlap), so every pixel of the viewport is passed over at least once.
 *   - A short lead-in from the "summoned" spot (lower-left) to the first stroke, during which the eraser is lifted
 *     (press = 0) and eases down onto the page (press 0 -> 1). Nothing is erased until the eraser is pressed.
 *   - Strokes are never straight: each has a gentle arc (bulge), a slow low-frequency sway, a faster sway and a
 *     fine hand tremor. All three fade to zero at the stroke ends so strokes join the turns seamlessly.
 *   - Strokes ease in and out (the eraser slows into each turn), and the turns are rounded U-arcs, not corners.
 *
 * Per sample we keep: x, y (anchor under the eraser), lean (sprite rocking, radians), ang (footprint angle,
 * radians) and press (footprint scale 0..1).
 */

export interface EraserPath {
  /** Number of samples. Sample i is at progress i / (n - 1). */
  n: number;
  x: Float32Array;
  y: Float32Array;
  /** Sprite lean in radians (positive = clockwise). Rocks with the stroke direction. */
  lean: Float32Array;
  /** Footprint angle in radians: direction of the footprint's short side (along the stroke axis). */
  ang: Float32Array;
  /** Footprint scale 0..1: 0 while lifted (lead-in), 1 when pressed down. */
  press: Float32Array;
  /** Footprint size: `footW` across the stroke, `footL` along it (CSS px). */
  footW: number;
  footL: number;
  /** Sprite width in CSS px (the eraser icon is drawn to this width). */
  sprite: number;
  /** Total length of the path in CSS px. */
  length: number;
  /** Number of diagonal strokes. */
  strokes: number;
  w: number;
  h: number;
}

export interface PathSample {
  x: number;
  y: number;
  lean: number;
  ang: number;
  press: number;
}

const C = Math.SQRT1_2;
const TAU = Math.PI * 2;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const easeInOutSine = (t: number) => -(Math.cos(Math.PI * t) - 1) / 2;

/** Small seeded PRNG so a given viewport always produces the same hand. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tuning. Everything proportional to the footprint, so the run looks the same on a phone and a 4K screen. */
const SPRITE_PER_DIAG = 0.17; // sprite width as a share of the viewport diagonal ...
const SPRITE_MIN = 150; // ... clamped to this range (CSS px)
const SPRITE_MAX = 380;
const FOOT_W_PER_SPRITE = 0.6; // the eraser's long edge, across the stroke
const FOOT_L_PER_W = 0.63; // the eraser's short edge, along the stroke
const PITCH = 0.68; // stroke spacing as a share of footW (the rest is overlap, which absorbs the wobble)
const EDGE_MARGIN = 0.34; // first/last stroke centre sits this far (share of footW) in from the corner
const OVERSHOOT = 0.22; // strokes run this far (share of footL) past the viewport edge before turning
const SAMPLE_STEP = 5; // target spacing between samples (CSS px)
const MAX_LEAN = 0.12; // radians (~7deg)
const STROKE_EASE = 0.55; // 0 = constant speed, 1 = full sine in-out: the eraser slows into every turn
const TURN_SLOWDOWN = 1.35; // turns take this much longer per px than strokes

/**
 * Optional overrides. Every default is the footer eraser's own value, so `buildEraserPath(w, h)` is unchanged; other
 * consumers (the About orb, lib/aboutOrbMotion.ts) reuse the same hand at a different scale.
 */
export interface EraserPathOptions {
  /** Sprite width in px (skips the viewport-diagonal clamp). */
  sprite?: number;
  /** Stroke spacing as a share of footW. */
  pitch?: number;
  /** 0 = constant speed along a stroke, 1 = full sine in-out. */
  strokeEase?: number;
  /** Turns take this much longer per px than strokes (< 1 = quicker, snappier turns). */
  turnSlowdown?: number;
  /** Skip the lifted lead-in: the path starts on the first stroke. */
  noLead?: boolean;
}

export function buildEraserPath(w: number, h: number, opts: EraserPathOptions = {}): EraserPath {
  const diag = Math.hypot(w, h);
  const sprite = opts.sprite ?? clamp(diag * SPRITE_PER_DIAG, SPRITE_MIN, SPRITE_MAX);
  const strokeEase = opts.strokeEase ?? STROKE_EASE;
  const turnSlowdown = opts.turnSlowdown ?? TURN_SLOWDOWN;
  const footW = sprite * FOOT_W_PER_SPRITE;
  const footL = footW * FOOT_L_PER_W;
  const rnd = mulberry32(0x4e454d4f); // "NEMO"
  const range = (a: number, b: number) => a + (b - a) * rnd();

  // Stroke axis a = (C, C) (down-right). Stepping axis d = (C, -C) (up-right). u = p . d.
  const uMin = -h * C; // bottom-left corner
  const uMax = w * C; // top-right corner
  const margin = footW * EDGE_MARGIN;
  const pitch = footW * (opts.pitch ?? PITCH);
  const strokes = Math.max(2, Math.ceil((uMax - uMin - 2 * margin) / pitch) + 1);
  const du = (uMax - uMin - 2 * margin) / (strokes - 1);
  const over = footL * OVERSHOOT;

  type Pt = [number, number];
  const at = (u: number, s: number, lat: number): Pt => [C * (u + s) + C * lat, C * (s - u) - C * lat];

  interface Seg {
    kind: 'lead' | 'stroke' | 'turn';
    weight: number;
    point: (t: number) => Pt;
    pressAt: (t: number) => number;
  }
  const segs: Seg[] = [];

  /** Stroke endpoints, for the turns that join them. */
  const ends: Array<{ start: Pt; end: Pt; dirX: number; dirY: number }> = [];

  for (let k = 0; k < strokes; k++) {
    const u = uMin + margin + k * du;
    const s0 = Math.max(-u, u);
    const s1 = Math.min(w / C - u, h / C + u);
    const forward = k % 2 === 0;
    const sA = (forward ? s0 : s1) + (forward ? -over : over);
    const sB = (forward ? s1 : s0) + (forward ? over : -over);
    const len = Math.abs(sB - sA);

    const bulge = (rnd() < 0.5 ? -1 : 1) * range(0.025, 0.065) * footW;
    const a1 = range(0.018, 0.034) * footW;
    const l1 = range(260, 420);
    const p1 = range(0, TAU);
    const a2 = range(0.008, 0.014) * footW;
    const l2 = range(90, 150);
    const p2 = range(0, TAU);
    const a3 = range(0.5, 0.9); // tremor, in px
    const l3 = range(26, 44);
    const p3 = range(0, TAU);

    const point = (t: number): Pt => {
      const a = lerp(t, easeInOutSine(t), strokeEase);
      const s = lerp(sA, sB, a);
      const rel = a * len;
      const env = smoothstep(0, 0.09, a) * smoothstep(0, 0.09, 1 - a);
      const lat =
        bulge * Math.sin(Math.PI * a) +
        env *
          (a1 * Math.sin((rel / l1) * TAU + p1) +
            a2 * Math.sin((rel / l2) * TAU + p2) +
            a3 * Math.sin((rel / l3) * TAU + p3));
      return at(u, s, lat);
    };
    const start = point(0);
    const end = point(1);
    const sign = sB > sA ? 1 : -1;
    ends.push({ start, end, dirX: C * sign, dirY: C * sign });
    segs.push({ kind: 'stroke', weight: len, point, pressAt: () => 1 });
  }

  // Turns: rounded U-arcs between the end of one stroke and the start of the next.
  const withTurns: Seg[] = [];
  for (let k = 0; k < strokes; k++) {
    withTurns.push(segs[k]);
    if (k === strokes - 1) break;
    const e = ends[k];
    const n = ends[k + 1];
    const gap = Math.hypot(n.start[0] - e.end[0], n.start[1] - e.end[1]);
    const r = gap * 0.5 * range(0.92, 1.12) + footL * 0.08;
    const c1: Pt = [e.end[0] + e.dirX * r * 0.95, e.end[1] + e.dirY * r * 0.95];
    const c2: Pt = [n.start[0] + e.dirX * r * 0.95, n.start[1] + e.dirY * r * 0.95];
    const arc = gap * 1.6;
    withTurns.push({
      kind: 'turn',
      weight: arc * turnSlowdown,
      point: (t) => {
        const a = lerp(t, easeInOutSine(t), 0.35);
        const m = 1 - a;
        return [
          m * m * m * e.end[0] + 3 * m * m * a * c1[0] + 3 * m * a * a * c2[0] + a * a * a * n.start[0],
          m * m * m * e.end[1] + 3 * m * m * a * c1[1] + 3 * m * a * a * c2[1] + a * a * a * n.start[1],
        ];
      },
      pressAt: () => 1,
    });
  }

  // Lead-in: from the summoned spot in the lower-left to the first stroke's start. Lifted, then pressed down.
  const first = ends[0].start;
  const hover: Pt = [clamp(w * 0.2, sprite * 0.62, w * 0.5), h - sprite * 0.5];
  const leadGap = Math.hypot(first[0] - hover[0], first[1] - hover[1]);
  const lc1: Pt = [hover[0] - sprite * 0.18, hover[1] - leadGap * 0.18];
  const lc2: Pt = [first[0] + footL * 0.35, first[1] + footL * 0.35];
  const lead: Seg = {
    kind: 'lead',
    weight: leadGap * 1.5,
    point: (t) => {
      const a = easeInOutSine(t);
      const m = 1 - a;
      return [
        m * m * m * hover[0] + 3 * m * m * a * lc1[0] + 3 * m * a * a * lc2[0] + a * a * a * first[0],
        m * m * m * hover[1] + 3 * m * m * a * lc1[1] + 3 * m * a * a * lc2[1] + a * a * a * first[1],
      ];
    },
    // Lifted for the first half, then eases down so the first footprints grow out of nothing.
    pressAt: (t) => smoothstep(0.45, 1, t),
  };
  const all = opts.noLead ? withTurns : [lead, ...withTurns];

  // Time budget: samples are uniform in progress, so a segment's share of samples is its share of "time".
  const totalWeight = all.reduce((acc, s) => acc + s.weight, 0);
  const total = Math.max(64, Math.ceil(totalWeight / SAMPLE_STEP));
  const counts = all.map((s) => Math.max(6, Math.round((s.weight / totalWeight) * total)));
  const n = counts.reduce((acc, c) => acc + c, 0) + 1;

  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const press = new Float32Array(n);
  let i = 0;
  all.forEach((seg, si) => {
    const c = counts[si];
    for (let j = 0; j < c; j++, i++) {
      const t = j / c;
      const p = seg.point(t);
      x[i] = p[0];
      y[i] = p[1];
      press[i] = seg.pressAt(t);
    }
  });
  {
    const last = all[all.length - 1];
    const p = last.point(1);
    x[i] = p[0];
    y[i] = p[1];
    press[i] = last.pressAt(1);
  }

  // Path length and the signed speed along the stroke axis (drives the sprite's rocking).
  let length = 0;
  for (let k = 1; k < n; k++) length += Math.hypot(x[k] - x[k - 1], y[k] - y[k - 1]);
  const va = new Float32Array(n);
  let vSum = 0;
  for (let k = 1; k < n - 1; k++) {
    va[k] = ((x[k + 1] - x[k - 1]) * C + (y[k + 1] - y[k - 1]) * C) / 2;
    vSum += Math.abs(va[k]);
  }
  const vRef = Math.max(1e-3, vSum / Math.max(1, n - 2)) * 1.25;
  const lean = new Float32Array(n);
  const R = 10; // box blur radius: smooth rocking through the turns
  for (let k = 0; k < n; k++) {
    let acc = 0;
    let cnt = 0;
    for (let q = Math.max(0, k - R); q <= Math.min(n - 1, k + R); q++) {
      acc += va[q];
      cnt++;
    }
    lean[k] = clamp(acc / cnt / vRef, -1, 1) * MAX_LEAN;
  }

  // Footprint angle: the stroke axis, leaning a little with the sprite, plus a slow human drift.
  const ang = new Float32Array(n);
  const w1 = range(0.045, 0.06);
  const w2 = range(0.02, 0.03);
  const q1 = range(0, TAU);
  const q2 = range(0, TAU);
  for (let k = 0; k < n; k++) {
    const t = k / (n - 1);
    ang[k] = Math.PI / 4 + lean[k] * 0.55 + w1 * Math.sin(t * strokes * 1.7 * Math.PI + q1) + w2 * Math.sin(t * strokes * 4.3 * Math.PI + q2);
  }

  return { n, x, y, lean, ang, press, footW, footL, sprite, length, strokes, w, h };
}

/** Sample the path at a fractional sample index (0..n-1). */
export function sampleIndex(path: EraserPath, idx: number, out: PathSample): PathSample {
  const f = clamp(idx, 0, path.n - 1);
  const i = Math.min(path.n - 2, Math.floor(f));
  const t = f - i;
  out.x = lerp(path.x[i], path.x[i + 1], t);
  out.y = lerp(path.y[i], path.y[i + 1], t);
  out.lean = lerp(path.lean[i], path.lean[i + 1], t);
  out.ang = lerp(path.ang[i], path.ang[i + 1], t);
  out.press = lerp(path.press[i], path.press[i + 1], t);
  return out;
}

export function makeSample(): PathSample {
  return { x: 0, y: 0, lean: 0, ang: 0, press: 0 };
}
