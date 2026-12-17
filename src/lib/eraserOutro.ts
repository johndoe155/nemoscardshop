import { createOutroSim, type OutroEvent, type OutroFrame, type OutroSim, type OutroSpec } from '@/lib/eraserOutroCore';
import { createBadgeExpand, type BadgeExpand, type BadgeExpandSpec, type ExpandState } from '@/lib/eraserExpand';

/**
 * Footer eraser outro: the DOM side (the physics is lib/eraserOutroCore.ts, the look is components/eraserWipe.css).
 *
 * What it is
 *   The beat that replaces the eraser's standard exit. When the wipe controller (lib/eraserWipe.ts) reports that the
 *   forward wipe has finished, it calls start(): the eraser collapses into a grey disc, drops, bounces, dashes at the
 *   right edge (it hits the wall the first time and goes straight through it the second), comes back in from the left
 *   edge high up the screen, glides to a stop and stays there. It is time-driven (its own rAF loop), never
 *   scroll-driven.
 *
 * State machine
 *
 *     idle --start()--> running --settle--> resting --release()--> idle
 *                          |                                          ^
 *                          +------------ release() ------------------+
 *
 *   `resting` is the end of the sequence: the disc has come to a stop and lingers where it is (the physics is `done`,
 *   the rAF loop has stopped, nothing moves) until the wipe is reversed. `reversed` is the instant a release() happens
 *   (from `running` or `resting`): everything is torn down and the phase is `idle` again before release() returns, so
 *   a second start() is always possible and nothing can double-fire. The controller starts the outro at most once per
 *   completed forward wipe, and a release (any reverse) is what re-arms it. Nothing here ever plays backwards: a reverse
 *   hands the eraser back to the existing reverse wipe.
 *
 * What it owns while it runs (`owns`)
 *   The eraser sprite (it dissolves into the disc) and the orb element. All of it is reset by release() and destroy();
 *   nothing outlives the section.
 *
 * Pose and sharpness
 *   The orb's layer carries the translation only; the rotation and the squash & stretch are applied to the disc's own
 *   SVG (CSS variables read by .ew-orb__body, components/eraserWipe.css). The N and the rim are therefore painted at
 *   their real on-screen size on every frame instead of a bitmap being resampled by the compositor. When the sequence
 *   ends the pose is landed on whole device pixels and the layer hint is dropped, so the resting disc is drawn exactly.
 *
 * Expansion (lib/eraserExpand.ts)
 *   Once the sequence has ended (`ready`), the badge can open out until it fills the screen: expand() / collapse(), both
 *   time-driven, both reversible from any frame. The outro owns it because the badge is the outro's: release(),
 *   refit() and destroy() reset / re-fit it with everything else, so it can never outlive the disc it belongs to. The
 *   controller (lib/eraserWipe.ts) decides when to call them from scroll input; nothing here listens to scroll.
 *
 * Reduced motion: start() refuses, and the controller falls back to the standard exit.
 */

export type OutroPhase = 'idle' | 'running' | 'resting' | 'reversed';

export interface EraserOutroElements {
  /** The eraser sprite: dissolved by the morph, then handed back to the wipe controller on release. */
  sprite: HTMLElement;
  /** The grey disc: a box of 2R x 2R (see --ew-r) holding an SVG, centred on its own origin. */
  orb: HTMLElement;
  /** The disc's path, in orb-radius units. */
  orbPath: SVGPathElement;
  /** The expansion phase's layer (a full-viewport circle behind the badge). Without it the badge simply never expands. */
  expand?: { root: HTMLElement; layer: SVGSVGElement; fill: SVGCircleElement; rim: SVGCircleElement; grid?: HTMLElement | null; word?: HTMLElement | null; stage?: SVGSVGElement | null } | null;
}

export interface EraserOutroHooks {
  /** The disc has come to rest: the page may show its restore cue. */
  onSettled(): void;
  /** The outro was released (reverse, restore, teardown): the controller must redraw the sprite. */
  onRelease(): void;
  /** The NEMO'S zoom has begun (first frame, the overlay still opaque): the page underneath must become the hero. */
  onZoomStart?(): void;
  /** The zoom is complete and the stage is clear: the page is the hero now, tear the overlay down. */
  onZoomDone?(): void;
}

export interface EraserOutro {
  readonly phase: OutroPhase;
  /** True from start() until release(): the sprite and orb belong to the outro. */
  readonly owns: boolean;
  /** The sequence has ended and the badge is at rest where it will stay: the expansion may be triggered. */
  readonly ready: boolean;
  /** The expansion phase's state ('rest' whenever it is not out, or cannot run). */
  readonly expansion: ExpandState;
  /** ms since the badge last settled back at rest after closing (Infinity if it has not). */
  readonly sinceCollapse: number;
  /** The NEMO'S zoom has begun. It only goes forward: nothing may collapse, release or restore until it is done. */
  readonly zooming: boolean;
  /** Scroll travel (px) for the whole zoom. */
  readonly zoomRange: number;
  /** Feed downward travel (px) to the zoom (once the word has landed). False when it is not running yet. */
  zoomPush(px: number): boolean;
  /** Upward travel before the zoom began: forget what was pushed. */
  zoomCancel(): void;
  /** Open the badge to full screen. False when it is not ready, or the request is refused. */
  expand(): boolean;
  /** Close it again from wherever it is; onDone runs once it is back at rest (immediately if it already is). */
  collapse(onDone?: () => void): boolean;
  /** False when the outro cannot run (reduced motion, already running): use the standard exit instead. */
  start(spec: OutroSpec): boolean;
  /** The viewport changed while the disc is resting: put it at its resting place for the new size. No-op otherwise. */
  refit(spec: OutroSpec): void;
  /** Hand control back: cancel, reset the orb, return to idle. Safe to call in any phase. */
  release(): void;
  destroy(): void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const px = (v: number) => v.toFixed(2);

export function createEraserOutro(els: EraserOutroElements, hooks: EraserOutroHooks): EraserOutro {
  const { sprite, orb, orbPath } = els;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const expansion: BadgeExpand | null = els.expand
    ? createBadgeExpand({ orb, ...els.expand }, { onStart: () => hooks.onZoomStart?.(), onDone: () => hooks.onZoomDone?.() })
    : null;

  let phase: OutroPhase = 'idle';
  let sim: OutroSim | null = null;
  let raf = 0;
  let lastT = 0;
  let radius = 0;
  let shapeBuilt = false;
  let lastFill = -1;
  let lastHalo = -1;
  let spriteHidden = false;
  let stageW = 0;
  let stageH = 0;
  let restCx = 0; // where the disc was painted when the sequence ended (the pixel-snapped centre)
  let restCy = 0;
  const events: OutroEvent[] = [];

  /* ---------------------------------------------------------------------------------------------- render */
  /** The disc's own pose: rotation and squash & stretch, as variables for .ew-orb__body to paint at true size. */
  const shapeOrb = (f: OutroFrame) => {
    orb.style.setProperty('--ew-rot', `${f.rot.toFixed(4)}rad`);
    orb.style.setProperty('--ew-sx', f.sx.toFixed(4));
    orb.style.setProperty('--ew-sy', f.sy.toFixed(4));
  };

  const render = () => {
    if (!sim) return;
    const f = sim.frame();

    if (!f.shapeDone) orbPath.setAttribute('d', sim.shapePath(f.shape));
    else if (!shapeBuilt) {
      orbPath.setAttribute('d', sim.shapePath(1));
      shapeBuilt = true;
    }
    if (Math.abs(f.fill - lastFill) > 0.004) {
      lastFill = f.fill;
      orbPath.style.opacity = f.fill.toFixed(3);
    }
    if (Math.abs(f.halo - lastHalo) > 0.004) {
      lastHalo = f.halo;
      orb.style.setProperty('--ew-halo', f.halo.toFixed(3));
    }

    if (f.step === 'done') {
      // The end of the sequence: a round, full-size disc. Land its edge on whole device pixels (the box is centred on its
      // origin by a negative margin of one radius) and let the browser paint it as plain content, not a scaled layer.
      const dpr = window.devicePixelRatio || 1;
      const tx = Math.round((f.cx - radius) * dpr) / dpr + radius;
      const ty = Math.round((f.cy - radius) * dpr) / dpr + radius;
      shapeOrb(f);
      orb.style.transform = `translate(${tx}px, ${ty}px)`;
      orb.dataset.still = '';
      restCx = tx;
      restCy = ty;
    } else {
      shapeOrb(f);
      orb.style.transform = `translate3d(${px(f.cx)}px, ${px(f.cy)}px, 0)`;
    }

    // The eraser's faces dissolve over the grey silhouette, shrinking with it (same pose, same centre).
    if (f.faces > 0.003) {
      sprite.style.transform = `translate3d(${px(f.cx)}px, ${px(f.cy)}px, 0) rotate(${f.rot.toFixed(4)}rad) scale(${f.facesScale.toFixed(4)}) translate(0, ${px(sim.hexDrop)}px)`;
      sprite.style.opacity = f.faces.toFixed(3);
      sprite.style.visibility = 'visible';
    } else if (!spriteHidden) {
      spriteHidden = true;
      sprite.style.opacity = '0';
      sprite.style.visibility = 'hidden';
    }
  };

  const handleEvents = () => {
    if (!sim) return;
    events.length = 0;
    sim.drain(events);
    for (const e of events) {
      if (e.kind === 'settle' && phase === 'running') {
        phase = 'resting';
        orb.dataset.phase = 'resting';
        hooks.onSettled();
      }
    }
  };

  const loop = (t: number) => {
    raf = 0;
    if (!sim) return;
    const dt = clamp((t - lastT) / 1000, 0, 0.05);
    lastT = t;
    sim.advance(dt);
    handleEvents();
    if (!sim) return; // a hook released the outro
    render();
    // The sequence is over: the last frame is drawn, the disc stays exactly where it is, and nothing runs any more.
    if (sim.step === 'done') return;
    raf = requestAnimationFrame(loop);
  };

  /* ----------------------------------------------------------------------------------------------- control */
  const teardown = () => {
    expansion?.reset(); // before the disc goes idle: the badge is the resting one again, so its fade-out is the small disc's
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    sim = null;
    events.length = 0;
    shapeBuilt = false;
    lastFill = -1;
    lastHalo = -1;
    spriteHidden = false;
    orb.style.opacity = ''; // back to the stylesheet: idle fades the disc out, then hides it
    orb.style.removeProperty('--ew-halo');
    orb.style.removeProperty('--ew-rot');
    orb.style.removeProperty('--ew-sx');
    orb.style.removeProperty('--ew-sy');
    orbPath.style.opacity = '';
    delete orb.dataset.still;
    orb.dataset.phase = 'idle';
  };

  const release = () => {
    if (phase === 'idle') return;
    phase = 'reversed';
    teardown();
    phase = 'idle';
    hooks.onRelease();
  };

  const start = (spec: OutroSpec) => {
    if (phase !== 'idle' || reduce.matches) return false;
    sim = createOutroSim(spec);
    radius = sim.radius;
    stageW = spec.w;
    stageH = spec.h;
    shapeBuilt = false;
    spriteHidden = false;
    lastFill = -1;
    lastHalo = -1;
    delete orb.dataset.still;
    orb.style.setProperty('--ew-r', `${radius.toFixed(2)}px`);
    orb.style.opacity = '';
    orbPath.setAttribute('d', sim.shapePath(0));
    orbPath.style.opacity = '0';
    orb.dataset.phase = 'running';
    phase = 'running';
    render(); // first frame is the eraser's own pose, so the hand-off is seamless
    lastT = performance.now();
    raf = requestAnimationFrame(loop);
    return true;
  };

  const refit = (spec: OutroSpec) => {
    if (phase !== 'resting') return;
    // The sequence is a pure function of the stage, so the resting place for a new size is found by playing it through.
    const next = createOutroSim(spec);
    for (let guard = 0; next.step !== 'done' && guard < 400; guard++) next.advance(0.1);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    sim = next;
    radius = next.radius;
    next.drain(events); // the cue was delivered long ago
    events.length = 0;
    shapeBuilt = false;
    stageW = spec.w;
    stageH = spec.h;
    orb.style.setProperty('--ew-r', `${radius.toFixed(2)}px`);
    render();
    if (expansion && expansion.state !== 'rest') expansion.refit(expansionSpec()); // keeps its state, redrawn for the new stage
  };

  const isReady = () => phase === 'resting' && !!sim && sim.step === 'done';
  const expansionSpec = (): BadgeExpandSpec => ({ w: stageW, h: stageH, cx: restCx, cy: restCy, r: radius });

  return {
    get phase() {
      return phase;
    },
    get owns() {
      return phase === 'running' || phase === 'resting';
    },
    get ready() {
      return isReady();
    },
    get expansion() {
      return expansion ? expansion.state : 'rest';
    },
    get sinceCollapse() {
      return expansion ? performance.now() - expansion.restedAt : Infinity;
    },
    get zooming() {
      return !!expansion?.zooming;
    },
    get zoomRange() {
      return expansion?.zoomRange ?? 0;
    },
    zoomPush(px) {
      return !!expansion && isReady() && expansion.zoomPush(px);
    },
    zoomCancel() {
      expansion?.zoomCancel();
    },
    expand() {
      if (!expansion || !isReady()) return false;
      return expansion.expand(expansionSpec());
    },
    collapse(onDone) {
      if (!expansion) {
        onDone?.();
        return false;
      }
      return expansion.collapse(onDone);
    },
    start,
    refit,
    release,
    destroy() {
      // Unmounting: clean up without calling back into a controller that is being destroyed too.
      expansion?.destroy();
      if (phase !== 'idle') {
        phase = 'reversed';
        teardown();
        phase = 'idle';
      }
    },
  };
}
