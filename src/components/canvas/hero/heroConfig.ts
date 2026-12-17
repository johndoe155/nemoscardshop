import { cubicBezier } from '@/lib/cubicBezier';

/**
 * Single source of truth for the hero intro: scroll phases, easing, art direction.
 * Everything else (shader, controller, CSS) reads from here; nothing below is a hidden magic number.
 */

/** The site's page colour (--bg in globals.css). The flat state the intro starts from. */
export const HERO_BASE_HEX = '#080808';

/**
 * The stroke intro, ported from the donor animation (Ridgeline). Times are the donor's own, in seconds, and every
 * mechanic below is the donor's: eight stroke levels drawn onto a 2D canvas that is never cleared (so the picture
 * accumulates), each stroke easing out (quadratic) along its own path; then the finished artwork crossfades in.
 *
 *  Stage 1  rough outline    levels 0-1   long contour lines: the cloud bank's silhouette, skyline, ridges, big masses
 *  Stage 2  detail layering  levels 2-7   finer contours (interior edges), then four passes of colour hatching that
 *                                         follow the image's own contours (stroke angle = perpendicular to the gradient)
 *  Stage 3  crossfade        `reveal`     the full layered image eases in (smoothstep, with a 2px-mip focus pull)
 *                                         while the strokes fade out behind it (donor: opacity 1 - clamp((r - .4) / .6))
 *
 * `t` / `sp` = when a level starts and over how long its strokes are spread (donor LV.t / LV.sp), `w` = stroke width,
 * `a` = alpha. Contour widths are CSS px (resolution independent); hatch size, length and width scale with the art (donor).
 */
export interface StrokeLevel {
  kind: 'contour' | 'hatch';
  stage: 'outline' | 'detail';
  t: number;
  sp: number;
  w: number;
  a: number;
  /** hatch only: cell size (art units) the stroke field is laid out on, and the stroke length (art units) */
  hs?: number;
  len?: number;
}

export const HERO_STROKES = {
  /** Donor REVEAL / REVEAL_D: the strokes run for `at` seconds, then the crossfade takes `over` seconds. */
  reveal: { at: 9.6, over: 2 },
  /**
   * 1 = the donor's real-time pacing (11.6 s start to finish, all of it on the draw clock, see HERO_DRAW). Every stroke
   * time, the crossfade and everything that rides the draw (vignette) scales with this one number.
   */
  timeScale: 1,
  /** Seeds the hatch "hand" (jitter, angle wobble, scatter): the same strokes on every load. */
  seed: 7,
  levels: [
    { kind: 'contour', stage: 'outline', t: 0.3, sp: 2, w: 1.3, a: 0.95 },
    { kind: 'contour', stage: 'outline', t: 1.2, sp: 2.4, w: 1.1, a: 0.9 },
    { kind: 'contour', stage: 'detail', t: 2.4, sp: 2.6, w: 0.9, a: 0.85 },
    { kind: 'contour', stage: 'detail', t: 3.4, sp: 2.6, w: 0.7, a: 0.8 },
    { kind: 'hatch', stage: 'detail', t: 4.4, sp: 2.2, w: 6.5, a: 0.9, hs: 16, len: 36 },
    { kind: 'hatch', stage: 'detail', t: 5.2, sp: 2.4, w: 4, a: 0.92, hs: 9.5, len: 22 },
    { kind: 'hatch', stage: 'detail', t: 6, sp: 2.6, w: 2.8, a: 0.95, hs: 6, len: 15 },
    { kind: 'hatch', stage: 'detail', t: 6.8, sp: 2.8, w: 2, a: 1, hs: 4.2, len: 10 },
  ] as readonly StrokeLevel[],
  /** Contours: chopped into ~`chunk` art-unit strokes, each easing out over len / `speed` + `lead` s; ink = the donor's darkening of the sampled colour; lift = how far that colour is
   * pulled toward the site's cream (#F5F3EF): the donor's lines sit on paper, ours on near-black, so they need the lift to read as line work. */
  contour: { chunk: 40, speed: 220, lead: 0.2, ink: 0.8, lift: 0.42 },
  /**
   * Hatching (donor): each cell gets one stroke, jittered inside it, angled along the contour (perpendicular to the luminance
   * gradient sampled `gradEps` art units either side; `flat` rad where there is no gradient), drawn over `life` s. The
   * levels with a cell size >= `coarseHs` art units take their colour from the coarse sample, the rest from the fine one. Start order sweeps
   * top-left -> bottom-right: key = x * sweep[0] + y * sweep[1] + noise * `scatter`.
   */
  hatch: { life: 0.3, gradEps: 12, gradMin: 10, flat: -0.6, wobble: 0.3, sweep: [0.55, 0.45] as const, scatter: 350, coarseHs: 9 },
  /** Donor sampling resolution, in art units per sample pixel: fine (colour of the fine hatches and the contours), coarse (gradients, big hatches). */
  sample: { fine: 2, coarse: 8 },
  /** The crossfade's focus pull, in mip levels (GL guarantees a LOD bias of at least 2): the donor's blur(6px) -> 0. */
  blurBias: 2,
  /** Seconds (smooth time) over which pointer parallax and idle float fade in once the crossfade has landed: until then the scene holds the pose the strokes were drawn in. */
  parallaxWake: 0.9,
  /**
   * Draw budget (the donor draws every stroke every frame, which is fine on a desktop GPU and not on a phone):
   * at most `frameMs` of canvas work per frame, hatch strokes are re-stroked only once they have grown by `step` of
   * their length, and a stroke that is still undrawn `stale` s after its start is dropped rather than replayed late.
   * Cells are `cell` x larger on coarse-pointer devices.
   */
  budget: { frameMs: { fine: 7, coarse: 4.5 }, step: 0.34, stale: 0.45, cell: { fine: 1, coarse: 1.3 }, maxDpr: 2 },
} as const;

const STROKE_TOTAL = HERO_STROKES.reveal.at + HERO_STROKES.reveal.over; // donor seconds
const STROKE_SHARE = HERO_STROKES.reveal.at / STROKE_TOTAL; //             the share of the draw spent drawing strokes

/** Hero progress at which the draw half is complete (strokes + crossfade). Everything draw-related is expressed against it. */
const DRAW_END = 0.42;

/**
 * Intro phases, as [start, end] of hero progress 0..1.
 *
 * The intro has two halves with two different drivers (lib/heroIntroCore.ts, lib/heroIntro.ts):
 *  - the DRAW half (strokes + reveal, progress 0 .. HERO_DRAW.end) plays on a clock while the page is scroll-locked at the top of the hero;
 *  - the SCRUB half (cloud + mountain, with the disks and the signature riding on them, HERO_DRAW.end .. 1) is driven by SCROLL ONLY: the
 *    hero stays pinned to the viewport while the visitor scrolls through its runway (HERO_PIN), and progress is a pure function of how far
 *    they have scrolled, forwards or backwards. No timer takes part in it.
 *
 * Cloud pull-down and mountain push-up overlap slightly so the hand-off reads as one continuous move
 * rather than stop / start. Still strictly ordered: the push-up never begins before the pull-down has.
 */
export const HERO_PHASES = {
  strokes: [0.0, DRAW_END * STROKE_SHARE], //     1  outline + detail strokes on the 2D canvas (background + cloud only)
  reveal: [DRAW_END * STROKE_SHARE, DRAW_END], // 2  crossfade: the layered scene eases in, the strokes fade out
  cloud: [0.42, 0.74], //                         3  cloud layer pulled down and out
  mountain: [0.68, 1.0], //                       4  mountain pushed up from below, settles exactly at 1
} as const;

/** The site's two house curves (see globals.css), plus a gentler in-out that suits 1:1 scroll scrubbing. */
const SOFT_OUT = cubicBezier(0.22, 1, 0.36, 1);
const SCRUB_IN_OUT = cubicBezier(0.65, 0, 0.35, 1);
/** The donor's crossfade curve: smoothstep. */
const SMOOTHSTEP = (r: number) => r * r * (3 - 2 * r);

export const HERO_EASE = {
  reveal: SMOOTHSTEP,
  cloud: SCRUB_IN_OUT,
  mountain: SOFT_OUT, // fast to respond, long soft settle into place
  vignette: SCRUB_IN_OUT, // gentle in AND out, so the edge darkening eases in rather than popping
} as const;

/**
 * The signature (components/ui/HeroSignature.tsx, lib/heroSignature.ts) is signed in the last stretch of the scrub half, alongside the
 * final two "Trusted by" disks. It runs on its own 0..1 clock, laid out on the asset's authored timeline (seconds, 4.2 s in all):
 * the name is written first, the flourish sweeps back under it as the name finishes, the ink dot lands last. The scroll window the
 * clock is stretched over comes from the disks (lib/heroSignature.ts), so there is nothing to retune here if they move.
 */
const SIGNATURE_TOTAL = 4.2;
export const HERO_SIGNATURE = {
  name: [0, 2.6 / SIGNATURE_TOTAL],
  flourish: [2.4 / SIGNATURE_TOTAL, 3.8 / SIGNATURE_TOTAL],
  dot: [3.9 / SIGNATURE_TOTAL, 1],
  /** Entrance: over `span` of the clock the whole mark rises `lift` CSS px into place, and fades in over the first `fade` of it. */
  entrance: { span: [0, 0.3], lift: 10, fade: 0.06 },
  ease: {
    name: SCRUB_IN_OUT, //     a pen starts and stops softly, and is quickest mid-word
    flourish: SOFT_OUT, //     fast off the last letter, long soft settle (same curve as the mountain's landing)
    dot: SOFT_OUT, //          the ink drop lands and settles
    entrance: SOFT_OUT,
  },
} as const;

/**
 * The DOM vignette rides the crossfade: it eases in with the scene it belongs to and is at full strength exactly when the
 * draw completes. (On the near-black start state it would be invisible anyway, so the strokes never wait for it.)
 */
const VIGNETTE_SPAN = HERO_PHASES.reveal;

/**
 * The intro's draw clock and the scroll lock that goes with it.
 *
 *  - `duration`       ms of the draw half (strokes + crossfade): hero progress 0 .. `end`   (donor: 11.6 s)
 *
 * The page cannot be scrolled while the draw plays (lib/heroScrollLock.ts) and is released the instant it completes, at exactly
 * progress `end`. From there the second half (cloud, mountain, disks, signature) is scrubbed by scroll over the runway below.
 *
 *  - `maxFrameMs`  the clock never advances by more than this per frame, so a hidden tab, a long GC pause or a debugger break
 *                  stops the draw where it is and it resumes from there; a stall can never skip a phase.
 *  - `fastForwardMs`  an explicit "skip ahead" (a CTA that navigates past the hero) plays what is left of the DRAW over this long.
 *  - `handOffQuietMs` the draw's end does not hand the page over while the visitor's wheel / finger / keys are still moving (their
 *                     momentum from the draw would otherwise run straight into the scrub). The page is given back once input has been
 *                     quiet this long, so the scrub only ever starts from a fresh gesture.
 *  - `handOffMaxMs`   ceiling on that wait, so a hand that never stops cannot keep the page locked.
 *  - `holdTimeoutMs`  once the hero is revealed, how long the clock waits for things that must be ready first (the stroke
 *                     canvas, the scene textures) before it starts anyway.
 *  - `lockMaxMs`   hard ceiling, from the moment the hero mounts, on how long scrolling can ever stay locked. Only a bug
 *                  (the reveal never signalled, the ticker died) or a device so slow the capped clock cannot finish the draw
 *                  in time can reach it; it lands the draw on its end pose and releases the page. The second half is never
 *                  finished for anyone: it stays with the scroll.
 */
export const HERO_DRAW = {
  end: DRAW_END, //                                                   hero progress at which the draw half is 100% complete
  duration: Math.round(STROKE_TOTAL * HERO_STROKES.timeScale * 1000), // ms, strokes + crossfade start to finish (donor: 11.6 s)
  maxFrameMs: 100,
  fastForwardMs: 900,
  handOffQuietMs: 250,
  handOffMaxMs: 1500,
  holdTimeoutMs: 4000,
  lockMaxMs: 45000,
} as const;

/**
 * The scroll-driven second half. The hero stage is `position: sticky` inside a wrapper that is taller than it by `runway`
 * (components/heroIntro.css), so the viewport stays framed on the hero while the page scrolls through that extra length; the
 * cloud, mountain, disks and signature are a pure function of how far through the runway the page is (0 at its start, 1 at its end),
 * and the hero then scrolls away like any other section.
 *
 *  - `runway`  scroll distance of the pinned range, in viewport heights (svh: stable while a phone's URL bar moves). The one number
 *              to change if the finale should take more or less scrolling. (The signature's authored timeline is 4.2 s; it is
 *              stretched over the last 36% of the runway, see lib/heroSignature.ts.)
 */
export const HERO_PIN = {
  runway: 2.5,
} as const;

const seg = ([a, b]: readonly [number, number], p: number) => Math.min(1, Math.max(0, (p - a) / (b - a)));

export interface HeroPhaseValues {
  settle: number; //   0..1 over the whole intro: drives the camera "dolly" (the original slab's scroll recede)
  strokes: number; //  0..1 along the stroke stage (linear: the strokes keep the donor's own per-stroke easing)
  fade: number; //     0..1 raw crossfade progress (donor `r`): drives the strokes' fade-out
  reveal: number; //   0..1 eased crossfade (donor `e`): how much of the layered scene is showing
  cloud: number; //    0..1 cloud pull-down
  mountain: number; // 0..1 mountain push-up
  vignette: number; // 0..1 DOM vignette opacity (rides along with the crossfade, see VIGNETTE_SPAN)
}

/** Hero progress (0..1) -> eased value of every phase. Pure; scrubbing backwards just replays it in reverse. */
export function resolveHeroPhases(p: number): HeroPhaseValues {
  const fade = seg(HERO_PHASES.reveal, p);
  return {
    settle: SCRUB_IN_OUT(Math.min(1, Math.max(0, p))),
    strokes: seg(HERO_PHASES.strokes, p),
    fade,
    reveal: HERO_EASE.reveal(fade),
    cloud: HERO_EASE.cloud(seg(HERO_PHASES.cloud, p)),
    mountain: HERO_EASE.mountain(seg(HERO_PHASES.mountain, p)),
    vignette: HERO_EASE.vignette(seg(VIGNETTE_SPAN, p)),
  };
}

/**
 * The hero progress the stroke contours are registered to: the middle of the crossfade, i.e. the pose the layers hold while
 * the strokes and the scene overlap. Parallax is held neutral until the crossfade completes (HeroScene), so this is exact
 * up to the dolly's last half-percent.
 */
export const HERO_STROKE_REF_PROGRESS = DRAW_END * (HERO_STROKES.reveal.at + HERO_STROKES.reveal.over * 0.5) / STROKE_TOTAL;

/** Donor seconds -> total donor seconds of the stroke timeline. */
export const HERO_STROKE_TOTAL = STROKE_TOTAL;

export const HERO_SCENE = {
  /** Distance (world units) from the camera to the scenery plane. The plane is sized from the camera fov so it is always exactly full-bleed. */
  planeDistance: 5,
  /**
   * Depth of each layer relative to that plane, fed to the scene's own <fog> (CanvasRoot). Kept shallow on purpose:
   * the original hero slab sat inside the fog's near distance, so its image was effectively unfogged. This keeps the
   * fog live and depth-ordered without muddying the art.
   */
  layerDepth: { background: 1.0, mountain: 0.4, cloud: 0 },
  /** Cover anchor shared by every layer: centred horizontally, bottom-aligned, so foreground layers stay rooted to the viewport floor. */
  anchor: [0.5, 0.0] as const,
  /** Extra travel (fraction of viewport height) so a moved layer is fully clear of frame, soft alpha edges included. */
  travelMargin: 0.02,
  /**
   * Colour. The original hero showed its image at natural vibrance; the grade only keeps the cream type legible.
   * vibrance boosts muted colours more than saturated ones (so snow and cloud stay clean while rock and grass glow).
   */
  grade: { exposure: 0.85, saturation: 1.1, vibrance: 0.3 },
  /** Soft darkening behind the copy: left-weighted on landscape, centre band on portrait (blended by aspect, never a hard switch). */
  scrim: { horizontal: 0.3, reach: 0.75, vertical: 0.25 },
  /**
   * The hero foil runs at the slab's own strengths (intensity 1.0, scanline 1.0).
   * `floor` is the share of the foil present before the crossfade: 1 = on from the first frame, as it was on the slab;
   * 0 = the foil only arrives with the crossfade.
   */
  foil: { intensity: 1, scanline: 1, floor: 1 },
  /**
   * The swirl was authored in the slab's card UV (2.2 x 3.0 world units, seen from camera z=4 at fov 35).
   * The scene evaluates the very same GLSL in a space with the card's exact proportions and on-screen scale,
   * so the swirl keeps its original shape instead of being stretched across a 16:9 viewport.
   */
  foilSpace: { slabWidth: 2.2, slabHeight: 3.0, slabDistance: 4 },
  /**
   * Parallax, ported from the slab's behaviour (pointer tilt, scroll recede, idle float) to depth-separated layers.
   * Offsets are fractions of the viewport at full pointer deflection; near layers move more than far ones.
   * `zoom` is overscan so shifted layers never expose an edge; every offset below stays inside its margin.
   */
  parallax: {
    zoom: 1.12, //      margin per side = 0.5 - 0.5 / zoom (5.4%): the largest pointer + float offset below must stay under it
    pointer: { background: 0.01, mountain: 0.03, cloud: 0.05 }, // slab: rotY = -0.65 * (p - .5), rotX = 0.4 * (p - .5)
    vertical: 0.5, //   vertical response relative to horizontal (slab: 0.4 vs 0.65, rounded for a flat plane)
    damp: 0.4, //       same smoothing time as the slab's easing.dampE
    float: { speed: 0.5, background: 0.004, mountain: 0.01, cloud: 0.018 }, // slab: y = sin(t * 0.5) * 0.05
    dolly: { background: 0.02, mountain: 0.05, cloud: 0.08 }, // scroll recede: extra zoom at progress 0, settling to 0 at progress 1
    /**
     * Keeps going AFTER the intro is done: as the hero scrolls away (first viewport), layers grow and drift by depth,
     * the slab's recede/tilt carried onto the scene. Drift displaces content downward so it can never expose the floor.
     */
    away: {
      damp: 0.5, // same smoothing as the slab's recede
      zoom: { background: 0.02, mountain: 0.05, cloud: 0.09 },
      drift: { background: 0.008, mountain: 0.02, cloud: 0.034 },
    },
  },
} as const;

/** Largest vertical displacement any layer can have from parallax (pointer + float), used to pad layer travel so nothing peeks in. */
export const HERO_PARALLAX_MAX_Y = Math.max(
  ...(['background', 'mountain', 'cloud'] as const).map(
    (k) => HERO_SCENE.parallax.pointer[k] * HERO_SCENE.parallax.vertical + HERO_SCENE.parallax.float[k]
  )
);

/** Viewport aspect at which we swap asset sets, with a hysteresis band so a resize hovering near square never flip-flops. */
export const HERO_SET_SWITCH = { toMobileBelow: 0.92, toDesktopAbove: 1.08 } as const;
