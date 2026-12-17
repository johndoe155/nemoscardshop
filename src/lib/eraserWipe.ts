import { getLenis } from '@/lib/smoothScroll';
import { cubicBezier } from '@/lib/cubicBezier';
import { buildEraserPath, makeSample, sampleIndex, type EraserPath, type PathSample } from '@/lib/eraserPath';
import { createEraserOutro, type EraserOutro } from '@/lib/eraserOutro';
import { clampPull, createToolTracker, followProgress, progressFromPull, type WipeTool } from '@/lib/eraserProgress';
import { heroIntro } from '@/lib/heroIntro';

/**
 * Eraser wipe controller (see components/FooterEraser.tsx for the markup, components/eraserWipe.css for the look).
 *
 * What it does
 *   Past the end of the page, scroll input stops moving the page and drives a progress value 0..1 instead. The eraser
 *   rides lib/eraserPath.ts at that progress and leaves the page's dark background behind it. 1 = everything erased.
 *
 * How the erase is drawn
 *   One fixed full-viewport 2D canvas, painted with the page background. Each step of the eraser fills the convex hull
 *   of its footprint at two neighbouring path samples (an exact swept rectangle), so there is no per-frame layout, no
 *   DOM masking and no reading of page content. Going forward only whole groups of steps are committed to the canvas;
 *   the partial group the eraser is in the middle of is a single polygon (the "tail", an SVG overlay) that is replaced
 *   on every frame, so nothing partial is ever left behind. Going backward the canvas is cleared and replayed up to the
 *   new progress (about 250 fills at the largest size, a few ms). Region(p) is therefore an exact, pure function of p:
 *   the same p paints the same pixels whatever route led there, and scrolling back up restores the page exactly.
 *
 * Input -> progress
 *   The trigger range is `range` px of scroll travel past the end of the page. wheel / touch-drag / keys move `pull`
 *   (px, always clamped to 0..range) and progress is exactly pull / range (lib/eraserProgress.ts). The shown progress
 *   `p` follows it with a frame-rate independent ease that has no velocity of its own, never overshoots and lands
 *   exactly on its target, so a trackpad flick keeps the eraser gliding after the fingers stop and 0 / 1 are real
 *   states. Everything drawn (canvas, sprite pose, tool, outro arming) is derived from `p` in the same frame.
 *
 *   The trigger range is virtual on purpose. Giving the document real extra height to scroll through would move
 *   ScrollTrigger.maxScroll(), which FooterWordmark and FooterMascot use as "the end of the page" for their own
 *   scrubs, and the page would slide under the eraser instead of standing still while it is wiped.
 *
 * Tool: eraser forward, paint roller back
 *   While progress is being pushed up the sprite is the eraser; while it is being pulled down (content coming back) it
 *   is the paint roller. The direction comes from the shown position's travel with hysteresis (TOOL_FLIP_PX), so a
 *   wobbling thumb doesn't thrash the icon and a clear reversal flips it within a frame or two. The controller writes
 *   `data-tool` on the sprite; the crossfade is CSS. The outro always belongs to the eraser, and leaving a completed
 *   wipe is by definition a reverse, so it hands over to the roller at once.
 *
 * Momentum-aware summon
 *   A passive scroll listener estimates downward velocity. If the page is heading for the end (Lenis' target is at the
 *   limit, or a short coast would reach it) and the end is close, the eraser is summoned right away, while the page is
 *   still gliding in, so it is already there when the page lands. Slow arrivals summon on the first push at the end.
 *   The page is only locked (Lenis stopped) once it has actually landed, so a glide is never cut short.
 *
 * Reverse, leaving, teardown
 *   While engaged, scrolling up lowers `pull`. Once the shown progress has rewound too (HANDOFF_P) the eraser is
 *   dismissed, Lenis restarts, and that same gesture continues scrolling the page up; until then upward input is
 *   swallowed, so the page never starts moving with part of the wipe still on screen. A "cleared" page can also be
 *   restored with Escape, Home, or the on-screen button.
 *   If anything else moves the page away from the end (a scrollbar drag, a nav jump, find-in-page, a programmatic
 *   scroll) the whole effect is reset on the spot: progress 0, canvas cleared, tool back to the eraser, outro
 *   released, scroll unlocked. Nothing waits for an animation to finish, so no dark patch can outlive the footer.
 *   Every frame is guarded by `alive`, and destroy() cancels the pending one, so a stale frame can never paint.
 *
 * Outro (lib/eraserOutro.ts, physics in lib/eraserOutroCore.ts)
 *   When the forward wipe completes, the eraser's standard exit is replaced by a short time-driven sequence: the
 *   eraser collapses into a grey disc, drops, bounces, dashes at the right edge (a wall the first time, a way through
 *   the second), comes back in from the left edge near the top of the screen and comes to rest there. It is
 *   started once per completed wipe (the `complete` flag below) and is never scrubbed. Any real reverse input
 *   (wheel / touch / key up, Escape, Home, the restore button) releases it: the disc is reset on the spot and the
 *   existing reverse wipe runs exactly as if the outro had never played. The restore cue arrives once the disc has
 *   come to rest, in place of the standard exit's end; the disc stays where it is. If the outro can't run (reduced
 *   motion), the standard exit plays.
 *
 * Expansion (lib/eraserExpand.ts, owned by the outro)
 *   After the disc has come to rest (`outro.ready`), the next push of scroll input opens it to full screen. The input is only
 *   the trigger: it fills an accumulator (EXPAND_*_PX of downward travel), and once that is crossed the badge plays its own
 *   timed, eased beat; scroll never scrubs it. Upward travel (REVERSE_*_PX) closes it again from wherever it is, and the
 *   two can interleave freely because the badge runs on one reversible clock (its own flip lock refuses a jitter). Only once
 *   the badge is back at rest, and COLLAPSE_GRACE_MS has passed, does an upward gesture mean what it always did: release the
 *   outro and rewind the wipe. Escape / Home / the restore button / a fling close an open badge first and then restore.
 *   Anything that moves the page away or resets the effect (hardReset, disengage, a resize) resets the badge on the spot.
 *
 * The loop (lib/nemoZoom.ts, owned by the badge)
 *   When the badge is open and NEMO'S has landed, the same downward travel goes on to drive the last beat: a scrubbed dive into
 *   the N through which the real hero shows, and then the hero is the page. This controller only routes the input and owns the
 *   two hand-overs. `onZoomStart` (the first frame, the overlay still opaque everywhere): the page is taken to the top and the
 *   hero's intro rewound to its first state (heroIntro.rewind: nothing drawn, page scroll-locked). `onZoomDone`: everything of the
 *   footer effect is torn down (hardReset), Lenis restarts, the page behind is live, and the intro replays from the start
 *   (heroIntro.arm), exactly as for a first-time visitor.
 *   One way: once the zoom has begun, upward input, Escape, Home and the restore button do nothing, and the scroll listener does
 *   not read the jump to the top as "something else moved the page". For a moment after the hand-over the tail of a trackpad
 *   gesture is swallowed (the hero is scroll-locked and replaying, so it would do nothing useful, and the footer's own state is still settling).
 *
 * Reduced motion: never engages (the page simply ends, as it always did).
 */

export type WipeState = 'idle' | 'summoned' | 'erasing' | 'outro' | 'cleared';

export interface EraserWipeElements {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  sprite: HTMLElement;
  /** Polite live region, announced when the page is cleared. */
  status?: HTMLElement | null;
  /** The restore button; made inert unless the page is cleared. */
  restore?: HTMLElement | null;
  /** The outro's elements. Without them the standard exit plays. `expand` (optional) enables the full-screen expansion. */
  outro?: {
    orb: HTMLElement;
    orbPath: SVGPathElement;
    expand?: { layer: SVGSVGElement; fill: SVGCircleElement; rim: SVGCircleElement; grid?: HTMLElement | null; word?: HTMLElement | null; stage?: SVGSVGElement | null } | null;
  } | null;
}

export interface EraserWipe {
  /** Rewind to a fully restored page (slow glide). */
  restore(): void;
  destroy(): void;
}

/* ------------------------------------------------------------------------------------------------------ tuning */
const GROUP = 12; // samples per swept hull
const WHEEL_GAIN = 1.15; // pull px per wheel px
const TOUCH_GAIN = 1.7; // pull px per finger px
const FOLLOW_RATE = 9; // 1/s, how fast the shown progress follows pull / range
const FOLLOW_RATE_SLOW = 3.4; // 1/s, keys / restore: a long, smooth glide
const HANDOFF_P = 0.02; // upward input is handed to the page only once the shown progress has rewound this far
const TOOL_FLIP_PX = 10; // px of pull travel against the current direction before the tool icon flips
const SUMMON_S = 0.95; // eraser slides in
const RETREAT_S = 0.6; // eraser slides out (idle dismissal)
const EXIT_S = 0.78; // eraser leaves once everything is erased
const RETURN_S = 0.28; // ... and is back (as the roller) this quickly once the wipe is reversed
const IDLE_MS = 3800; // dismissed if summoned but untouched
const COOLDOWN_MS = 700; // after a dismissal, no re-summon from leftover momentum
const V_SUMMON = 520; // px/s downward: counts as arriving with momentum
const V_ARRIVE = 90; // px/s: any arrival at the very end still summons
const AT_END_PX = 2; // "at the end" tolerance
const MAX_DPR = 2;
const MAX_CANVAS_PX = 5.5e6; // device px; above this the canvas drops below the screen's DPR
const CLEARED_AT = 0.999;
const REVERSE_WHEEL_PX = 6; // while the outro plays, this much upward wheel / finger travel counts as a real reverse
const REVERSE_TOUCH_PX = 10; // (a resting thumb's wobble does not)
const EXPAND_WHEEL_PX = 20; // once the badge is at rest, this much downward wheel travel opens it (one notch is plenty) ...
const EXPAND_TOUCH_PX = 28; // ... finger travel ...
const EXPAND_KEY_PX = 0.5; // ... and any one key press
const WHEEL_TAIL_MS = 160; // after the hand-over, wheel input is swallowed until it has been quiet this long ...
const GATE_MIN_MS = 420; //   ... and at least this long since the hand-over ...
const GATE_MAX_MS = 1700; //  ... but never longer than this
const HANDOVER_COOLDOWN_MS = 1400; // the eraser cannot be summoned again straight after the hand-over
const COLLAPSE_GRACE_MS = 450; // after the badge has closed, upward input is swallowed this long (a flick's tail must not restore the page)

const easeCurve = cubicBezier(0.2, 1.12, 0.3, 1); // soft out with a small overshoot (summon); reversed it eases out
const easeInOut = cubicBezier(0.76, 0, 0.24, 1); // the site's standard in-out (exit)

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const approach = (v: number, target: number, step: number) =>
  v < target ? Math.min(target, v + step) : Math.max(target, v - step);

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function createEraserWipe(els: EraserWipeElements): EraserWipe {
  const { root, canvas, sprite, status, restore: restoreBtn, outro: outroEls } = els;
  const ctx = canvas.getContext('2d');
  const doc = document.documentElement;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (!ctx) return { restore() {}, destroy() {} };

  // The tail: the single partial polygon the eraser is in the middle of (see paint()). An SVG overlay between the
  // canvas and the sprite, created and removed by this controller so the markup stays as it was.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const tailSvg = document.createElementNS(SVG_NS, 'svg');
  tailSvg.setAttribute('class', 'ew-tail');
  tailSvg.setAttribute('aria-hidden', 'true');
  tailSvg.setAttribute('focusable', 'false');
  const tailPoly = document.createElementNS(SVG_NS, 'polygon');
  tailSvg.appendChild(tailPoly);
  canvas.after(tailSvg);
  let tailPts = '';
  const setTail = (pts: string) => {
    if (pts === tailPts) return;
    tailPts = pts;
    if (pts) tailPoly.setAttribute('points', pts);
    else tailPoly.removeAttribute('points');
  };

  /* ---------------------------------------------------------------------------------------------- state */
  let w = 0;
  let h = 0;
  let dpr = 1;
  let path: EraserPath | null = null;
  let range = 1200; // pull px for progress 0 -> 1
  let bg = '#050505'; // read from --ew-bg (eraserWipe.css): the footer's own background

  let engaged = false;
  let pendingStop = false; // engaged but the page is still gliding in; lock when it lands
  let locked = false;
  let stoppedLenis = false;

  let alive = true; // false once destroy() has run: no frame, handler or callback may touch the page again
  let pull = 0; // scroll position inside the trigger range, px, always 0..range
  let p = 0; // shown progress, follows pull / range
  let slow = false;
  const tracker = createToolTracker(TOOL_FLIP_PX);
  let tool: WipeTool = 'eraser';
  let hadProgress = false; // the eraser has actually been pulled (so reaching 0 again means "back out")
  let eT = 0; // summon clock 0..1
  let xT = 0; // exit clock 0..1
  let state: WipeState = 'idle';

  let outro: EraserOutro | null = null;
  let outroDone = false; // the outro has played out: the page may show its restore cue
  let outroBypass = false; // the outro can't run: the standard exit plays
  let reverseAcc = 0; // upward input accumulated while the outro owns the screen
  let expandAcc = 0; // downward input accumulated while the resting badge waits to be opened
  let collapseAcc = 0; // upward input accumulated while the badge is open and waiting to be closed
  let gateOpenAt = 0; // after the hand-over to the hero: wheel input is swallowed until this time, and until its tail is quiet
  let gateEndAt = 0;
  let gateSeenAt = 0;

  let drawnTi = 0;
  let gDone = 0;
  let needsRedraw = true;
  let filledAll = false;

  let raf = 0;
  let lastT = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let cooldownUntil = 0;

  // scroll tracking
  let limit = 0;
  let lastY = window.scrollY;
  let lastTs = performance.now();
  let lastScrollTs = 0;
  let vel = 0;

  // touch tracking
  let touchY = 0;
  let touchVel = 0;
  let touchTs = 0;
  let touching = false;
  let ignoreTouch = false;

  const s0 = makeSample();
  const s1 = makeSample();
  const sEnd = makeSample();
  let exitX = 0.7;
  let exitY = -0.7;

  /* ---------------------------------------------------------------------------------------------- helpers */
  const canEngage = () => !reduce.matches && !!path && w > 0 && h > 0;
  const docHeight = () => doc.scrollHeight;
  /** Cheap pre-check against the cached limit, so ordinary scrolling never reads layout. */
  const nearBottom = () => window.scrollY >= limit - 48;
  const atBottom = () => window.scrollY + window.innerHeight >= docHeight() - AT_END_PX;
  const refreshLimit = () => {
    limit = Math.max(0, docHeight() - window.innerHeight);
  };
  const lenisTarget = (): number | null => {
    const l = getLenis() as unknown as { targetScroll?: number } | null;
    return l && typeof l.targetScroll === 'number' ? l.targetScroll : null;
  };

  /** Hand the finished wipe to the outro. False means it can't run (reduced motion): the standard exit plays. */
  const outroSpec = () => ({ w, h, sprite: path!.sprite, anchorX: sEnd.x, anchorY: sEnd.y, lean: sEnd.lean });
  const startOutro = () => {
    if (!outro || !path) return false;
    return outro.start(outroSpec());
  };

  /**
   * While the outro owns the screen, pulling further no longer moves the wipe (it is already at its end) and a little
   * upward wobble must not cut the sequence short. Returns true when the input should be swallowed.
   *
   *   - The sequence is still playing: downward input is swallowed (the badge has to arrive before it can open).
   *   - The badge is at rest: enough downward travel (`expandAt`) opens it; upward input is a reverse, as before.
   *   - The badge is opening or open: enough upward travel (`reverseAt`) closes it; downward input is swallowed, except
   *     that once the word has landed it drives the zoom (`gain` turns the input's unit into scroll px). Once the zoom
   *     has begun it is the only thing input does, and only downward.
   *   - The badge is closing: downward travel opens it again from where it is; upward input is swallowed.
   *   A deliberate reverse with the badge at rest (enough upward travel, once the close has had its grace) releases the
   *   outro, tears down everything it spawned, and returns false so the same gesture goes on to drive the ordinary reverse wipe.
   */
  const outroGuard = (dy: number, reverseAt: number, expandAt: number, gain = 1) => {
    if (!outro?.owns) {
      reverseAcc = expandAcc = collapseAcc = 0;
      return false;
    }
    if (outro.zooming) {
      // The zoom into the hero has begun and only goes forward: downward travel moves it, anything else is spent on nothing.
      reverseAcc = expandAcc = collapseAcc = 0;
      if (dy > 0) outro.zoomPush(dy * gain);
      return true;
    }
    const ex = outro.expansion;
    if (dy >= 0) {
      reverseAcc = collapseAcc = 0;
      if (dy > 0 && outro.ready && (ex === 'rest' || ex === 'collapsing')) {
        expandAcc += dy;
        if (expandAcc >= expandAt && outro.expand()) expandAcc = 0;
      } else if (dy > 0 && ex === 'expanded') {
        // The badge is open: once NEMO'S has landed, further travel is the zoom (it ignores input until then).
        outro.zoomPush(dy * gain);
      }
      return true;
    }
    expandAcc = 0;
    if (ex !== 'rest') {
      reverseAcc = 0;
      if (ex === 'expanding' || ex === 'expanded') {
        outro.zoomCancel(); // the hand went back up before the zoom began
        collapseAcc -= dy;
        if (collapseAcc >= reverseAt && outro.collapse()) collapseAcc = 0;
      }
      return true; // closing already: swallowed, the page behind stays exactly as it is
    }
    collapseAcc = 0;
    if (outro.sinceCollapse < COLLAPSE_GRACE_MS) return true;
    reverseAcc -= dy;
    if (reverseAcc < reverseAt) return true;
    reverseAcc = 0;
    tracker.force('roller', p * range); // a deliberate reverse out of the finished wipe: the roller from the first frame
    outro.release();
    return false;
  };

  const setState = (next: WipeState) => {
    if (next === state) return;
    const prev = state;
    state = next;
    root.dataset.state = next;
    // The page behind is inert from the moment the outro takes the screen until the wipe is rewound.
    const held = (v: WipeState) => v === 'outro' || v === 'cleared';
    if (held(next) && !held(prev)) document.querySelector('main')?.setAttribute('inert', '');
    else if (!held(next) && held(prev)) document.querySelector('main')?.removeAttribute('inert');
    if (next === 'cleared') {
      if (status) status.textContent = 'Page cleared. Scroll up to restore it.';
    } else if (prev === 'cleared') {
      if (status) status.textContent = '';
    }
    restoreBtn?.toggleAttribute('inert', next !== 'cleared');
  };

  const ensureLoop = () => {
    if (!raf) {
      lastT = performance.now();
      raf = requestAnimationFrame(frame);
    }
  };

  const clearIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = undefined;
  };
  const armIdle = () => {
    clearIdle();
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (engaged && pull <= 0.5 && p < 0.003) disengage();
    }, IDLE_MS);
  };

  /* ------------------------------------------------------------------------------------ lock / engage */
  const lockScroll = () => {
    if (locked) return;
    locked = true;
    pendingStop = false;
    const lenis = getLenis();
    if (lenis) {
      lenis.stop();
      stoppedLenis = true;
    }
    doc.setAttribute('data-ew-lock', '');
    // Carry a little of the arrival momentum into the first bit of erasing.
    if (vel > 0 && performance.now() - lastScrollTs < 150) pull = Math.max(pull, clamp(vel * 0.18, 0, range * 0.1));
  };

  const unlockScroll = () => {
    if (!locked && !stoppedLenis) return;
    locked = false;
    doc.removeAttribute('data-ew-lock');
    if (stoppedLenis) {
      stoppedLenis = false;
      getLenis()?.start();
    }
  };

  const engage = () => {
    if (engaged || !canEngage()) return;
    engaged = true;
    slow = false;
    tracker.reset(); // every engagement starts forward, with the eraser
    applyTool('eraser');
    clearIdle();
    if (atBottom()) lockScroll();
    else pendingStop = true;
    setState('summoned');
    armIdle();
    ensureLoop();
  };

  function disengage() {
    if (!engaged) return;
    engaged = false;
    pendingStop = false;
    hadProgress = false;
    pull = 0;
    clearIdle();
    outro?.release();
    unlockScroll();
    cooldownUntil = performance.now() + COOLDOWN_MS;
    ensureLoop();
  }

  const forceRestore = (glide: boolean) => {
    if (outro?.zooming) return; // one way: the zoom into the hero cannot be taken back
    if (outro && outro.expansion !== 'rest') {
      // The badge is out (or closing): close it first, on its own clock, then rewind. The full-screen fill would hide the
      // reverse wipe, and cutting it away would be a jolt. A later input that re-opens it cancels this.
      outro.collapse(() => {
        if (alive) forceRestore(glide);
      });
      return;
    }
    pull = 0;
    slow = glide;
    if (p > 0.003) tracker.force('roller', p * range); // rewinding is a reverse: the roller takes over at once
    outro?.release();
    ensureLoop();
  };

  /* ------------------------------------------------------------------------------------------- sizing */
  const rebuild = () => {
    const rect = root.getBoundingClientRect();
    const nw = Math.round(rect.width);
    const nh = Math.round(rect.height);
    if (!nw || !nh || (nw === w && nh === h && path)) return;
    const keep = progressFromPull(pull, range); // the position inside the range, as a fraction: survives a resize
    if (outro?.phase === 'running') outro.release(); // its stage was sized for the old viewport; restarts below
    w = nw;
    h = nh;
    dpr = clamp(Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PX / (w * h)), MAX_DPR), 1, MAX_DPR);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    tailSvg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    path = buildEraserPath(w, h);
    range = clamp(path.length / 6, 700, 2400);
    pull = keep * range;
    root.style.setProperty('--ew-s', `${path.sprite.toFixed(1)}px`);
    sampleIndex(path, path.n - 1, sEnd);
    const dx = sEnd.x - w / 2;
    const dy = sEnd.y - h / 2;
    const m = Math.hypot(dx, dy) || 1;
    exitX = dx / m;
    exitY = dy / m;
    if (outro?.phase === 'resting') outro.refit(outroSpec()); // the disc lingers on screen: keep it at home in the new size
    bg = getComputedStyle(root).getPropertyValue('--ew-bg').trim() || '#050505';
    needsRedraw = true;
    refreshLimit();
    if (engaged || p > 0) ensureLoop();
  };

  /* --------------------------------------------------------------------------------------------- erase */
  // Scratch for the hull: 8 corner points (two footprints), then the monotone-chain result.
  const px = new Float64Array(8);
  const py = new Float64Array(8);
  const order = new Int8Array(8);
  const hull = new Int8Array(16);

  const corners = (s: PathSample, o: number) => {
    const L = (path!.footL / 2) * s.press;
    const W = (path!.footW / 2) * s.press;
    const ca = Math.cos(s.ang);
    const sa = Math.sin(s.ang);
    px[o] = s.x + ca * L + -sa * W;
    py[o] = s.y + sa * L + ca * W;
    px[o + 1] = s.x + ca * L - -sa * W;
    py[o + 1] = s.y + sa * L - ca * W;
    px[o + 2] = s.x - ca * L - -sa * W;
    py[o + 2] = s.y - sa * L - ca * W;
    px[o + 3] = s.x - ca * L + -sa * W;
    py[o + 3] = s.y - sa * L + ca * W;
  };

  const cross = (o: number, a: number, b: number) =>
    (px[a] - px[o]) * (py[b] - py[o]) - (py[a] - py[o]) * (px[b] - px[o]);

  /**
   * Build the convex hull of the footprint at fractional sample indices i0 and i1 into `hull` (indices into px / py).
   * Returns its point count, or 0 when the eraser is lifted and nothing touches the page.
   */
  const buildHull = (i0: number, i1: number): number => {
    if (!path) return 0;
    sampleIndex(path, i0, s0);
    sampleIndex(path, i1, s1);
    if (s0.press < 0.01 && s1.press < 0.01) return 0; // lifted: nothing touches the page
    corners(s0, 0);
    corners(s1, 4);
    for (let i = 0; i < 8; i++) order[i] = i;
    // insertion sort by x, then y
    for (let i = 1; i < 8; i++) {
      const v = order[i];
      let j = i - 1;
      while (j >= 0 && (px[order[j]] > px[v] || (px[order[j]] === px[v] && py[order[j]] > py[v]))) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = v;
    }
    let k = 0;
    for (let i = 0; i < 8; i++) {
      while (k >= 2 && cross(hull[k - 2], hull[k - 1], order[i]) <= 0) k--;
      hull[k++] = order[i];
    }
    for (let i = 6, t = k + 1; i >= 0; i--) {
      while (k >= t && cross(hull[k - 2], hull[k - 1], order[i]) <= 0) k--;
      hull[k++] = order[i];
    }
    k--; // last point repeats the first
    return k;
  };

  /** Commit the hull between i0 and i1 to the canvas. Only ever called for whole groups. */
  const fillHull = (i0: number, i1: number) => {
    const k = buildHull(i0, i1);
    if (k < 3) return;
    ctx.beginPath();
    ctx.moveTo(px[hull[0]], py[hull[0]]);
    for (let i = 1; i < k; i++) ctx.lineTo(px[hull[i]], py[hull[i]]);
    ctx.closePath();
    ctx.fill();
  };

  /** The same hull as an SVG points list (empty when lifted): the tail. */
  const tailPoints = (i0: number, i1: number): string => {
    const k = buildHull(i0, i1);
    if (k < 3) return '';
    let out = '';
    for (let i = 0; i < k; i++) out += `${px[hull[i]].toFixed(2)},${py[hull[i]].toFixed(2)} `;
    return out;
  };

  const paint = (prog: number) => {
    if (!path) return;
    const last = path.n - 1;
    const ti = prog * last;
    if (needsRedraw || ti < drawnTi - 1e-6 || (filledAll && prog < 1)) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      gDone = 0;
      drawnTi = 0;
      needsRedraw = false;
      filledAll = false;
    }
    if (prog >= 1) {
      if (!filledAll) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h); // 100% means 100%: no sliver can survive
        filledAll = true;
      }
      drawnTi = last;
      setTail('');
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bg;
    // Whole groups are committed to the canvas and never touched again. The partial group the eraser is inside is the
    // tail: one polygon, rebuilt from scratch every frame, so no earlier partial fill can be left behind.
    const gTarget = Math.floor(ti / GROUP);
    for (let g = gDone; g < gTarget; g++) fillHull(g * GROUP, Math.min((g + 1) * GROUP, last));
    if (gTarget > gDone) gDone = gTarget;
    const base = gTarget * GROUP;
    setTail(ti > base + 1e-6 ? tailPoints(base, ti) : '');
    drawnTi = ti;
  };

  /** Show the tool for the current direction. The sprite carries it as data-tool; the crossfade is CSS. */
  const applyTool = (next: WipeTool) => {
    if (next === tool) return;
    tool = next;
    sprite.dataset.tool = next;
  };

  /**
   * Put everything back to "it never happened", synchronously: progress 0, canvas and tail cleared, outro released,
   * the eraser as the tool, the sprite hidden, the clocks at rest, the scroll unlocked. Used wherever waiting for an
   * animation to wind down could leave part of the effect on screen over a page that has moved on.
   */
  const hardReset = () => {
    pull = 0;
    p = 0;
    slow = false;
    eT = 0;
    xT = 0;
    reverseAcc = expandAcc = collapseAcc = 0;
    outro?.release();
    outroDone = false;
    outroBypass = false;
    tracker.reset();
    applyTool('eraser');
    needsRedraw = true;
    paint(0);
    sprite.style.opacity = '0';
    sprite.style.visibility = 'hidden';
    setState('idle');
    disengage();
    unlockScroll();
  };

  /**
   * The zoom's first frame (the overlay is opaque everywhere, so nothing of this is seen): put the page at the top, instantly, and
   * rewind the hero's intro to its first state. The scroll listener does not take the jump for "something else moved the page"
   * because the zoom is active by now (outro.zooming), and the hero is on screen behind the stage, un-drawn and scroll-locked; the
   * intro replays, as on a fresh load, when the zoom is done (finishLoop calls heroIntro.arm()).
   */
  const enterLoop = () => {
    if (!alive) return;
    const lenis = getLenis();
    if (lenis) lenis.scrollTo(0, { immediate: true, force: true });
    window.scrollTo(0, 0);
    heroIntro.rewind(); // false only when the hero has no intro to replay (no WebGL / reduced motion): it is then simply the finished hero
    lastY = window.scrollY;
    refreshLimit();
    if (status) status.textContent = 'Back at the top of the page.';
  };

  /** The zoom has finished: nothing of the footer effect stays. The hero is the page, Lenis is running, the main content is live. */
  const finishLoop = () => {
    if (!alive) return;
    const now = performance.now();
    gateOpenAt = now + GATE_MIN_MS;
    gateEndAt = now + GATE_MAX_MS;
    gateSeenAt = now;
    hardReset();
    cooldownUntil = now + HANDOVER_COOLDOWN_MS;
    if (status) status.textContent = '';
    refreshLimit();
    // The overlay is gone and the hero is what the visitor sees: the replayed intro starts NOW (not at rewind, which happens behind
    // the overlay and would play out unseen). The page stays locked until it ends. A no-op when there was nothing to rewind.
    // The zoom clears its stage right after this hook returns, so the clock is armed two frames later: the first frame of the
    // draw is then painted with the overlay already gone, and the zoom's last heavy frame cannot eat into it. Not guarded by `alive`:
    // once the hero has been rewound it must always be armed, or it would stay on its first state with the page locked.
    requestAnimationFrame(() => requestAnimationFrame(() => heroIntro.arm()));
  };

  /** After the hand-over, a trackpad's momentum is still arriving: it must not be the hero's first scroll. True = swallowed. */
  const gateWheel = (e: WheelEvent) => {
    const now = performance.now();
    if (now >= gateEndAt) return false;
    if (now >= gateOpenAt && now - gateSeenAt >= WHEEL_TAIL_MS) return false;
    gateSeenAt = now;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };

  /** The page has moved on while a wipe was winding down: its canvas goes now, its sprite may finish leaving. */
  const snapProgress = () => {
    pull = 0;
    p = 0;
    slow = false;
    needsRedraw = true;
    paint(0);
  };

  /* -------------------------------------------------------------------------------------------- render */
  const place = (prog: number, e: number, ex: number) => {
    if (!path) return;
    sampleIndex(path, prog * (path.n - 1), s0);
    const size = path.sprite;
    const ent = 1 - e; // 1 = off below the screen, <0 = the small overshoot
    let x = s0.x - ent * size * 0.22;
    let y = s0.y + ent * (h - s0.y + size * 0.64);
    let rot = s0.lean - ent * 0.32;
    let scale = 1 - 0.08 * clamp(ent, 0, 1);
    if (ex > 0) {
      x += exitX * ex * size * 1.25;
      y += exitY * ex * size * 1.25;
      rot += ex * 0.22;
      scale *= 1 - ex * 0.1;
    }
    const opacity = clamp(e * 5, 0, 1) * (1 - smoothstep(0.55, 1, ex));
    sprite.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) rotate(${rot.toFixed(4)}rad) scale(${scale.toFixed(4)})`;
    sprite.style.opacity = opacity.toFixed(3);
    sprite.style.visibility = opacity > 0.003 ? 'visible' : 'hidden';
  };

  function frame(t: number) {
    raf = 0;
    if (!alive) return; // destroyed while this frame was pending: never paint on a torn-down controller
    const dt = clamp((t - lastT) / 1000, 0.001, 0.05);
    lastT = t;

    // The page has landed: take over the scroll.
    if (engaged && pendingStop) {
      if (atBottom()) lockScroll();
      else if (t - lastScrollTs > 600) disengage(); // the glide fizzled out short of the end
    }

    // Progress: a pure function of the scroll position inside the range (pull / range, clamped to 0..1), followed
    // by the shown value with an ease that has no velocity, never overshoots and lands exactly on its target.
    pull = clampPull(pull, range);
    const target = progressFromPull(pull, range);
    p = followProgress(p, target, dt, slow ? FOLLOW_RATE_SLOW : FOLLOW_RATE);
    if (target >= 1 && p > 0.9975) p = 1;
    p = clamp(p, 0, 1);
    if (slow && p <= 0.002 && pull === 0) slow = false;

    // The forward wipe has finished: fully pulled, and the follower has landed. One step back un-completes it.
    const complete = engaged && target >= 1 && p >= CLEARED_AT;
    if (outro) {
      if (complete) {
        // Fires once per completed wipe: `outroDone` and the outro's own phase keep it from firing twice.
        if (!outroBypass && !outroDone && outro.phase === 'idle' && !startOutro()) outroBypass = true;
      } else {
        // Reversed (or not there yet): make sure nothing of the outro is left, and re-arm it for the next completion.
        // Leaving a completed wipe is a reverse by definition, so the roller takes over before the next paint.
        if (outro.owns) tracker.force('roller', p * range);
        outro.release();
        outroDone = false;
        outroBypass = false;
      }
    }

    // Summon / exit clocks. With the outro, the standard exit is replaced: the eraser has already gone by the time
    // the outro reports it has settled, so that is when the exit clock is completed (see onSettled).
    eT = approach(eT, engaged ? 1 : 0, dt / (engaged ? SUMMON_S : RETREAT_S));
    const wantExit = p >= CLEARED_AT && (!outro || outroBypass || outroDone || !complete);
    xT = approach(xT, wantExit ? 1 : 0, dt / (wantExit ? EXIT_S : RETURN_S));
    const e = easeCurve(eT);
    const ex = easeInOut(xT);

    // Tool: the eraser while erasing, the paint roller while restoring. The outro is the eraser's.
    const heading = tracker.update(p * range);
    applyTool(outro?.owns ? 'eraser' : heading);

    paint(p);
    if (!outro?.owns) place(p, e, ex); // while the outro runs, the sprite is its to dissolve

    // Pulled, then scrolled all the way back: hand the page back. Never pulled: dismiss after a quiet moment.
    if (p > 0.01) hadProgress = true;
    if (engaged && !pendingStop && pull <= 0 && p < 0.003) {
      if (hadProgress) {
        hadProgress = false;
        disengage();
      } else if (eT >= 1 && !idleTimer) armIdle();
    }

    let next: WipeState = 'idle';
    if (engaged || eT > 0) next = 'summoned';
    if (p > 0.002) next = 'erasing';
    if (outro?.owns) next = 'outro';
    if (p >= CLEARED_AT && xT >= 0.92) next = 'cleared';
    setState(next);

    const settled =
      p === target &&
      eT === (engaged ? 1 : 0) &&
      xT === (wantExit ? 1 : 0) &&
      !(engaged && pendingStop);
    if (!settled || (engaged && pendingStop)) {
      ensureLoop();
    } else if (!engaged && eT === 0 && p === 0) {
      // fully dismissed: nothing left on screen
      sprite.style.visibility = 'hidden';
    }
  }

  /* ---------------------------------------------------------------------------------------------- input */
  const onActivity = (glide = false) => {
    slow = glide;
    if (p < 0.003 && pull <= 0.5) armIdle();
    else clearIdle();
  };

  const onWheel = (e: WheelEvent) => {
    if (!alive) return;
    if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1;
    const dy = e.deltaY * unit;
    if (!dy) return;
    if (gateWheel(e)) return;

    if (!engaged) {
      if (dy > 0 && performance.now() >= cooldownUntil && canEngage() && nearBottom() && atBottom()) {
        engage();
      } else return;
    }

    if (pendingStop) {
      // Still gliding in: Lenis owns the scroll. Heading back up cancels the summon.
      if (dy < 0) disengage();
      return;
    }

    if (outroGuard(dy, REVERSE_WHEEL_PX, EXPAND_WHEEL_PX, WHEEL_GAIN)) {
      e.preventDefault();
      return;
    }
    if (dy < 0 && pull <= 0.001) {
      // Back at the start: hand the gesture to the page so scrolling up is seamless, but only once the shown wipe has
      // rewound too. Until then the input is swallowed, so the page never moves with part of the wipe still on it.
      if (p > HANDOFF_P) {
        e.preventDefault();
        ensureLoop();
        return;
      }
      disengage();
      return;
    }
    e.preventDefault();
    pull = clampPull(pull + dy * WHEEL_GAIN, range);
    onActivity();
    ensureLoop();
  };

  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) return;
    const target = e.target as Element | null;
    // Leave drags that own their touch (the draggable footer letters) alone.
    ignoreTouch = !!target && getComputedStyle(target).touchAction === 'none';
    touching = true;
    touchY = e.touches[0].clientY;
    touchVel = 0;
    touchTs = performance.now();
  };

  const onTouchMove = (e: TouchEvent) => {
    if (!alive) return;
    if (!touching || ignoreTouch || e.touches.length !== 1) return;
    const y = e.touches[0].clientY;
    const dy = touchY - y; // finger up = scroll down
    const now = performance.now();
    touchVel = lerp(touchVel, (dy / Math.max(1, now - touchTs)) * 1000, 0.4);
    touchTs = now;
    touchY = y;
    if (!dy) return;

    if (!engaged) {
      if (dy > 0 && now >= cooldownUntil && canEngage() && nearBottom() && atBottom()) engage();
      else return;
    }
    if (pendingStop) {
      if (dy < 0) disengage();
      return;
    }
    if (outroGuard(dy, REVERSE_TOUCH_PX, EXPAND_TOUCH_PX, TOUCH_GAIN)) {
      if (e.cancelable) e.preventDefault();
      return;
    }
    if (dy < 0 && pull <= 0.001) {
      if (p > HANDOFF_P) {
        if (e.cancelable) e.preventDefault();
        ensureLoop();
        return;
      }
      disengage();
      return;
    }
    if (e.cancelable) e.preventDefault();
    pull = clampPull(pull + dy * TOUCH_GAIN, range);
    onActivity();
    ensureLoop();
  };

  const onTouchEnd = () => {
    if (!alive || !touching) return;
    touching = false;
    if (ignoreTouch || !engaged || pendingStop) return;
    // The outro owns the screen: its guard already handled every move of this gesture. A fling must not also drag the wipe's
    // progress back (that would release the outro, and an open badge with it, behind the guard's back).
    if (outro?.owns) return;
    // Fling: the finger left with speed, so the eraser keeps going a little.
    if (Math.abs(touchVel) > 350 && performance.now() - touchTs < 90) {
      pull = clampPull(pull + touchVel * TOUCH_GAIN * 0.2, range);
      ensureLoop();
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (!alive) return;
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const k = e.key;
    const down = k === 'ArrowDown' || k === 'PageDown' || k === 'End' || (k === ' ' && !e.shiftKey);
    const up = k === 'ArrowUp' || k === 'PageUp' || k === 'Home' || (k === ' ' && e.shiftKey);
    if (k === ' ' && t && t.closest('button, a, [role="button"]')) return; // let focused controls activate

    if (!engaged) {
      if (down && performance.now() >= cooldownUntil && canEngage() && nearBottom() && atBottom()) {
        engage();
      } else return;
    }
    if (pendingStop) return;

    if (k === 'Escape') {
      e.preventDefault();
      forceRestore(true);
      return;
    }
    if (!down && !up) return;
    // A key press is a step of the range, as for the wipe itself: the zoom's own range is what that step is a share of.
    const step = k === 'ArrowDown' || k === 'ArrowUp' ? 0.07 : k === 'End' || k === 'Home' ? 1 : 0.25;
    if (outroGuard(up ? -1 : 1, 0.5, EXPAND_KEY_PX, (outro?.zoomRange || 0) * step)) {
      e.preventDefault();
      return;
    }
    if (up && pull <= 0.001) {
      if (p > HANDOFF_P) {
        e.preventDefault();
        ensureLoop();
        return;
      }
      disengage();
      return;
    }
    e.preventDefault();
    if (k === 'Home') forceRestore(true);
    else {
      pull = clampPull(pull + (down ? 1 : -1) * step * range, range);
      onActivity(true);
    }
    ensureLoop();
  };

  const onScroll = () => {
    if (!alive) return;
    const now = performance.now();
    const y = window.scrollY;
    const dtS = Math.max(0.004, (now - lastTs) / 1000);
    vel = vel * 0.55 + ((y - lastY) / dtS) * 0.45;
    lastY = y;
    lastTs = now;
    lastScrollTs = now;
    const dist = limit - y;

    if (outro?.zooming) return; // the zoom took the page to the top on purpose: that is not something else moving it
    if (engaged) {
      if (pendingStop) {
        if (dist <= AT_END_PX) lockScroll();
        else if (vel < -60) disengage(); // turned around on the way in
      } else if (dist > 32) {
        // Something else moved the page (a scrollbar drag, a nav jump, find-in-page, a programmatic scroll): whatever
        // had been wiped is undone on the spot, not eased away over a page that has already moved on.
        if (pull > 0.5 || p > 0.003 || outro?.owns) hardReset();
        else disengage();
      }
      return;
    }
    // Not engaged, but a wipe may still be rewinding (the gesture was just handed to the page): its canvas must not
    // ride along with the page that is now scrolling away.
    if (p > 0 && dist > 32) snapProgress();
    if (now < cooldownUntil || !canEngage() || dist < -4) return;

    const approachPx = clamp(window.innerHeight * 0.6, 260, 560);
    const projected = lenisTarget() ?? y + vel * 0.28; // where this glide is heading
    const heading = projected >= limit - AT_END_PX;
    if (dist <= approachPx && vel > V_SUMMON && heading) engage();
    else if (dist <= AT_END_PX && vel > V_ARRIVE) engage();
  };

  const onVisibility = () => {
    if (document.hidden) lastTs = performance.now();
  };
  const onReduceChange = () => {
    if (reduce.matches && (engaged || p > 0)) hardReset();
  };

  /* ----------------------------------------------------------------------------------------------- wire */
  const ro = new ResizeObserver(rebuild);
  ro.observe(root);
  const bodyRo = new ResizeObserver(refreshLimit);
  bodyRo.observe(document.body);
  window.addEventListener('resize', refreshLimit, { passive: true });
  window.addEventListener('load', refreshLimit);
  window.addEventListener('scroll', onScroll, { passive: true });
  // Capture phase: runs before Lenis' own handlers, so a gesture that hands control back reaches a running Lenis.
  window.addEventListener('wheel', onWheel, { passive: false, capture: true });
  window.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
  window.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  window.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
  window.addEventListener('touchcancel', onTouchEnd, { passive: true, capture: true });
  window.addEventListener('keydown', onKey, { capture: true });
  document.addEventListener('visibilitychange', onVisibility);
  reduce.addEventListener('change', onReduceChange);

  if (outroEls) {
    outro = createEraserOutro(
      { sprite, orb: outroEls.orb, orbPath: outroEls.orbPath, expand: outroEls.expand ? { root, ...outroEls.expand } : null },
      {
        // The disc has come to rest: the eraser is long gone, so complete the exit clock and let the page show its cue.
        onSettled: () => {
          if (!alive) return;
          outroDone = true;
          xT = 1;
          ensureLoop();
        },
        // Released by a reverse / restore / resize: the controller redraws the sprite and carries on.
        onRelease: () => {
          if (!alive) return;
          reverseAcc = 0;
          ensureLoop();
        },
        // The zoom into the hero: its first frame, and its end (see enterLoop / finishLoop).
        onZoomStart: enterLoop,
        onZoomDone: finishLoop,
      }
    );
  }

  root.dataset.state = 'idle';
  sprite.dataset.tool = 'eraser';
  restoreBtn?.setAttribute('inert', '');
  rebuild();
  refreshLimit();

  return {
    restore() {
      if (!engaged && p === 0) return;
      if (outro?.zooming) return;
      forceRestore(true);
    },
    destroy() {
      alive = false; // any frame, event or outro callback that still arrives is a no-op
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      clearIdle();
      ro.disconnect();
      bodyRo.disconnect();
      window.removeEventListener('resize', refreshLimit);
      window.removeEventListener('load', refreshLimit);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('touchstart', onTouchStart, { capture: true });
      window.removeEventListener('touchmove', onTouchMove, { capture: true });
      window.removeEventListener('touchend', onTouchEnd, { capture: true });
      window.removeEventListener('touchcancel', onTouchEnd, { capture: true });
      window.removeEventListener('keydown', onKey, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
      reduce.removeEventListener('change', onReduceChange);
      outro?.destroy();
      outro = null;
      unlockScroll();
      document.querySelector('main')?.removeAttribute('inert');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      tailSvg.remove();
      root.dataset.state = 'idle';
      sprite.dataset.tool = 'eraser';
    },
  };
}
