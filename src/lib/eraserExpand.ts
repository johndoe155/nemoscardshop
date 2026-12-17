import { cubicBezier } from '@/lib/cubicBezier';
import { createNemoWord, unitFromRadius, type NemoWord } from '@/lib/nemoWord';
import { createNemoZoom, type NemoZoom, type NemoZoomHooks } from '@/lib/nemoZoom';
import { WORD_WIDTH_U } from '@/lib/nemoWordLayout';
import { measureHeroGapCenter } from '@/lib/heroGap';
import { createFooterGrid, type FooterGrid } from '@/lib/footerGrid';

/**
 * Footer eraser outro, expansion phase: the badge opens out until it fills the screen.
 * (The DOM side of the outro is lib/eraserOutro.ts, which owns the badge and creates this; the look is
 * components/eraserWipe.css; the input that triggers it is lib/eraserWipe.ts.)
 *
 * What it is
 *   Once the badge has come in from the left edge and come to rest (the outro's `done` step), further scroll input
 *   starts this phase. It is time-driven and automatic: scroll only pulls the trigger, it never scrubs the motion, so a
 *   flick, a notch or a nudge all play the same smooth beat.
 *
 *     fill     the badge's grey disc grows, as a circle, until it covers the whole viewport (to the farthest corner)
 *     rim      its orange outline thins as it grows and is gone (width 0, opacity 0) by the time the fill is half way,
 *              long before the screen is covered
 *     logo     the N grows with it, but only to a clean focal size (LOGO_MAX_SCALE x, capped to the viewport), so the
 *              fill ends up many times larger than the mark it carries
 *
 * State machine (one clock, no queued tweens)
 *
 *     rest --expand()--> expanding --(c = 1)--> expanded
 *       ^                   |  ^                    |
 *       |                collapse()  expand()    collapse()
 *       |                   v  |                    v
 *       +----(c = 0)---- collapsing <----------------+
 *
 *   Everything drawn is a pure function of one clock c in 0..1. expand() runs it towards 1, collapse() towards 0, and
 *   a change of direction simply flips the sign of the step from wherever the clock is. A reversal therefore retraces the
 *   exact path it took, from the current frame, and cannot stack tweens, skip, or leave a half-open state. A reversal
 *   within FLIP_LOCK_MS of the last one is refused, so a jittery trackpad cannot make it shudder. reset() is the
 *   synchronous way out (release, resize away, teardown): it puts every inline style back to the stylesheet.
 *
 * Sharpness
 *   Nothing here is a CSS scale. The fill is an SVG circle whose radius is written every frame, and the N is resized by
 *   changing the badge box itself (--ew-r), so both are re-rasterised as vectors at their true size on every frame
 *   instead of a bitmap being stretched by the compositor. The badge keeps no layer hint while it is at rest (it is
 *   `data-still`), so it is also drawn exactly once the phase is over.
 *
 * NEMO'S
 *   When the clock reaches 1 (`expanded`), the word's own intro takes over (lib/nemoWord.ts: a short beat, then E M O ' S
 *   rise in beside the N like a wave along a cord). It is owned by this state machine: any collapse() retreats it first, and
 *   reset() / destroy() drop it on the spot, so the word is only ever on screen while the canvas is full. The N is also
 *   capped so the whole word fits the viewport (WORD_MAX_VIEWPORT_SHARE).
 *
 * The grid
 *   The paper carries a static grid (lib/footerGrid.ts), clipped to the fill's circle every frame so it is part of the paper from the
 *   first frame of the opening; its cells fill under a pointer or finger. It is owned here: shown with the fill, cleared with it.
 *
 * The zoom
 *   Once the word has landed, further downward travel is the last beat: the camera dives into the N, the letters' black faces
 *   become windows, and the real hero shows through them (lib/nemoZoom.ts, which this state machine owns like it owns the word).
 *   It is one way. From the first frame of the zoom the badge can no longer be collapsed: expand() and collapse() refuse, and
 *   the controller (lib/eraserWipe.ts) swallows upward input. Before that, nothing has changed on the page, and a collapse is
 *   exactly what it always was.
 *
 * Reduced motion: expand() refuses (the outro never plays under reduced motion anyway).
 */

export type ExpandState = 'rest' | 'expanding' | 'expanded' | 'collapsing';

export interface BadgeExpandElements {
  /** The fixed overlay root: receives --ew-ink (the restore cue's colour) and data-expand. */
  root: HTMLElement;
  /** The badge: its box (--ew-r) is what resizes the N, and it carries data-expand. */
  orb: HTMLElement;
  /** Full-viewport SVG, behind the badge in the stack. */
  layer: SVGSVGElement;
  fill: SVGCircleElement;
  rim: SVGCircleElement;
  /** The footer grid's element (components/FooterEraser.tsx). Without it the paper is simply plain. */
  grid?: HTMLElement | null;
  /** The NEMO'S glyph container inside the badge (components/ui/NemoWord.tsx). Without it the N simply stays alone. */
  word?: HTMLElement | null;
  /** The NEMO'S zoom's stage (components/FooterEraser.tsx). Without it (or without the word) the word simply stays on screen. */
  stage?: SVGSVGElement | null;
}

export interface BadgeExpandSpec {
  /** Viewport size, CSS px. */
  w: number;
  h: number;
  /** The badge's resting centre (the exact, pixel-snapped one the outro painted) and radius, CSS px. */
  cx: number;
  cy: number;
  r: number;
}

export interface BadgeExpand {
  readonly state: ExpandState;
  /** Clock 0..1 (0 = the resting badge, 1 = the screen is covered). */
  readonly progress: number;
  /** performance.now() of the last time the badge settled back at rest after a collapse (-Infinity before). */
  readonly restedAt: number;
  /** The zoom has begun: there is no way back from here. */
  readonly zooming: boolean;
  /** Scroll travel (px) for the whole zoom. */
  readonly zoomRange: number;
  /** Feed downward travel (px) to the zoom. False when it cannot run (the word is still landing, say). */
  zoomPush(px: number): boolean;
  /** The hand went back up before the zoom began: forget the travel so far. */
  zoomCancel(): void;
  /** Open the badge. False when it is refused (reduced motion, already opening, reversal lock). */
  expand(spec: BadgeExpandSpec): boolean;
  /** Close it again from wherever it is; onDone runs once it is back at rest. False when refused (a reversal lock). */
  collapse(onDone?: () => void): boolean;
  /** The viewport / resting place changed while the badge is out: redraw at the new size, keeping the state. */
  refit(spec: BadgeExpandSpec): void;
  /** Back to the resting badge on the spot, from any state. */
  reset(): void;
  destroy(): void;
}

/* ------------------------------------------------------------------------------------------------------ tuning */
/** Seconds for the clock to run 0 -> 1 (opening) and 1 -> 0 (closing). Closing is a touch brisker: it is a retreat. */
export const EXPAND_S = 1.4;
export const COLLAPSE_S = 0.95;
/** The fill's curve, on the clock: the site's standard in-out (the same as the wipe's exit and the footer's CSS). */
const FILL_EASE = cubicBezier(0.76, 0, 0.24, 1);
/** The N's curve, on the eased fill: the site's soft out, so it blooms early and has settled before the fill is done. */
const LOGO_EASE = cubicBezier(0.22, 1, 0.36, 1);
/** The N has reached its final size when the fill is this far along (0..1). */
const LOGO_DONE_AT = 0.82;
/** Largest the N grows to, as a multiple of its resting size. */
export const LOGO_MAX_SCALE = 2.6;
/** ... and never wider than this share of the short side of the viewport (keeps a phone's N in proportion). */
const LOGO_MAX_VIEWPORT_SHARE = 0.3;
/** ... and the whole word NEMO'S never wider than this share of the viewport width (it wins on narrow screens). */
export const WORD_MAX_VIEWPORT_SHARE = 0.84;
/** The outline is fully thinned out at this point of the fill (0..1) and fully transparent a little sooner after it starts. */
const RIM_GONE_AT = 0.5;
const RIM_FADE_FROM = 0.28;
const RIM_FADE_TO = 0.5;
/** The fill overshoots the farthest corner by this much (CSS px), so no sub-pixel sliver of the corner can survive. */
const COVER_MARGIN = 2;
/** A reversal inside this window of the previous one is refused (ms). */
export const FLIP_LOCK_MS = 220;
/** The halo (warm bloom behind the badge) is gone by this point of the fill. */
const BLOOM_GONE_AT = 0.3;

/** The ring's inset and width, in badge radii, exactly as the resting badge draws them (orbBadge.css). */
const RIM_INSET = 0.05; // the ring is drawn at 0.95 x the disc radius ...
const RIM_WIDTH_FALLBACK = 0.10526; // ... --orb-badge-rim-width

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const f2 = (v: number) => v.toFixed(2);

export function createBadgeExpand(els: BadgeExpandElements, zoomHooks?: NemoZoomHooks): BadgeExpand {
  const { root, orb, layer, fill, rim, word: wordEl, stage, grid: gridEl } = els;
  const grid: FooterGrid | null = gridEl ? createFooterGrid(root, gridEl) : null;
  const word: NemoWord | null = wordEl ? createNemoWord({ orb, word: wordEl }) : null;
  const zoom: NemoZoom | null =
    wordEl && stage && zoomHooks
      ? createNemoZoom({ root, orb, word: wordEl, stage, settled: () => state === 'expanded' && (word?.progress ?? 0) >= 1 }, zoomHooks)
      : null;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  let state: ExpandState = 'rest';
  let c = 0; // the clock
  let dir: -1 | 0 | 1 = 0;
  let raf = 0;
  let lastT = 0;
  let lastFlip = -Infinity;
  let restedAt = -Infinity;
  let spec: BadgeExpandSpec | null = null;
  let afterCollapse: (() => void) | null = null;
  let visible = false;

  // Derived from the spec (measure()).
  let rCover = 0;
  let logoScale = 1;
  let rimW0 = 0;
  let cueDist = Infinity;

  /** Geometry that depends on the stage; read once per start / refit, never per frame. */
  const measure = (s: BadgeExpandSpec) => {
    spec = s;
    grid?.fit(s.w, s.h);
    // The farthest viewport corner from the badge's centre: a circle this big covers everything.
    rCover = Math.hypot(Math.max(s.cx, s.w - s.cx), Math.max(s.cy, s.h - s.cy)) + COVER_MARGIN;
    const wordFit = word ? (WORD_MAX_VIEWPORT_SHARE * s.w) / (WORD_WIDTH_U * unitFromRadius(s.r)) : Infinity;
    logoScale = clamp(
      Math.min(LOGO_MAX_SCALE, (LOGO_MAX_VIEWPORT_SHARE * Math.min(s.w, s.h)) / s.r, wordFit),
      1,
      LOGO_MAX_SCALE
    );
    const token = parseFloat(getComputedStyle(orb).getPropertyValue('--orb-badge-rim-width'));
    rimW0 = (Number.isFinite(token) && token > 0 ? token : RIM_WIDTH_FALLBACK) * s.r;
    // Where the restore cue sits: the fill passes under it, and its ink flips from cream to black as it does.
    const cue = root.querySelector('.ew-restore');
    if (cue) {
      const b = cue.getBoundingClientRect();
      cueDist = b.width ? Math.hypot(b.left + b.width / 2 - s.cx, b.top + b.height / 2 - s.cy) : Infinity;
    } else cueDist = Infinity;
  };

  /* ---------------------------------------------------------------------------------------------- render */
  const show = (on: boolean) => {
    if (on === visible) return;
    visible = on;
    if (on) {
      layer.setAttribute('data-on', '');
      grid?.setVisible(true);
      orb.dataset.expand = 'on'; // the badge's own disc + ring hand over to the layer, which draws the same ones
    } else {
      layer.removeAttribute('data-on');
      grid?.setVisible(false);
      delete orb.dataset.expand;
    }
  };

  /** Draw the badge for clock value k. A pure function of k and the stage, so it can be called in any order. */
  /** The N's height on screen once fully grown (1 u of the word's layout). */
  const wordUnit = () => (spec ? unitFromRadius(spec.r * logoScale) : 0);
  /**
   * Badge centre -> where the word sits: centred across the screen, and vertically on the dark gap of the hero (between
   * "SLABS." and the CTAs, lib/heroGap.ts), wherever the badge came to rest. Falls back to the screen's middle without a hero,
   * and is kept clear of the top and bottom edges on a short screen.
   */
  const wordOffset = () => {
    if (!spec) return { x: 0, y: 0 };
    const half = 0.6 * wordUnit() + 8;
    const gap = measureHeroGapCenter();
    const y = gap === null ? spec.h / 2 : clamp(gap, Math.min(half, spec.h / 2), Math.max(spec.h - half, spec.h / 2));
    return { x: spec.w / 2 - spec.cx, y: y - spec.cy };
  };

  const apply = (k: number) => {
    if (!spec) return;
    show(k > 0);
    if (k <= 0) return;
    const e = FILL_EASE(k); // how far the fill has come, 0..1
    const rFill = lerp(spec.r, rCover, e);

    // Fill: always a circle, so the rounded geometry survives to the end.
    fill.setAttribute('cx', f2(spec.cx));
    fill.setAttribute('cy', f2(spec.cy));
    fill.setAttribute('r', f2(rFill));
    // The grid shares the disc: clipped to it while it grows, free once it covers the screen.
    grid?.setCircle(spec.cx, spec.cy, e >= 1 ? null : rFill);

    // Rim: thins to nothing and fades out by the half-way point. At e = 0 it is the resting badge's ring, to the pixel
    // (centre 0.95 R, width 0.1053 R, outer edge on the disc); as it thins it stays hugged to the edge of the fill.
    const thin = smoothstep(0, RIM_GONE_AT, e);
    const width = rimW0 * (1 - thin);
    const rimOpacity = 1 - smoothstep(RIM_FADE_FROM, RIM_FADE_TO, e);
    rim.setAttribute('cx', f2(spec.cx));
    rim.setAttribute('cy', f2(spec.cy));
    rim.setAttribute('r', f2(rFill - spec.r * RIM_INSET * (1 - thin)));
    rim.setAttribute('stroke-width', width.toFixed(3));
    rim.style.opacity = rimOpacity.toFixed(3);

    // Logo: the badge box grows, so the N is redrawn as a vector at its true size. Capped, and done before the fill is.
    const grow = LOGO_EASE(clamp(e / LOGO_DONE_AT, 0, 1));
    orb.style.setProperty('--ew-r', `${f2(spec.r * lerp(1, logoScale, grow))}px`);
    // The warm bloom behind the badge has no place on a full screen of paper: it fades while the disc is still small.
    orb.style.setProperty('--ew-bloom', (1 - smoothstep(0, BLOOM_GONE_AT, e)).toFixed(3));
    // The restore cue's ink follows the fill: cream while it is on the dark page, black once the fill has passed under it.
    root.style.setProperty('--ew-ink', smoothstep(cueDist - 36, cueDist + 36, rFill).toFixed(3));
  };

  const setState = (next: ExpandState) => {
    if (next === state) return;
    state = next;
    if (next === 'rest') delete root.dataset.expand;
    else root.dataset.expand = next;
  };

  /** Hand every inline style back to the stylesheet: the badge is exactly the resting one again. */
  const clearStyles = () => {
    show(false);
    fill.removeAttribute('r');
    rim.removeAttribute('r');
    rim.removeAttribute('stroke-width');
    rim.style.removeProperty('opacity');
    if (spec) orb.style.setProperty('--ew-r', `${f2(spec.r)}px`);
    orb.style.removeProperty('--ew-bloom');
    root.style.removeProperty('--ew-ink');
    zoom?.reset();
    word?.reset();
  };

  /* ------------------------------------------------------------------------------------------------- loop */
  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  const loop = (t: number) => {
    raf = 0;
    if (dir === 0) return;
    const dt = clamp((t - lastT) / 1000, 0, 0.05); // a stalled tab must not jump the clock
    lastT = t;
    c = clamp(c + (dir * dt) / (dir > 0 ? EXPAND_S : COLLAPSE_S), 0, 1);

    if (dir > 0 && c >= 1) {
      c = 1;
      dir = 0;
      apply(1);
      setState('expanded');
      word?.play(wordUnit(), wordOffset());
      return;
    }
    if (dir < 0 && c <= 0) {
      c = 0;
      dir = 0;
      clearStyles();
      setState('rest');
      restedAt = performance.now();
      const done = afterCollapse;
      afterCollapse = null;
      done?.();
      return;
    }
    apply(c);
    raf = requestAnimationFrame(loop);
  };

  const run = (next: 1 | -1) => {
    if (dir !== next) {
      dir = next;
      lastFlip = performance.now();
    }
    word?.retreat(); // the word only ever plays while the canvas is full: any run towards open or closed pulls it back first
    setState(next > 0 ? 'expanding' : 'collapsing');
    if (!raf) {
      lastT = performance.now();
      raf = requestAnimationFrame(loop);
    }
  };

  /* ----------------------------------------------------------------------------------------------- control */
  const flipRefused = () => performance.now() - lastFlip < FLIP_LOCK_MS;

  return {
    get state() {
      return state;
    },
    get progress() {
      return c;
    },
    get restedAt() {
      return restedAt;
    },
    get zooming() {
      return !!zoom?.active;
    },
    get zoomRange() {
      return zoom?.range ?? 0;
    },
    zoomPush(px) {
      return !!zoom && zoom.push(px);
    },
    zoomCancel() {
      zoom?.cancel();
    },
    expand(next) {
      if (reduce.matches || zoom?.active) return false;
      if (state === 'expanding' || state === 'expanded') return false;
      if (state === 'collapsing' && flipRefused()) return false; // too soon after the last reversal
      afterCollapse = null; // a later intent overrides a pending "restore after closing"
      zoom?.warm(); // the lettering's artwork is fetched while the badge opens, long before the word has landed
      if (state === 'rest') {
        measure(next);
        apply(0);
      } else {
        spec = next;
      }
      run(1);
      return true;
    },
    collapse(onDone) {
      if (zoom?.active) return false; // one way: the zoom has begun and cannot be undone
      if (state === 'rest') {
        onDone?.();
        return false;
      }
      if (onDone) afterCollapse = onDone;
      if (state === 'collapsing') return true; // already on its way (the callback was updated above)
      if (flipRefused()) {
        // Too soon after opening started: still honour a pending close once the lock has passed, never drop it silently.
        if (onDone) setTimeout(() => state !== 'collapsing' && state !== 'rest' && run(-1), FLIP_LOCK_MS);
        return false;
      }
      run(-1);
      return true;
    },
    refit(next) {
      if (state === 'rest') return;
      measure(next);
      apply(c);
      word?.refit(wordUnit(), wordOffset());
      zoom?.refit(); // after the word has moved: the stage reads its boxes
    },
    reset() {
      stop();
      dir = 0;
      c = 0;
      afterCollapse = null;
      clearStyles();
      setState('rest');
    },
    destroy() {
      grid?.destroy();
      zoom?.destroy();
      word?.destroy();
      stop();
      dir = 0;
      c = 0;
      afterCollapse = null;
      spec = null;
      clearStyles();
      setState('rest');
    },
  };
}
