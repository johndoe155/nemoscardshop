import * as THREE from 'three';

/**
 * Per-card depth effects for the vault, with no React and no post-processing import
 * (so the Card can use it without pulling the focal-blur chunk in).
 *
 *   planCardFx    each card's own constants: where its push starts and ends, how far and how
 *                 hard it is shoved, and its own blur range (some cards stay near-sharp, some go very soft)
 *   pushAt        0..1 progress of the directional push for a card `dz` units ahead of the lens
 *   blurAt        blur radius (px on a 900px-tall frame) for the same
 *   createMaskMaterial  the material of the tiny per-card "blur proxy" (see FocalBlur.tsx)
 *
 * `dz` is camera-space depth: how many world units ahead of the lens the card's mount is.
 */

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Same stable per-index noise as hall.ts: a card keeps its constants when the deck is filtered. */
function hash(i: number, k: number) {
  let h = Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca6b);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return ((h >>> 0) % 100000) / 100000;
}

/* ------------------------------------------------------------------ *
 * Tuning
 * ------------------------------------------------------------------ */

/**
 * Directional push. Perspective makes a card balloon as the lens closes on it, so the push exists to carry
 * it out of the frame before that happens. Once the lens is within a card's own `start` distance the card
 * is displaced outward along its offset from the camera axis (up, down, left, right or diagonal, whichever
 * way it already sits). The displacement is proportional to that offset and sized from the actual frustum
 * at the card's depth (lens fov, stage aspect, distance), so on a narrow phone frame and an ultrawide alike
 * a fully pushed card ends up clear of the frame by `margin`. Scale only swells a few percent on top of it:
 * the translation is the outro.
 *
 * The starts sit under the resting distance of the first card (HALL.entry less its jitter, 3.23) and the
 * last (HALL.standOff, 3.3), so nothing is pushed while the hall is at rest.
 */
export const PUSH = {
  /** distance (units ahead of the lens) at which the push begins, per card */
  start: [2.95, 3.2],
  /** how much closer than `start` the push is complete, per card (kept short: the ramp is the card's growth window) */
  span: [0.7, 1.1],
  /** how far clear of the frame edge a fully pushed card ends up, as a multiple of the exact exit offset, per card */
  margin: [1.1, 1.5],
  /** extra scale at full push, per card (kept subtle) */
  scale: [0.02, 0.05],
  /** half extents of a slab's footprint, with room for its tilt and the scale swell */
  halfW: 0.58,
  halfH: 0.96,
  /** never push further than this multiple of the offset (a card almost on the axis) */
  maxReach: 8,
  /** how fast the displacement chases its target (1/s): a scrub never snaps a card */
  follow: 9,
} as const;

/**
 * Proximity blur. A card starts to soften at its own `onset` distance and reaches its own maximum
 * `max` at `onset - span`. The maxima are spread on a log scale across the whole set, so some
 * cards stay almost imperceptibly soft (a fraction of a pixel) while others go properly out of focus.
 */
export const BLUR = {
  /** distance at which the blur begins, per card (cards resting at either end of the hall, 3.23 or more away, stay sharp) */
  onset: [2.9, 3.2],
  /** how much closer than `onset` the blur peaks, per card */
  span: [0.7, 1.2],
  /** per-card maximum radius, px on a 900px-tall frame: from near-imperceptible to intense */
  maxMin: 0.3,
  maxMax: 12,
} as const;

/** the mask is cleared and decoded against this (the effect's uMaxPx uniform) */
export const MAX_BLUR_PX = BLUR.maxMax;
/** the proxies live only on this layer, so the normal render never draws them */
export const MASK_LAYER = 5;
/** view depth in the mask is stored as depth / MASK_DEPTH (8 bit), so it must cover the draw distance */
export const MASK_DEPTH = 16;

export interface CardFx {
  pushStart: number;
  pushEnd: number;
  pushMargin: number;
  pushScale: number;
  blurOnset: number;
  blurFull: number;
  blurMax: number;
}

/** The golden-ratio sequence is evenly spread for any run of indices, so even a filtered deck of three gets a soft one and a sharp one. */
const PHI = 0.6180339887498949;

export function planCardFx(index: number): CardFx {
  const pushStart = lerp(PUSH.start[0], PUSH.start[1], hash(index, 40));
  const blurOnset = lerp(BLUR.onset[0], BLUR.onset[1], hash(index, 44));
  const u = (0.5 + index * PHI) % 1;
  return {
    pushStart,
    pushEnd: pushStart - lerp(PUSH.span[0], PUSH.span[1], hash(index, 41)),
    pushMargin: lerp(PUSH.margin[0], PUSH.margin[1], hash(index, 42)),
    pushScale: lerp(PUSH.scale[0], PUSH.scale[1], hash(index, 43)),
    blurOnset,
    blurFull: Math.max(0.6, blurOnset - lerp(BLUR.span[0], BLUR.span[1], hash(index, 45))),
    blurMax: BLUR.maxMin * Math.pow(BLUR.maxMax / BLUR.maxMin, Math.pow(u, 0.85)),
  };
}

/**
 * 0 = untouched, 1 = fully pushed. Eases out (most of the shove happens early, while the card is still
 * small) and is reversible: scrolling back un-pushes it exactly.
 */
export function pushAt(dz: number, fx: CardFx) {
  const t = clamp((fx.pushStart - dz) / (fx.pushStart - fx.pushEnd), 0, 1);
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

/**
 * Extra offset, as a multiple of the card's offset from the axis, that carries the card fully out of the
 * frame at depth `dz` (so the displacement is `offset * reach * push`). `tanHalfFov` / `aspect` are the
 * lens's, so the answer follows the stage: a phone in portrait needs a very different shove from a wide
 * desktop. The card leaves along whichever axis it clears first, keeping its direction (diagonals stay
 * diagonal). Cards already outside the frame are left where they are.
 */
export function pushReach(ox: number, oy: number, dz: number, tanHalfFov: number, aspect: number, fx: CardFx) {
  const d = Math.max(dz, 0.25);
  const halfH = tanHalfFov * d;
  const halfW = halfH * aspect;
  const needX = (halfW + PUSH.halfW) / Math.max(Math.abs(ox), 1e-3);
  const needY = (halfH + PUSH.halfH) / Math.max(Math.abs(oy), 1e-3);
  const k = Math.min(needX, needY) * fx.pushMargin;
  return clamp(k, 1, PUSH.maxReach) - 1;
}

/** blur radius for a card `dz` ahead: zero until its onset, then a slow start building to its own max */
export function blurAt(dz: number, fx: CardFx) {
  const t = smoothstep(fx.blurOnset, fx.blurFull, dz);
  return fx.blurMax * t * t;
}

/* ------------------------------------------------------------------ *
 * Blur proxy
 *
 * Each slab carries an invisible silhouette (layer MASK_LAYER) that follows it. FocalBlur renders
 * those silhouettes to a small target, one colour per card: R = that card's blur radius, G = its view
 * depth. The blur effect then reads its radius per pixel, so every card blurs by its own amount.
 * ------------------------------------------------------------------ */

const MASK_VERT = /* glsl */ `
  varying float vDepth;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;
const MASK_FRAG = /* glsl */ `
  uniform float uBlur;
  varying float vDepth;
  void main() {
    gl_FragColor = vec4(uBlur, clamp(vDepth / ${MASK_DEPTH.toFixed(1)}, 0.0, 1.0), 0.0, 1.0);
  }
`;

/** One per card (it carries that card's radius). The program itself is shared by three. */
export function createMaskMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uBlur: { value: 0 } },
    vertexShader: MASK_VERT,
    fragmentShader: MASK_FRAG,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/** radius (px) -> the 8-bit-friendly value the mask stores (sqrt keeps the fine end precise) */
export const encodeBlur = (px: number) => Math.sqrt(clamp(px / MAX_BLUR_PX, 0, 1));
