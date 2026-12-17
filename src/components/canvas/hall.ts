/**
 * The vault hall: everything about the corridor that needs no React and no three.js.
 *
 *   planHall      anchor pose per card: a volumetric field of slabs scattered
 *                 around the -Z axis (Zero-G reference layout, shared by both modes)
 *   cardVisibility distance fade + culling (with hysteresis) for one card
 *   HallScroll    wheel / drag / key input -> damped, rubber-banded travel,
 *                 with a hand-off back to the page so the hall never traps scroll
 *   buildHallLines the architecture (bulkhead ribs, corner rails, box-grid lines, the far aperture)
 *   planDrift     seeded float constants (ported from the old zero-g planner)
 *
 * World: the camera slides along -Z from z = 0. `travel` is how far it has gone,
 * so a card at anchor z is `dz = -z - travel` units ahead of the lens.
 */

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/* ------------------------------------------------------------------ *
 * Layout
 * ------------------------------------------------------------------ */

export const HALL = {
  /** distance from the lens to the first card at rest */
  entry: 3.4,
  /** keyboard / button travel: roughly three cards of the densest layout */
  nudge: 1.2,
  /** how far past the last card the camera stops (about the entry distance, so the last card rests un-pushed like the first, see PUSH in vaultFx.ts) */
  standOff: 3.3,
} as const;

/**
 * The field: cards are scattered through the whole cross-section of a square
 * "tunnel" around the -Z axis (not pinned to two walls). Perspective does the
 * rest: far cards bunch up small near the middle of the frame, near cards sweep
 * out to the edges big and cropped, and everything overlaps.
 */
export const FIELD = {
  /** depth (units ahead of the lens) at which the field's edge meets the frame edge */
  refDepth: 4.6,
  /** innermost ring, as a fraction of the field */
  rMin: 0.1,
  /** the lens's clear lane: a slab's centre stays outside this box (half a slab + the camera's parallax), so the camera glides past slabs, never through one */
  laneX: 0.62,
  laneY: 0.95,
  /** z gap between consecutive cards: dense on wide stages, roomier on phones */
  stepNarrow: 0.66,
  stepWide: 0.42,
  /** facing: lean toward the axis with distance from it, plus seeded jitter (rad) */
  yawLean: 0.26,
  yawJitter: 0.24,
  pitchLean: 0.14,
  pitchJitter: 0.12,
  rollJitter: 0.34,
  /** the slab's footprint, for the no-interpenetration pass */
  footW: 1.05,
  footH: 1.75,
  /** footprints this close in x/y must also be this far apart in z */
  minGapZ: 0.7,
} as const;

/** Vertical field of view for a stage aspect: portrait stages get a wider lens so the field still reads. */
export const BASE_FOV = 50;
export const fovFor = (aspect: number) => clamp(BASE_FOV + (1.2 - aspect) * 22, BASE_FOV, 66);

export interface HallLayout {
  count: number;
  /** x,y,z per card */
  pos: Float32Array;
  yaw: Float32Array;
  pitch: Float32Array;
  roll: Float32Array;
  /** -1 left of the axis, +1 right (hover feedback / HUD only) */
  side: Int8Array;
  /** z gap between consecutive cards */
  step: number;
  /** distance fade for this stage size (wide stages see further) */
  fade: HallFade;
  /** max camera travel */
  length: number;
  /** z of the last card */
  zEnd: number;
  halfW: number;
  halfH: number;
}

export interface HallFade {
  from: number;
  to: number;
  cullFar: number;
}

/** Stable per-index noise in [0,1): a card keeps its jitter when the deck is filtered. */
function hash(i: number, k: number) {
  let h = Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca6b);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return ((h >>> 0) % 100000) / 100000;
}

const GOLDEN_ANGLE = 2.399963229728653;

/**
 * `aspect` = stage width / height. The field is sized from the actual lens, so
 * a phone in portrait and an ultrawide both get a frame full of slabs: the
 * cross-section follows the stage aspect, and the z-spacing and draw distance
 * tighten / relax with it.
 */
export function planHall(count: number, aspect: number): HallLayout {
  const t = clamp((aspect - 0.6) / 1.4, 0, 1);
  const step = FIELD.stepNarrow + (FIELD.stepWide - FIELD.stepNarrow) * t;
  const tanH = Math.tan((fovFor(aspect) * Math.PI) / 360);
  const fieldH = tanH * FIELD.refDepth;
  const fieldW = fieldH * clamp(aspect, 0.5, 2.6);
  const layout: HallLayout = {
    count,
    pos: new Float32Array(count * 3),
    yaw: new Float32Array(count),
    pitch: new Float32Array(count),
    roll: new Float32Array(count),
    side: new Int8Array(count),
    step,
    fade: { from: 7 + 1.0 * t, to: 12.5 + 1.5 * t, cullFar: 13.5 + 1.5 * t },
    length: 0,
    zEnd: -HALL.entry,
    // the room encloses the field plus half a slab and a little air
    halfW: fieldW + 0.85,
    halfH: fieldH + 1.1,
  };

  /** square-ring placement: angle around the axis + ring fraction, kept out of the lens lane */
  const place = (i: number, bump: number) => {
    const ang = i * GOLDEN_ANGLE + (hash(i, 0) - 0.5) * 0.5 + bump;
    const ring = FIELD.rMin + (1 - FIELD.rMin) * Math.pow(hash(i, 1), 0.8);
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const m = Math.max(Math.abs(c), Math.abs(s));
    let x = (c / m) * ring * fieldW;
    let y = (s / m) * ring * fieldH;
    if (Math.abs(x) < FIELD.laneX && Math.abs(y) < FIELD.laneY) {
      if (Math.abs(x) / FIELD.laneX >= Math.abs(y) / FIELD.laneY) x = (x < 0 ? -1 : 1) * FIELD.laneX;
      else y = (y < 0 ? -1 : 1) * FIELD.laneY;
    }
    return { x, y };
  };

  for (let i = 0; i < count; i++) {
    const z = -(HALL.entry + i * step + (hash(i, 5) - 0.5) * step * 0.5);
    // nudge the angle until no earlier card's footprint is stacked too close in z
    let best = place(i, 0);
    for (let tries = 0; tries < 16; tries++) {
      const p = place(i, tries * 0.37);
      best = p;
      let clash = false;
      for (let j = 0; j < i && !clash; j++) {
        if (
          Math.abs(layout.pos[j * 3 + 2] - z) < FIELD.minGapZ &&
          Math.abs(layout.pos[j * 3] - p.x) < FIELD.footW &&
          Math.abs(layout.pos[j * 3 + 1] - p.y) < FIELD.footH
        ) clash = true;
      }
      if (!clash) break;
    }
    const xn = best.x / fieldW;
    const yn = best.y / fieldH;
    layout.side[i] = best.x < 0 ? -1 : 1;
    layout.pos[i * 3] = best.x;
    layout.pos[i * 3 + 1] = best.y;
    layout.pos[i * 3 + 2] = z;
    // lean in toward the axis, like slabs pinned around a room; jitter keeps it loose
    layout.yaw[i] = -xn * FIELD.yawLean + (hash(i, 2) - 0.5) * FIELD.yawJitter;
    layout.pitch[i] = yn * FIELD.pitchLean + (hash(i, 3) - 0.5) * FIELD.pitchJitter;
    layout.roll[i] = (hash(i, 4) - 0.5) * FIELD.rollJitter;
  }
  layout.zEnd = count > 0 ? layout.pos[(count - 1) * 3 + 2] : -HALL.entry;
  layout.length = count > 1 ? Math.max(0, -layout.zEnd - HALL.standOff) : 0;
  return layout;
}

/** 1-based index of the slab you are standing at, for the HUD. */
export function slabAt(travel: number, count: number, step: number) {
  return count === 0 ? 0 : clamp(Math.round(travel / Math.max(step, 1e-3)) + 1, 1, count);
}

/* ------------------------------------------------------------------ *
 * Distance fade + culling
 * ------------------------------------------------------------------ */

export const FADE: HallFade & { cullNear: number; hysteresis: number } = {
  /** veil starts / is fully opaque (units ahead of the lens); planHall overrides per stage size */
  from: 8,
  to: 14,
  cullFar: 15,
  /** a card that has passed the lens */
  cullNear: -1,
  /** margin before a culled card is brought back (no flicker at the edge) */
  hysteresis: 2,
};

/** `veil`: 0 = clear, 1 = dissolved into the void. `cull`: skip render + physics. */
export function cardVisibility(dz: number, wasCulled: boolean, fade: HallFade = FADE) {
  const far = smoothstep(fade.from, fade.to, dz);
  const near = 1 - smoothstep(0.3, 1.2, dz);
  const veil = Math.max(far, near);
  const cull = wasCulled
    ? !(dz < fade.cullFar - FADE.hysteresis && dz > FADE.cullNear + FADE.hysteresis * 0.5)
    : dz > fade.cullFar || dz < FADE.cullNear;
  return { veil, cull };
}

/** Entrance sweep: a front of light that travels down the hall. t01 in [0,1]. */
export function introReveal(t01: number, dz: number) {
  const e = 1 - (1 - t01) ** 3;
  return clamp((e * 38 - dz) / 10, 0, 1);
}

/* ------------------------------------------------------------------ *
 * Scroll physics
 * ------------------------------------------------------------------ */

export const SCROLL = {
  /** world units per wheel px / per finger px (the field is ~3x denser per unit than the old two-wall hall) */
  wheel: 0.005,
  drag: 0.007,
  /** critically damped follow time (s); heavier = more weight */
  smoothTime: 0.55,
  smoothTimeReduced: 0.12,
  /** how far past an end the hall can be pulled, and how hard it resists */
  overMax: 1.1,
  /** px of sustained outward push before the page takes over */
  handoffWheel: 380,
  handoffDrag: 110,
  /** gap (ms) that separates two wheel gestures */
  gestureGap: 200,
  /** a page scroll this recent (ms) keeps the whole next gesture on the page */
  pageRecent: 140,
  /** seconds without input before an overscrolled hall relaxes */
  relaxAfter: 0.09,
  momentum: 0.3,
} as const;

/** Unity-style critically damped spring: weighted, no overshoot, velocity-continuous. */
export function smoothDamp(cur: number, target: number, vel: number, smoothTime: number, dt: number) {
  const omega = 2 / Math.max(smoothTime, 1e-4);
  const x = omega * dt;
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = cur - target;
  const temp = (vel + omega * change) * dt;
  return { value: target + (change + temp) * e, vel: (vel - omega * temp) * e };
}

export class HallScroll {
  pos = 0;
  target = 0;
  vel = 0;
  min = 0;
  max = 0;
  reduced = false;

  private lastInput = -1e9;
  private lastWheel = -1e9;
  private lastPage = -1e9;
  private owner: 'hall' | 'page' = 'hall';
  private pressure = 0;
  private dragVel = 0;

  setRange(max: number) {
    this.max = Math.max(0, max);
    this.target = clamp(this.target, this.min, this.max);
  }
  reset(pos = 0) {
    this.pos = pos;
    this.target = clamp(0, this.min, this.max);
    this.vel = 0;
    this.pressure = 0;
  }
  /** call from a window scroll listener */
  notePageScroll(now: number) {
    this.lastPage = now;
  }
  get progress() {
    return this.max > 0 ? clamp(this.pos / this.max, 0, 1) : 0;
  }
  /** is the target already at an end that `dir` pushes against */
  private pinned(dir: number) {
    return (dir < 0 && this.target <= this.min + 1e-3) || (dir > 0 && this.target >= this.max - 1e-3);
  }
  /** apply `units` of travel; pulling past an end meets quadratic resistance */
  private push(units: number) {
    const over = this.target < this.min ? this.min - this.target : this.target > this.max ? this.target - this.max : 0;
    const outward = (units < 0 && this.target <= this.min) || (units > 0 && this.target >= this.max);
    const k = outward ? (1 - clamp(over / SCROLL.overMax, 0, 1)) ** 2 : 1;
    this.target = clamp(this.target + units * k, this.min - SCROLL.overMax, this.max + SCROLL.overMax);
  }

  /** Wheel input in px. Returns true if the hall consumed it (caller prevents default). */
  wheel(dy: number, now: number): boolean {
    if (now - this.lastWheel > SCROLL.gestureGap) {
      this.owner = now - this.lastPage < SCROLL.pageRecent ? 'page' : 'hall';
      this.pressure = 0;
    }
    this.lastWheel = now;
    if (this.owner === 'page') return false;
    const dir = Math.sign(dy);
    if (this.pinned(dir)) {
      this.pressure += Math.abs(dy);
      if (this.pressure > SCROLL.handoffWheel) {
        this.owner = 'page';
        return false;
      }
    } else {
      this.pressure = Math.max(0, this.pressure - Math.abs(dy));
    }
    this.lastInput = now;
    this.push(dy * SCROLL.wheel);
    return true;
  }

  dragStart(now: number) {
    this.pressure = 0;
    this.dragVel = 0;
    this.lastInput = now;
  }
  /** Finger / pointer delta in px. Returns px the page should scroll instead (0 when the hall took it). */
  dragMove(dy: number, now: number, dt: number): number {
    const dir = -Math.sign(dy);
    if (this.pinned(dir) && this.pressure >= SCROLL.handoffDrag) return -dy;
    if (this.pinned(dir)) this.pressure += Math.abs(dy);
    else this.pressure = Math.max(0, this.pressure - Math.abs(dy));
    this.lastInput = now;
    const before = this.target;
    this.push(-dy * SCROLL.drag);
    const inst = (this.target - before) / Math.max(dt, 1 / 240);
    this.dragVel += (inst - this.dragVel) * 0.35;
    return 0;
  }
  dragEnd(now: number) {
    this.lastInput = now;
    this.target = clamp(this.target + this.dragVel * SCROLL.momentum, this.min, this.max);
    this.dragVel = 0;
  }
  nudge(units: number, now: number) {
    this.lastInput = now;
    this.target = clamp(this.target + units, this.min, this.max);
  }
  jumpTo(units: number, now: number) {
    this.lastInput = now;
    this.target = clamp(units, this.min, this.max);
  }

  /** advance one frame; `now` in ms */
  update(dt: number, now: number) {
    const outside = this.target < this.min || this.target > this.max;
    if (outside && now - this.lastInput > SCROLL.relaxAfter * 1000) {
      const home = clamp(this.target, this.min, this.max);
      this.target += (home - this.target) * (1 - Math.exp(-dt * 7));
    }
    const s = smoothDamp(this.pos, this.target, this.vel, this.reduced ? SCROLL.smoothTimeReduced : SCROLL.smoothTime, dt);
    this.pos = s.value;
    this.vel = s.vel;
  }
}

/* ------------------------------------------------------------------ *
 * Architecture lines
 * ------------------------------------------------------------------ */

export const RIB_PITCH = 4;
const PAPER: [number, number, number] = [0.96, 0.95, 0.94];

/**
 * Brightness / fade profile of the architecture. Every line is cut into short pieces and each vertex gets its own
 * alpha from smooth 3D value noise sampled at its world position (the shader interpolates along the piece), so
 * brightness pools and thins out across the vault instead of sitting at one flat level:
 *   corner rails   always the boldest elements (floor well above anything else) but they swell and ebb along their length
 *   box-grid lines long zones: crisp stretches, then stretches that all but vanish
 *   bulkhead ribs  each frame, and each side of a frame, has its own profile, so neighbours contrast
 * The distance veil in the line shader still multiplies all of it.
 */
export const VAULT_LINES = {
  /** a corner rail never drops below `min`; it peaks at `max` */
  corner: { min: 0.26, max: 0.62 },
  /** grid lines and ribs: `min` is practically invisible, `max` stays well under the corner floor */
  grid: { min: 0.004, max: 0.24 },
  rib: { min: 0.004, max: 0.24 },
  /** every Nth bulkhead is a "major" frame and carries more weight than the rest */
  majorEvery: 3,
  minorGain: 0.62,
  /** target width / height of one grid cell (world units); the divisions are rounded from it */
  cell: 2.3,
  /** length of one alpha-carrying piece of a line */
  pieceLong: 0.8,
  pieceRib: 0.65,
} as const;

/** Lattice noise in [0,1): integer lattice point + seed -> stable value. */
function lattice(ix: number, iy: number, iz: number, seed: number) {
  const n = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 1274126177)) | 0;
  return hash(n, seed);
}

/** Smooth 3D value noise in [0,1]. */
function noise3(x: number, y: number, z: number, seed: number) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const w = fz * fz * (3 - 2 * fz);
  const l = (a: number, b: number, c: number) => lattice(x0 + a, y0 + b, z0 + c, seed);
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  return mix(
    mix(mix(l(0, 0, 0), l(1, 0, 0), u), mix(l(0, 1, 0), l(1, 1, 0), u), v),
    mix(mix(l(0, 0, 1), l(1, 0, 1), u), mix(l(0, 1, 1), l(1, 1, 1), u), v),
    w
  );
}

/** Two octaves, renormalised so the result still spans most of [0,1]. */
function fbm(x: number, y: number, z: number, seed: number) {
  const n = noise3(x, y, z, seed) * 0.7 + noise3(x * 2.3 + 11.7, y * 2.3 + 3.1, z * 2.3 + 7.9, seed + 101) * 0.3;
  return clamp((n - 0.5) * 1.35 + 0.5, 0, 1);
}

/** Contrast curve: below ~0.25 a stretch all but disappears, above ~0.7 it is fully prominent. */
const shape = (n: number, lo: number, hi: number, gamma: number) => lo + (hi - lo) * Math.pow(smoothstep(0.22, 0.7, n), gamma);

/** Segment pairs: bulkhead ribs, four corner rails and box-grid lines along the walls / floor / ceiling. (The orange aperture at the far end is drawn on its own, see APERTURE.) */
export function buildHallLines(layout: HallLayout) {
  const { halfW: w, halfH: h, zEnd } = layout;
  const zNear = 6;
  const zFar = zEnd - 7;
  const L = VAULT_LINES;
  const pos: number[] = [];
  const col: number[] = [];
  const alp: number[] = [];
  /** one segment with its own alpha at each end (the shader interpolates between them) */
  const seg = (a: number[], b: number[], c: number[], a0: number, a1 = a0) => {
    pos.push(...a, ...b);
    col.push(...c, ...c);
    alp.push(a0, a1);
  };
  /** a line cut into pieces of about `piece` units; `alphaAt` gives the alpha at a world position */
  const line = (a: number[], b: number[], piece: number, c: number[], alphaAt: (x: number, y: number, z: number) => number) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const n = Math.max(1, Math.round(len / piece));
    let p = a;
    let pa = alphaAt(a[0], a[1], a[2]);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      const qa = alphaAt(q[0], q[1], q[2]);
      seg(p, q, c, pa, qa);
      p = q;
      pa = qa;
    }
  };

  // bulkhead ribs: every frame and every side of it gets its own profile; every Nth frame is a heavier "major" one
  let rib = 0;
  // z of the last bulkhead: the rails and grid lines end exactly on it instead of running past it
  let zLast = 0;
  for (let z = 0; z > zFar; z -= RIB_PITCH, rib++) {
    zLast = z;
    const major = rib % L.majorEvery === 0;
    const gain = (major ? 1 : L.minorGain) * (0.7 + 0.5 * hash(rib, 40));
    const corners: number[][] = [[-w, -h, z], [w, -h, z], [w, h, z], [-w, h, z]];
    for (let e = 0; e < 4; e++) {
      const seed = 200 + (rib * 4 + e) * 7;
      const side = 0.55 + 0.9 * hash(rib * 4 + e, 41);
      line(corners[e], corners[(e + 1) % 4], L.pieceRib, PAPER, (x, y, zz) => {
        const n = fbm(x * 0.34 + e * 5.3, y * 0.34 + rib * 1.7, zz * 0.31, seed);
        return clamp(shape(n, L.rib.min, L.rib.max, 1.25) * gain * side, 0, L.rib.max);
      });
    }
  }

  // box-grid: straight lines along the depth axis, evenly spaced between the corner rails on every plane
  const nx = clamp(Math.round((2 * w) / L.cell), 2, 8);
  const ny = clamp(Math.round((2 * h) / L.cell), 2, 6);
  let gi = 0;
  const grid = (a: number[], b: number[]) => {
    const seed = 500 + gi * 13;
    const gain = 0.6 + 0.8 * hash(gi, 42);
    gi++;
    line(a, b, L.pieceLong, PAPER, (x, y, z) => {
      const n = fbm(x * 0.22 + gi * 3.1, y * 0.22 - gi * 1.3, z * 0.14, seed);
      return clamp(shape(n, L.grid.min, L.grid.max, 1.4) * gain, 0, L.grid.max);
    });
  };
  for (const sy of [-1, 1]) for (let k = 1; k < nx; k++) grid([-w + (2 * w * k) / nx, sy * h, zNear], [-w + (2 * w * k) / nx, sy * h, zLast]); // floor, ceiling
  for (const sx of [-1, 1]) for (let k = 1; k < ny; k++) grid([sx * w, -h + (2 * h * k) / ny, zNear], [sx * w, -h + (2 * h * k) / ny, zLast]); // side walls

  // the four corner rails: the boldest lines in the hall, swelling and ebbing along their length
  let ci = 0;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const seed = 900 + ci * 17;
    // the key light sits up and to the right (see the scene's directionalLight), so that rail runs a touch brighter
    const key = 1 + 0.07 * (sx + sy);
    const ph = ci * 4.1;
    line([sx * w, sy * h, zNear], [sx * w, sy * h, zLast], L.pieceLong, PAPER, (x, y, z) => {
      const n = fbm(x * 0.1 + ph, y * 0.1 - ph, z * 0.17, seed);
      return clamp(shape(n, L.corner.min, L.corner.max, 0.9) * key, L.corner.min, L.corner.max);
    });
    ci++;
  }

  return { position: new Float32Array(pos), color: new Float32Array(col), alpha: new Float32Array(alp) };
}

/* ------------------------------------------------------------------ *
 * Walking fade: the architecture only exists while you move
 * ------------------------------------------------------------------ */

/**
 * The scenery lines are drawn only while the lens is "walking" the hall. Stand still and they dissolve almost at
 * once, leaving the bare dark; move again and they resolve back as a single front that sweeps from the lens down
 * the hall. The last bay (everything from the lens's resting place at the far end forward) is exempt: it is
 * always fully drawn, see `lineEndZone`.
 */
export const LINE_LIVE = {
  /**
   * camera speed (units/s) above which a still hall starts walking, and below which a walking one has stopped
   * (hysteresis: no flicker on a slow coast). The scroll is heavily damped, so the hall glides for a second or more
   * after the last input; it counts as stopped once that glide has slowed to a crawl.
   */
  on: 0.5,
  off: 0.3,
  /** every push on the scroll target counts as walking for this long (s), so a slow wheel notch or drag lights the lines before the lens has built up any speed */
  hold: 0.12,
  /** seconds for the lines to resolve fully / to vanish ("near instantly") */
  rise: 0.55,
  fall: 0.14,
  /** softness (units of depth) of the front that sweeps down the hall while the lines resolve */
  band: 9,
  /** the always-lit last bay starts this far in front of the lens's end stop, and the exemption fades out over `endRamp` units behind that */
  endLead: 1.5,
  endRamp: 4,
} as const;

/** Walking / stopped, with hysteresis, and the 0..1 `level` the lines have resolved to (rises slowly, falls fast). */
export class LineLive {
  level = 0;
  walking = false;
  private hold = 0;
  private lastTarget = Number.NaN;

  /** `speed`: camera travel speed (units/s, see HallScroll.vel); `target`: HallScroll.target, so any push counts as walking */
  update(dt: number, speed: number, target: number) {
    if (!Number.isNaN(this.lastTarget) && Math.abs(target - this.lastTarget) > 1e-4) this.hold = LINE_LIVE.hold;
    this.lastTarget = target;
    this.hold = Math.max(0, this.hold - dt);
    this.walking = this.hold > 0 || Math.abs(speed) > (this.walking ? LINE_LIVE.off : LINE_LIVE.on);
    this.level = this.walking ? Math.min(1, this.level + dt / LINE_LIVE.rise) : Math.max(0, this.level - dt / LINE_LIVE.fall);
    return this.level;
  }
}

/**
 * What the line shader gets for a `level`: an overall opacity (gone before the level is) and how far down the hall
 * the resolving front has reached (units ahead of the lens). Reduced motion skips the sweep and just fades.
 */
export function lineLiveLook(level: number, reduced: boolean, reachMax: number) {
  const eased = 1 - (1 - level) ** 3;
  return { opacity: smoothstep(0, 0.3, level), reach: reduced ? 1e4 : eased * (reachMax + LINE_LIVE.band) };
}

/**
 * World z of the always-lit end bay: lines at or beyond it (further down the hall) never fade with the walk, and the
 * exemption ramps out over `ramp` units on the near side. The lens rests at z = -length at the far end, so
 * everything it can see from there lies inside the bay.
 */
export function lineEndZone(layout: HallLayout) {
  return { z: -layout.length + LINE_LIVE.endLead, ramp: LINE_LIVE.endRamp };
}

/* ------------------------------------------------------------------ *
 * The aperture: a door that is not open yet
 * ------------------------------------------------------------------ */

/**
 * The orange aperture at the far end is drawn as three stacked frames so it can react as one object but move as
 * three: the outer frame, the inner frame and a faint "echo" that only exists while the aperture is shaking.
 * Each layer starts its shake a beat after the one before it and swings a different distance, so a poke ripples
 * through them (and the echo trails like an afterimage) instead of the whole thing moving as a rigid sheet.
 * At rest the first two are exactly the original frames (0.85 and 0.25 alpha) and the echo is invisible.
 */
export const APERTURE = {
  color: [1, 0.302, 0] as [number, number, number],
  /** how far in front of the far-end rib stop the frames sit (units behind `zEnd`) */
  zBehind: 5,
  /** the pointer target, a margin around the outer frame */
  pad: 0.3,
  /** it can only be poked while at least this much of it shows through its distance veil: a door you cannot see cannot be knocked on */
  minVisible: 0.3,
  layers: [
    { hw: 1.1, hh: 1.7, alpha: 0.85, peak: 1, hot: 0.85, delay: 0.03, amp: 1 },
    { hw: 1.02, hh: 1.62, alpha: 0.25, peak: 0.8, hot: 0.55, delay: 0.075, amp: 0.78 },
    { hw: 1.17, hh: 1.79, alpha: 0, peak: 0.34, hot: 0.4, delay: 0.12, amp: 1.35 },
  ],
} as const;

/** Locked-door shake: a few hard, fast, decaying swings, a thunk of squash on impact and a flash that cools to orange. */
export const LOCKED = {
  /** seconds one layer shakes for (after its own delay) */
  duration: 0.58,
  /** left-right swings in that time */
  cycles: 4,
  /** first swing, world units (the frame is 2.2 wide) */
  amp: 0.11,
  /** radians of roll per unit of sideways travel */
  roll: 0.32,
  /** the hit knocks the frame down a touch, and squashes it, then both recover */
  hop: 0.04,
  squash: 0.04,
  /** heat (the flash) cooling time constant, s */
  heat: 0.2,
  /** a click this soon after a shake began is the same click (a hover then a click) */
  lockout: 0.2,
  /** a hover only shakes it again after this long, so sweeping the pointer across never chatters */
  hoverCooldown: 1.15,
} as const;

export interface ShakePose {
  x: number;
  y: number;
  roll: number;
  scale: number;
  /** 0 cold .. 1 hot */
  heat: number;
}

const REST: ShakePose = { x: 0, y: 0, roll: 0, scale: 1, heat: 0 };

/** Pose of a layer `tau` seconds after its own start (rest before and after). `amp`: this layer's share of the swing. */
export function lockedShake(tau: number, amp: number, reduced = false): ShakePose {
  if (!(tau > 0) || tau >= LOCKED.duration) return REST;
  const u = tau / LOCKED.duration;
  const heat = Math.exp(-tau / LOCKED.heat) * (1 - u);
  if (reduced) return { x: 0, y: 0, roll: 0, scale: 1, heat }; // no movement: just the flash
  const env = (1 - u) ** 1.7;
  const wave = Math.sin(Math.PI * 2 * LOCKED.cycles * u);
  // squarer than a sine: the swings hit their ends hard and turn round fast
  const swing = Math.sign(wave) * Math.abs(wave) ** 0.7;
  const x = amp * LOCKED.amp * env * swing;
  return {
    x,
    y: -LOCKED.hop * amp * Math.exp(-tau / 0.07),
    roll: -x * LOCKED.roll,
    scale: 1 - LOCKED.squash * Math.exp(-tau / 0.09),
    heat,
  };
}

/** When the aperture last started shaking, and whether a poke (hover or click) may start it again. */
export class LockedShake {
  /** seconds, on the same clock as `now` */
  start = -1e9;

  /** true when this poke began a shake */
  poke(now: number, source: 'hover' | 'click') {
    const since = now - this.start;
    if (since < (source === 'hover' ? LOCKED.hoverCooldown : LOCKED.lockout)) return false;
    this.start = now;
    return true;
  }
}

/** One aperture frame as segment pairs (x,y,z per vertex), centred on the origin of its own group. */
export function apertureRect(hw: number, hh: number) {
  const p = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  const out: number[] = [];
  for (let i = 0; i < 4; i++) out.push(p[i][0], p[i][1], 0, p[(i + 1) % 4][0], p[(i + 1) % 4][1], 0);
  return new Float32Array(out);
}

/** World z of the aperture. */
export const apertureZ = (layout: HallLayout) => layout.zEnd - APERTURE.zBehind;

/** Can the aperture be poked from `depth` units ahead of the lens? Mirrors its distance veil in the shader (see HallLines / HallAperture). */
export const apertureVisible = (layout: HallLayout, depth: number) =>
  1 - smoothstep(layout.fade.from + 1.5, layout.fade.cullFar * 1.9, depth) >= APERTURE.minVisible;

/* ------------------------------------------------------------------ *
 * Float (drift) constants, seeded per card
 * ------------------------------------------------------------------ */

export interface HallDrift {
  /** six channels per card: x,y,z then pitch,yaw,roll */
  accel: Float32Array;
  freq: Float32Array;
  phase: Float32Array;
}

export function planDrift(count: number, linearDamping: number, angularDamping: number): HallDrift {
  const d: HallDrift = {
    accel: new Float32Array(count * 6),
    freq: new Float32Array(count * 6),
    phase: new Float32Array(count * 6),
  };
  for (let i = 0; i < count; i++) {
    const amp = 0.6 + hash(i, 10) * 0.8;
    for (let a = 0; a < 6; a++) {
      const w = 0.35 + hash(i, 11 + a) * 0.5;
      const linear = a < 3;
      const damping = linear ? linearDamping : angularDamping;
      const dist = (linear ? 0.03 : 0.02) * amp;
      d.accel[i * 6 + a] = dist * w * Math.sqrt(w * w + damping * damping);
      d.freq[i * 6 + a] = w;
      d.phase[i * 6 + a] = hash(i, 20 + a) * Math.PI * 2;
    }
  }
  return d;
}
