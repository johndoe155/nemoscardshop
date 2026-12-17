import type { FinishName, SubFinishName } from '@/components/canvas/HoloMaterial';

/**
 * Highlight + foil-flash state for one vault card, with no React and no three.js import
 * (so it can be unit-tested and the Card, the Slab and the shader share one vocabulary).
 *
 * The lifecycle of an interaction, as the Card drives it every frame through stepHighlight():
 *
 *   want = true   the card is under a pointer / finger / in hand. `value` eases 0 -> 1 (the
 *                 "approach": a modest scale-up and the lean straightening toward the lens).
 *   settled       once `value` is past HIGHLIGHT.settle and has stayed there for settleHold
 *                 seconds, the card's own finish flash is armed and plays ONCE for this
 *                 interaction. Nothing flashes during the approach, and skimming across a row
 *                 of cards never flashes any of them: it takes a real dwell.
 *   want = false  `value` eases back to 0, faster than it came, starting the same frame. The
 *                 flash is cancelled on that frame (its light fades out in ~0.1 s) and the
 *                 interaction is re-armed, so a card can never be left mid-flash or half raised.
 *
 * Everything is a function of (state, want, dt), driven from the frame loop. There are no
 * timers, so a quick enter / leave / enter can never leave a stale callback behind.
 */

/** Tuning. `scale` and `lift` stay small on purpose: a gentle step toward the lens, not an inspection zoom. */
export const HIGHLIGHT = {
  /** visual (and collider) scale at full highlight */
  scale: 1.07,
  /** how far the card steps toward the lens (world units): enough to clear its neighbours, no more */
  lift: 0.28,
  /** share of the field's lean (yaw / pitch / roll) removed at full highlight. 1 = dead flat; the
   *  remainder is the "hint of depth": it keeps the card from reading as a sticker */
  straighten: 0.9,
  /** ease rates (1/s) in and out; leaving is quicker than arriving */
  rateIn: 9,
  rateOut: 15,
  /** highlight progress that counts as settled, and how long it must hold there (s) before the flash */
  settle: 0.9,
  settleHold: 0.04,
  /** how fast a flash's light drains when the interaction ends mid-flash (1/s) */
  flashDrain: 45,
} as const;

/* ------------------------------------------------------------------ *
 * Flash kinds: one per finish look, mirrored by foilFlash() in HoloMaterial
 * ------------------------------------------------------------------ */

export const FLASH_KIND = {
  none: 0,
  silver: 1,
  gold: 2,
  holo: 3,
  ice: 4,
  star: 5,
  sparkle: 6,
} as const;
export type FlashKind = (typeof FLASH_KIND)[keyof typeof FLASH_KIND];

export interface FlashSpec {
  kind: FlashKind;
  /** seconds from first light to last */
  duration: number;
  /** peak brightness multiplier handed to the shader */
  strength: number;
}

const NO_FLASH: FlashSpec = { kind: FLASH_KIND.none, duration: 1, strength: 0 };

/**
 * Which flash a finish gets. Plain base is matte with no foil, so there is nothing to flash:
 * it still gets the approach, it just has no sheen to play.
 */
export function flashSpecFor(finish: FinishName, sub: SubFinishName = 'plain'): FlashSpec {
  switch (finish) {
    case 'base':
      if (sub === 'silver') return { kind: FLASH_KIND.silver, duration: 0.8, strength: 1 };
      if (sub === 'gold') return { kind: FLASH_KIND.gold, duration: 0.95, strength: 1 };
      return NO_FLASH;
    case 'holo':
      return { kind: FLASH_KIND.holo, duration: 0.95, strength: 1 };
    case 'cracked-ice':
      return { kind: FLASH_KIND.ice, duration: 0.85, strength: 1 };
    case 'star':
      return { kind: FLASH_KIND.star, duration: 0.9, strength: 1 };
    case 'sparkle':
      return { kind: FLASH_KIND.sparkle, duration: 0.85, strength: 1 };
    default:
      return NO_FLASH;
  }
}

/** What the shader reads each frame. Mutated in place, never React state. */
export interface FoilFlash {
  kind: number;
  /** 0..1 progress of the sweep */
  t: number;
  /** brightness envelope * strength; 0 = off (the shader skips the whole pass) */
  amp: number;
}

export const createFoilFlash = (): FoilFlash => ({ kind: 0, t: 0, amp: 0 });

/** soft attack, long tail: the light swells in, crosses the card, and leaves without a cut */
export function flashEnvelope(t: number) {
  const a = Math.min(1, Math.max(0, t / 0.14));
  const b = Math.min(1, Math.max(0, (t - 0.72) / 0.28));
  return a * a * (3 - 2 * a) * (1 - b * b * (3 - 2 * b));
}

/* ------------------------------------------------------------------ *
 * Per-card highlight
 * ------------------------------------------------------------------ */

export interface Highlight {
  /** the interaction state last applied (edge detection) */
  want: boolean;
  /** raw eased progress, 0..1 */
  value: number;
  /** `value` through smoothstep: what the pose (scale, lift, straightening) is driven by */
  pose: number;
  /** seconds spent settled in this interaction */
  settledFor: number;
  /** this interaction has already started its flash */
  flashed: boolean;
  /** the flash is playing */
  flashing: boolean;
  /** counts interactions; a new one re-arms the flash */
  epoch: number;
  flash: FoilFlash;
}

export function createHighlight(): Highlight {
  return {
    want: false,
    value: 0,
    pose: 0,
    settledFor: 0,
    flashed: false,
    flashing: false,
    epoch: 0,
    flash: createFoilFlash(),
  };
}

/** Same curve as THREE.MathUtils.damp, kept local so this module stays dependency-free. */
const damp = (a: number, b: number, lambda: number, dt: number) => a + (b - a) * (1 - Math.exp(-lambda * dt));

/** Back to rest on the spot (the card was culled, unmounted or lost its pointer for good). */
export function resetHighlight(h: Highlight) {
  h.want = false;
  h.value = 0;
  h.pose = 0;
  h.settledFor = 0;
  h.flashed = false;
  h.flashing = false;
  h.flash.kind = 0;
  h.flash.t = 0;
  h.flash.amp = 0;
}

/**
 * Advance one card by `dt` seconds. `want` is whether the card should be highlighted this frame.
 * Safe to call with any sequence of `want`: enter / leave / enter in consecutive frames, or a
 * flip on every frame, always lands back at rest once `want` stays false.
 */
export function stepHighlight(h: Highlight, want: boolean, dt: number, spec: FlashSpec) {
  const step = Math.min(Math.max(dt, 0), 1 / 20);

  if (want !== h.want) {
    h.want = want;
    h.settledFor = 0;
    if (want) {
      h.epoch++;
    } else {
      // the interaction ended: drop the flash this frame (its light drains below) and re-arm
      h.flashed = false;
      h.flashing = false;
      h.flash.t = 0;
    }
  }

  h.value = damp(h.value, want ? 1 : 0, want ? HIGHLIGHT.rateIn : HIGHLIGHT.rateOut, step);
  if (h.value < 5e-4) h.value = 0;
  else if (h.value > 1 - 5e-4) h.value = 1;
  h.pose = h.value * h.value * (3 - 2 * h.value);

  // gate: the flash only starts once the card has settled into its highlighted pose
  if (want && h.value >= HIGHLIGHT.settle) h.settledFor += step;
  else h.settledFor = 0;
  if (want && !h.flashed && spec.kind !== FLASH_KIND.none && h.settledFor >= HIGHLIGHT.settleHold) {
    h.flashed = true;
    h.flashing = true;
    h.flash.kind = spec.kind;
    h.flash.t = 0;
    h.flash.amp = 0;
  }

  if (h.flashing) {
    h.flash.t = Math.min(1, h.flash.t + step / Math.max(spec.duration, 0.05));
    h.flash.amp = flashEnvelope(h.flash.t) * spec.strength;
    if (h.flash.t >= 1) {
      h.flashing = false;
      h.flash.amp = 0;
    }
  } else if (h.flash.amp > 0) {
    // cancelled (or finished) light drains out fast rather than cutting
    h.flash.amp = damp(h.flash.amp, 0, HIGHLIGHT.flashDrain, step);
    if (h.flash.amp < 4e-3) h.flash.amp = 0;
  }
}

/* ------------------------------------------------------------------ *
 * Hover arbitration across the field
 * ------------------------------------------------------------------ */

/**
 * The vault is a crowd of overlapping slabs and pointer enter / leave events for two of them
 * can arrive in either order (or, behind a stopPropagation, not at all). The arbiter keeps a
 * single owner so that:
 *   - card B claiming the pointer never gets undone by card A's late "leave";
 *   - a card that still believes it is hovered while another card owns the pointer stays down;
 *   - when the owner lets go, a card that is genuinely still under the pointer takes over.
 */
export interface HoverArbiter {
  owner: number;
  claim(id: number): void;
  release(id: number): void;
  allows(id: number): boolean;
}

export function createHoverArbiter(): HoverArbiter {
  const a: HoverArbiter = {
    owner: -1,
    claim: (id) => {
      a.owner = id;
    },
    release: (id) => {
      if (a.owner === id) a.owner = -1;
    },
    allows: (id) => a.owner === -1 || a.owner === id,
  };
  return a;
}
