import { HERO_ASSETS, type HeroSetName } from './heroAssets';
import { HERO_DRAW, HERO_SCENE, HERO_STROKES, HERO_STROKE_REF_PROGRESS, HERO_STROKE_TOTAL, resolveHeroPhases, type StrokeLevel } from './heroConfig';
import { coverTransform, heroLayerZoom } from './heroLayout';
import type { HeroContourSet } from './heroStrokeTypes';

/**
 * The stroke intro renderer: the donor animation (Ridgeline) ported onto the hero's own layers.
 *
 * What is the donor's, unchanged
 *   - ONE 2D canvas that is never cleared: every frame only the new piece of each live stroke is added, so the picture accumulates
 *   - eight levels (HERO_STROKES.levels): four contour passes (long thin lines), then four hatch passes (short coloured dabs)
 *   - a stroke starts at level.t + i / n * level.sp and eases out (1 - (1 - u)^2) along its own path
 *   - contours are chopped into ~40 art-unit strokes; each takes the mean colour of its vertices x 0.8
 *   - hatches: one per cell, jittered, angled ALONG the contour (perpendicular to the luminance gradient), coloured from the
 *     image, started in a top-left -> bottom-right sweep with scatter
 *   - the crossfade: scene smoothstep in with a focus pull, strokes fade out over r in [.4, 1]
 *
 * What is adapted to the hero
 *   - the "image" is what the scene shows when the intro ends: background + cloud (the mountain is withheld until the scroll phase).
 *     Contours are traced from those two layers (scripts/hero/build_hero_contours.py) and kept in each layer's own image space.
 *     They are mapped to the screen through the SAME transform the shader applies to that layer (cover fit x the layer's own parallax
 *     zoom, see layerMap), so the strokes sit on the real edges at any viewport, even though the two layers scale differently.
 *   - strokes are generated in screen space from a composite of the two layers drawn through those transforms, graded the way the
 *     scene grades its pixels (exposure / saturation / vibrance / scrim) so the crossfade does not shift tone
 *   - background contours hidden behind the opaque cloud bank are culled per vertex against the cloud's real on-screen alpha
 *   - the hatch "hand" is seeded (the same on every load) instead of Math.random
 *   - performance: typed-array hatch storage, a per-frame time budget, hatches re-stroked in steps rather than every frame
 */

/** art -> screen px for one layer: X = a * xa + e, Y = d * ya + f. Mirrors the shader's `layer()`; every layer shares one cover transform, only the zoom differs. */
export interface LayerMap {
  a: number;
  d: number;
  e: number;
  f: number;
}

export function layerMap(viewW: number, viewH: number, artW: number, artH: number, imageAspect: number, zoom: number): LayerMap {
  const c = coverTransform(viewW / viewH, imageAspect);
  const [sx, sy] = c.scale;
  const [ox, oy] = c.offset;
  return {
    a: (viewW * zoom) / (artW * sx),
    e: viewW * (zoom * (-ox / sx - 0.5) + 0.5),
    d: (viewH * zoom) / (artH * sy),
    f: viewH * (0.5 - zoom * ((1 - oy) / sy - 0.5)),
  };
}

/* ---------------------------------------------------------------------------------------------------------- helpers */

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/** Small deterministic PRNG (mulberry32), the same one heroBrush used: the "hand" is identical on every load. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A decoded raster sampled in SCREEN coordinates (CSS px of the stroke canvas). */
interface Sampler {
  w: number;
  h: number;
  sx: number;
  sy: number;
  d: Uint8ClampedArray;
}

function offset(m: Sampler, X: number, Y: number): number {
  const ix = Math.min(m.w - 1, Math.max(0, (X * m.sx) | 0));
  const iy = Math.min(m.h - 1, Math.max(0, (Y * m.sy) | 0));
  return (iy * m.w + ix) * 4;
}

/**
 * Draw the layers through their on-screen transforms into a small canvas and read it back. `cloudOnly` gives the cloud's own
 * alpha (the occlusion mask); otherwise it is the composite: background, then cloud over it.
 */
function rasterise(
  w: number,
  h: number,
  q: number,
  bg: CanvasImageSource,
  cl: CanvasImageSource,
  art: { width: number; height: number },
  maps: { bg: LayerMap; cl: LayerMap },
  cloudOnly: boolean
): Sampler {
  const pw = Math.max(2, Math.round(w * q));
  const ph = Math.max(2, Math.round(h * q));
  const c = document.createElement('canvas');
  c.width = pw;
  c.height = ph;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.imageSmoothingEnabled = true;
  x.imageSmoothingQuality = 'high';
  const put = (img: CanvasImageSource, m: LayerMap) => x.drawImage(img, m.e * q, m.f * q, art.width * m.a * q, art.height * m.d * q);
  if (!cloudOnly) put(bg, maps.bg);
  put(cl, maps.cl);
  return { w: pw, h: ph, sx: pw / w, sy: ph / h, d: x.getImageData(0, 0, pw, ph).data };
}

/* The scene's own grade (HeroSceneMaterial step 2), applied to a stroke colour so the strokes land in the tone the scene settles to.
   Same maths, same HERO_SCENE numbers, in linear light like the shader. The foil is not reproduced: it arrives with the crossfade. */
const LIN = new Float32Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});
const toSrgb = (x: number) => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);

type Grade = (r: number, g: number, b: number, u: number, v: number) => number; // returns a 6-bit-per-channel palette key

/** One CSS colour string per 18-bit key, made on first use: tens of thousands of strokes share a few thousand colours. */
const PALETTE: string[] = [];
function css(key: number): string {
  let s = PALETTE[key];
  if (!s) {
    const e = (v: number) => (v << 2) | (v >> 4);
    s = PALETTE[key] = `rgb(${e(key >> 12)},${e((key >> 6) & 63)},${e(key & 63)})`;
  }
  return s;
}

function makeGrade(aspect: number): Grade {
  const G = HERO_SCENE.grade;
  const S = HERO_SCENE.scrim;
  const portrait = 1 - smoothstep(0.85, 1.15, aspect); // as HeroScene: 0 landscape .. 1 portrait, blended near square
  return (r, g, b, u, v) => {
    const R = LIN[Math.round(r)], Gc = LIN[Math.round(g)], B = LIN[Math.round(b)];
    const lum = R * 0.2126 + Gc * 0.7152 + B * 0.0722;
    const mx = Math.max(R, Gc, B);
    const chroma = (mx - Math.min(R, Gc, B)) / Math.max(mx, 1e-4);
    const k = G.saturation * (1 + G.vibrance * (1 - chroma));
    const scrimH = S.horizontal * (1 - smoothstep(0, S.reach, u));
    const scrimV = S.vertical * (0.55 + 0.45 * Math.sin(v * Math.PI));
    const f = G.exposure * (1 - (scrimH + (scrimV - scrimH) * portrait));
    const q = (c: number) => Math.min(63, Math.max(0, Math.round(toSrgb(Math.max(0, (lum + (c - lum) * k) * f)) / 4.047)));
    return (q(R) << 12) | (q(Gc) << 6) | q(B);
  };
}

/* ------------------------------------------------------------------------------------------------------------ plans */

/** A contour stroke: a short polyline (screen px) that eases out along its length. */
interface Contour {
  p: number[];
  c: number[];
  len: number;
  col: number;
  t: number;
  dur: number;
  d: number;
}

/** All the strokes of one hatch level, in start order, as typed arrays. */
interface Hatch {
  n: number;
  x0: Float32Array;
  y0: Float32Array;
  x1: Float32Array;
  y1: Float32Array;
  col: Uint32Array;
  t: Float32Array;
  d: Float32Array;
  len: number;
  width: number;
}

interface LevelPlan {
  lv: StrokeLevel;
  contours: Contour[] | null;
  hatch: Hatch | null;
  lo: number; // first stroke that is not finished: everything before it is done
}

export interface StrokePlan {
  set: HeroSetName;
  w: number;
  h: number;
  levels: LevelPlan[];
}

export interface PlanInput {
  set: HeroSetName;
  w: number;
  h: number;
  data: HeroContourSet;
  bg: CanvasImageSource;
  cloud: CanvasImageSource;
  coarse: boolean;
}

export function buildPlan({ set, w, h, data, bg, cloud, coarse }: PlanInput): StrokePlan {
  const B = HERO_STROKES;
  const art = { width: data.width, height: data.height };
  const aspect = w / h;
  const k = Math.max(w / art.width, h / art.height); // the donor's k: art units -> screen px at the cover fit
  const imageAspect = HERO_ASSETS[set].aspect;
  const maps = {
    bg: layerMap(w, h, art.width, art.height, imageAspect, heroLayerZoom('background', HERO_STROKE_REF_PROGRESS)),
    cl: layerMap(w, h, art.width, art.height, imageAspect, heroLayerZoom('cloud', HERO_STROKE_REF_PROGRESS)),
  };

  // the donor samples the image at half (m1) and an eighth (m2) of its art resolution, and so do we, in screen space
  const unit = (a: number) => 1 / (a * k);
  const m1 = rasterise(w, h, unit(B.sample.fine), bg, cloud, art, maps, false);
  const m2 = rasterise(w, h, unit(B.sample.coarse), bg, cloud, art, maps, false);
  const cm = rasterise(w, h, unit(B.sample.fine), bg, cloud, art, maps, true);
  const grade = makeGrade(aspect);
  const rand = rng(B.seed);

  const levels: LevelPlan[] = B.levels.map((lv, li) => ({
    lv,
    contours: lv.kind === 'contour' ? buildContours(li, lv, data, maps, m1, cm, grade, w, h) : null,
    hatch: lv.kind === 'hatch' ? buildHatch(lv, k * (coarse ? B.budget.cell.coarse : B.budget.cell.fine), k, m1, m2, grade, w, h, rand) : null,
    lo: 0,
  }));
  return { set, w, h, levels };
}

/** Corner-cutting passes applied to every traced contour (Chaikin, ends pinned): turns the faceted simplified polylines into flowing lines. */
const SMOOTH_PASSES = 2;

function chaikin(x: number[], y: number[]): [number[], number[]] {
  const ox = [x[0]], oy = [y[0]];
  for (let i = 0; i < x.length - 1; i++) {
    const last = i === x.length - 2;
    ox.push(x[i] * 0.75 + x[i + 1] * 0.25);
    oy.push(y[i] * 0.75 + y[i + 1] * 0.25);
    if (!last) {
      ox.push(x[i] * 0.25 + x[i + 1] * 0.75);
      oy.push(y[i] * 0.25 + y[i + 1] * 0.75);
    }
  }
  ox.push(x[x.length - 1]);
  oy.push(y[y.length - 1]);
  return [ox, oy];
}

/** A stretch of a polyline that is on screen and not hidden by the cloud: art coords (for lengths) and screen coords. */
interface Run {
  ax: number[];
  ay: number[];
  X: number[];
  Y: number[];
}

/** Contour level `li`: decode, map through each polyline's own layer, cull what the cloud hides, chop to ~40 art units, colour. */
function buildContours(li: number, lv: StrokeLevel, data: HeroContourSet, maps: { bg: LayerMap; cl: LayerMap }, m1: Sampler, cm: Sampler, grade: Grade, w: number, h: number): Contour[] {
  const C = HERO_STROKES.contour;
  const STEP = 8; // art units: vertices are densified to this, so the cloud cull lands within a few px of the bank's edge
  const margin = 24;
  const out: Contour[] = [];

  for (const poly of data.levels[li] ?? []) {
    const m = poly[0] === 0 ? maps.bg : maps.cl;
    const hidesUnderCloud = poly[0] === 0;

    // decode, round the simplified corners (the data is Douglas-Peucker'd to stay small), densify: all in art units
    let px: number[] = [poly[1]];
    let py: number[] = [poly[2]];
    for (let i = 3; i < poly.length; i += 2) {
      px.push(px[px.length - 1] + poly[i]);
      py.push(py[py.length - 1] + poly[i + 1]);
    }
    for (let pass = 0; pass < SMOOTH_PASSES && px.length > 2; pass++) [px, py] = chaikin(px, py);
    const ax: number[] = [px[0]];
    const ay: number[] = [py[0]];
    for (let i = 1; i < px.length; i++) {
      const x0 = px[i - 1], y0 = py[i - 1];
      const n = Math.max(1, Math.round(Math.hypot(px[i] - x0, py[i] - y0) / STEP));
      for (let s = 1; s <= n; s++) {
        ax.push(x0 + ((px[i] - x0) * s) / n);
        ay.push(y0 + ((py[i] - y0) * s) / n);
      }
    }

    // visible runs
    let run: Run | null = null;
    const runs: Run[] = [];
    for (let i = 0; i < ax.length; i++) {
      const X = m.a * ax[i] + m.e;
      const Y = m.d * ay[i] + m.f;
      const inside = X > -margin && X < w + margin && Y > -margin && Y < h + margin;
      const shown = inside && (!hidesUnderCloud || cm.d[offset(cm, X, Y) + 3] < 153); // cloud alpha < 0.6: the background shows
      if (shown) {
        if (!run) runs.push((run = { ax: [], ay: [], X: [], Y: [] }));
        run.ax.push(ax[i]);
        run.ay.push(ay[i]);
        run.X.push(X);
        run.Y.push(Y);
      } else run = null;
    }

    // the donor's chop: close a stroke every ~chunk art units of path
    for (const r of runs) {
      let a: number[] = [r.X[0], r.Y[0]];
      let acc = 0;
      let accArt = 0;
      for (let j = 1; j < r.X.length; j++) {
        const dArt = Math.hypot(r.ax[j] - r.ax[j - 1], r.ay[j] - r.ay[j - 1]);
        acc += dArt;
        accArt += dArt;
        a.push(r.X[j], r.Y[j]);
        if (acc >= C.chunk || j === r.X.length - 1) {
          if (a.length >= 4) out.push(contour(a, accArt, m1, grade, w, h, C.ink, C.lift));
          a = [r.X[j], r.Y[j]];
          acc = 0;
          accArt = 0;
        }
      }
    }
  }

  const kept = out.filter((s) => s.len >= 1);
  kept.forEach((s, i) => {
    s.t = lv.t + (i / kept.length) * lv.sp;
    s.dur = s.dur / C.speed + C.lead; // dur held the art length until now: the donor's len / 220 + .2
  });
  return kept;
}

function contour(p: number[], lenArt: number, m: Sampler, grade: Grade, w: number, h: number, ink: number, lift: number): Contour {
  const c = [0];
  let r = 0, g = 0, b = 0, n = 0;
  for (let j = 0; j < p.length; j += 2) {
    if (j) c.push(c[c.length - 1] + Math.hypot(p[j] - p[j - 2], p[j + 1] - p[j - 1]));
    const o = offset(m, p[j], p[j + 1]);
    r += m.d[o];
    g += m.d[o + 1];
    b += m.d[o + 2];
    n++;
  }
  const f = ink / n;
  const up = (v: number) => v + (CREAM - v) * lift;
  const mx = p[(p.length >> 2) << 1], my = p[((p.length >> 2) << 1) + 1];
  return { p, c, len: c[c.length - 1], col: grade(up(r * f), up(g * f), up(b * f), mx / w, 1 - my / h), t: 0, dur: lenArt, d: 0 };
}

/**
 * One hatch level: a jittered cell grid over the screen, each stroke angled along the image's own contour, coloured from it,
 * ordered by the donor's sweep key (so it starts top-left and travels bottom-right with scatter).
 */
function buildHatch(lv: StrokeLevel, cell: number, k: number, m1: Sampler, m2: Sampler, grade: Grade, w: number, h: number, rand: () => number): Hatch {
  const H = HERO_STROKES.hatch;
  const hs = lv.hs! * cell; // cell: screen px per art unit (k, x the coarse-pointer cell scale)
  const len = lv.len! * cell;
  const e = H.gradEps * k;
  const src = lv.hs! >= H.coarseHs ? m2 : m1; // donor: `hs >= 9 ? m2 : m1` (its two big levels read the coarse sample)
  const lum = (X: number, Y: number) => {
    const o = offset(m2, X, Y);
    return 0.3 * m2.d[o] + 0.59 * m2.d[o + 1] + 0.11 * m2.d[o + 2];
  };

  const cap = (Math.ceil(w / hs) + 1) * (Math.ceil(h / hs) + 1);
  const X0 = new Float32Array(cap), Y0 = new Float32Array(cap), X1 = new Float32Array(cap), Y1 = new Float32Array(cap);
  const COL = new Uint32Array(cap);
  const keys = new Float64Array(cap);
  let n = 0;
  let kmax = 1;

  for (let y = hs / 2; y < h; y += hs) {
    for (let x = hs / 2; x < w; x += hs) {
      const X = x + (rand() - 0.5) * hs;
      const Y = y + (rand() - 0.5) * hs;
      const gx = lum(X + e, Y) - lum(X - e, Y);
      const gy = lum(X, Y + e) - lum(X, Y - e);
      const a = (Math.hypot(gx, gy) > H.gradMin ? Math.atan2(gy, gx) + Math.PI / 2 : H.flat) + (rand() - 0.5) * H.wobble;
      const dx = (Math.cos(a) * len) / 2;
      const dy = (Math.sin(a) * len) / 2;
      X0[n] = X - dx;
      Y0[n] = Y - dy;
      X1[n] = X + dx;
      Y1[n] = Y + dy;

      const o1 = offset(src, X0[n], Y0[n]);
      const o2 = offset(src, X1[n], Y1[n]);
      COL[n] = grade((src.d[o1] + src.d[o2]) / 2, (src.d[o1 + 1] + src.d[o2 + 1]) / 2, (src.d[o1 + 2] + src.d[o2 + 2]) / 2, X / w, 1 - Y / h);

      keys[n] = (X * H.sweep[0] + Y * H.sweep[1]) / k + rand() * H.scatter;
      if (keys[n] > kmax) kmax = keys[n];
      n++;
    }
  }

  // order by key without a comparator sort: pack (quantised key, index) into one float and let the typed-array sort do it
  const IDX = 262144; // 2^18 strokes per level is far beyond what any viewport produces
  const packed = new Float64Array(n);
  const scale = 1048575 / Math.max(kmax, 1);
  for (let i = 0; i < n; i++) packed[i] = Math.round(Math.max(0, keys[i]) * scale) * IDX + i;
  packed.sort();

  const out: Hatch = {
    n,
    x0: new Float32Array(n), y0: new Float32Array(n), x1: new Float32Array(n), y1: new Float32Array(n),
    col: new Uint32Array(n), t: new Float32Array(n), d: new Float32Array(n),
    len, width: lv.w * cell,
  };
  for (let i = 0; i < n; i++) {
    const s = packed[i] % IDX;
    out.x0[i] = X0[s];
    out.y0[i] = Y0[s];
    out.x1[i] = X1[s];
    out.y1[i] = Y1[s];
    out.col[i] = COL[s];
    out.t[i] = lv.t + (i / n) * lv.sp;
  }
  return out;
}

/* ----------------------------------------------------------------------------------------------------------- drawing */

/** A path from distance a to b along a polyline (the donor's seg()). */
function seg(ctx: CanvasRenderingContext2D, s: Contour, a: number, b: number) {
  const { p, c } = s;
  let i = 1;
  while (i < c.length - 1 && c[i] < a) i++;
  let u = (a - c[i - 1]) / (c[i] - c[i - 1] || 1);
  ctx.moveTo(p[2 * i - 2] + (p[2 * i] - p[2 * i - 2]) * u, p[2 * i - 1] + (p[2 * i + 1] - p[2 * i - 1]) * u);
  let j = i;
  while (j < c.length && c[j] <= b) {
    ctx.lineTo(p[2 * j], p[2 * j + 1]);
    j++;
  }
  if (j < c.length) {
    u = (b - c[j - 1]) / (c[j] - c[j - 1] || 1);
    ctx.lineTo(p[2 * j - 2] + (p[2 * j] - p[2 * j - 2]) * u, p[2 * j - 1] + (p[2 * j + 1] - p[2 * j - 1]) * u);
  }
}

/** The site's cream (--cream #F5F3EF), as a channel value: contour ink is lifted toward it. */
const CREAM = 243;
const easeOut = (u: number) => 1 - (1 - u) * (1 - u);

export interface RenderOptions {
  /** Draw everything that is due, now, with no frame budget and no dropping (used after a resize, when the canvas was cleared). */
  catchUp?: boolean;
}

export class HeroStrokeEngine {
  private ctx: CanvasRenderingContext2D;
  private plan: StrokePlan | null = null;
  private dpr = 1;
  private coarse: boolean;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.coarse = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
  }

  get ready() {
    return this.plan !== null;
  }
  get set(): HeroSetName | null {
    return this.plan?.set ?? null;
  }
  get size(): [number, number] | null {
    return this.plan ? [this.plan.w, this.plan.h] : null;
  }

  /** (Re)build for the canvas's current size. The canvas is cleared: call render({ catchUp: true }) afterwards to repaint to the present moment. */
  build(set: HeroSetName, data: HeroContourSet, bg: CanvasImageSource, cloud: CanvasImageSource) {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w < 2 || h < 2) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, HERO_STROKES.budget.maxDpr);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.ctx.lineJoin = 'round';
    this.plan = buildPlan({ set, w, h, data, bg, cloud, coarse: this.coarse });
  }

  /** Paint the strokes due at `progress` (hero progress) and set the strokes' own crossfade opacity. */
  render(progress: number, opts: RenderOptions = {}) {
    const plan = this.plan;
    if (!plan) return;
    const t = clamp01(progress / HERO_DRAW.end) * HERO_STROKE_TOTAL; // donor seconds
    this.paint(plan, t, !!opts.catchUp);
    const { fade } = resolveHeroPhases(progress);
    this.canvas.style.opacity = String(1 - clamp01((fade - 0.4) / 0.6)); // donor: cv.style.opacity = 1 - clamp((r - .4) / .6)
  }

  dispose() {
    this.plan = null;
    this.canvas.width = this.canvas.height = 0;
  }

  private paint(plan: StrokePlan, t: number, catchUp: boolean) {
    const ctx = this.ctx;
    const Bd = HERO_STROKES.budget;
    const frameMs = this.coarse ? Bd.frameMs.coarse : Bd.frameMs.fine;
    const t0 = performance.now();
    let spent = false;
    let tick = 0;
    let lastCol = -1;

    for (const L of plan.levels) {
      const { lv } = L;
      ctx.globalAlpha = lv.a;
      lastCol = -1;

      if (L.contours) {
        // contours: the donor's loop, verbatim (they are few, so they are never budgeted)
        const out = L.contours;
        ctx.lineCap = 'round';
        ctx.lineWidth = lv.w;
        let lastC = -1;
        for (let i = L.lo; i < out.length; i++) {
          const s = out[i];
          if (s.t > t) break;
          if (s.d >= s.len) continue;
          const u = clamp01((t - s.t) / s.dur);
          const target = easeOut(u) * s.len;
          if (target > s.d) {
            if (s.col !== lastC) ctx.strokeStyle = css((lastC = s.col));
            ctx.beginPath();
            seg(ctx, s, s.d, target);
            ctx.stroke();
            s.d = target;
          }
        }
        while (L.lo < out.length && out[L.lo].d >= out[L.lo].len) L.lo++;
        continue;
      }

      const H = L.hatch!;
      if (!H || spent) continue;
      const life = HERO_STROKES.hatch.life;
      ctx.lineCap = 'round';
      ctx.lineWidth = H.width;
      for (let i = L.lo; i < H.n; i++) {
        if (H.t[i] > t) break;
        if (H.d[i] >= H.len) continue;
        const age = t - H.t[i];
        if (!catchUp) {
          if ((++tick & 31) === 0 && performance.now() - t0 > frameMs) {
            spent = true;
            break;
          }
          if (H.d[i] === 0 && age > Bd.stale) {
            H.d[i] = H.len; // too late to be worth drawing: drop it rather than replay it
            continue;
          }
        }
        const u = clamp01(age / life);
        const target = easeOut(u) * H.len;
        if (u >= 1 || target - H.d[i] >= Bd.step * H.len) {
          const a = H.d[i] / H.len;
          const b = target / H.len;
          const dx = H.x1[i] - H.x0[i], dy = H.y1[i] - H.y0[i];
          if (H.col[i] !== lastCol) ctx.strokeStyle = css((lastCol = H.col[i]));
          ctx.beginPath();
          ctx.moveTo(H.x0[i] + dx * a, H.y0[i] + dy * a);
          ctx.lineTo(H.x0[i] + dx * b, H.y0[i] + dy * b);
          ctx.stroke();
          H.d[i] = target;
        }
      }
      while (L.lo < H.n && H.d[L.lo] >= H.len) L.lo++;
    }
    ctx.globalAlpha = 1;
  }
}

/** Helper for callers that want the stage a donor-second belongs to (documentation + debugging). */
export function strokeStageAt(t: number): 'outline' | 'detail' | 'crossfade' {
  if (t >= HERO_STROKES.reveal.at) return 'crossfade';
  const first = HERO_STROKES.levels.find((l) => l.stage === 'detail')!;
  return t < first.t ? 'outline' : 'detail';
}
