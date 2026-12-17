import { HERO_DRAW } from '@/components/canvas/hero/heroConfig';

/**
 * Pure state machine behind the hero intro (no DOM, no three.js, no scroll events) so the rules are easy to reason about and test.
 *
 * Hero progress has two halves with two different drivers, joined at HERO_DRAW.end:
 *
 *   0 .. HERO_DRAW.end   the DRAW half   (strokes + crossfade). Plays on ONE clock, HERO_DRAW.duration ms, nothing the visitor does
 *                        moves it (the page is scroll-locked meanwhile, lib/heroScrollLock.ts).
 *   HERO_DRAW.end .. 1   the SCRUB half  (cloud, mountain, disks, signature). Driven ONLY by `setScrub(0..1)`, which the controller feeds
 *                        from the scroll position over the pinned runway. There is no clock behind it: same scroll position, same
 *                        picture, forwards or backwards, at any frame rate.
 *
 *   idle ──start()──▶ running ──(draw clock ends)──▶ scrub ◀──setScrub(<1)──┐
 *     ▲                  │ force(): play the rest of the draw over a short,   └─ setScrub(1) ─▶ done (locked)
 *     └───rewind()───────┴─ fixed time                                       skip(): any state ──▶ done, for good
 *                                                                            skipDraw(): idle ──▶ scrub (the draw is not played)
 *
 * Every consumer still just reads `progress` (and `done`); `draw` / `scrub` are its two halves, 0..1 each.
 *
 * Why this cannot skip or cut a phase:
 *  - the draw clock only moves in `step(dtMs)`, by at most HERO_DRAW.maxFrameMs per call, so a hidden tab or a long stall pauses the
 *    draw and it resumes where it was instead of jumping over whatever should have played in between;
 *  - the scrub half cannot move until the draw is complete (`setScrub` is ignored before that), so the two halves can never overlap;
 *  - `done` means progress is exactly 1, and it is a one-way door like the draw: the moment the scrub reaches its end the hero is LOCKED
 *    there (`locked`). Scrolling back up no longer replays the second half in reverse; `setScrub` is ignored until `rewind()` (the footer
 *    zoom replaying the intro) or `unlock()` (the hero unmounted, so a fresh mount scrubs from wherever the page is).
 */

const DRAW_END = HERO_DRAW.end;
const DRAW_MS = HERO_DRAW.duration;

export type IntroPhase = 'idle' | 'running' | 'scrub' | 'done';

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** The two halves (0..1 each) and the combined progress for a point on the draw clock, in ms. The scrub half is untouched by the clock. */
export function introAt(elapsedMs: number): { draw: number; scrub: number; progress: number } {
  const draw = clamp01(elapsedMs / DRAW_MS);
  return { draw, scrub: 0, progress: DRAW_END * draw };
}

/** Combined progress for a scrub value. Exact at both ends, so `done` is reported at exactly 1 and the hand-off from the draw is exactly DRAW_END. */
export function progressAtScrub(scrub: number): number {
  const s = clamp01(scrub);
  return s <= 0 ? DRAW_END : s >= 1 ? 1 : DRAW_END + (1 - DRAW_END) * s;
}

export class IntroCore {
  progress = 0; //   combined 0..1 (draw half + scrub half), what the scene renders
  draw = 0; //       0..1, strokes + crossfade
  scrub = 0; //      0..1, cloud + mountain + disks + signature
  phase: IntroPhase = 'idle';
  /** ms on the draw clock. Only advances while running, and never by more than HERO_DRAW.maxFrameMs per step. */
  elapsed = 0;
  /** skip() was called: the finished hero for good (no scrubbing), until rewind(). */
  skipped = false;
  /** The scrub reached its end (setScrub(1)): the finished hero is locked in, whatever the scroll does afterwards. Cleared by rewind() / unlock(). */
  private completed = false;
  private forced: { from: number; t: number; dur: number } | null = null;

  /** progress is exactly 1 (the end of the scrub, or skipped). Once reached it stays (see `locked`) until rewind() / unlock(). */
  get done() {
    return this.phase === 'done';
  }
  /** The scrub half finished and is locked in its completed state: scrolling back up cannot reverse it. */
  get locked() {
    return this.completed;
  }
  /** The draw half is complete: the strokes are gone, the page is free, and the scrub half may move. */
  get drawn() {
    return this.phase === 'scrub' || this.phase === 'done';
  }
  get running() {
    return this.phase === 'running';
  }
  get fastForwarding() {
    return this.forced !== null;
  }

  private apply(p: { draw: number; scrub: number; progress: number }) {
    this.draw = p.draw;
    this.scrub = p.scrub;
    this.progress = p.progress;
  }

  /** The draw has just completed (clock, fast-forward, or skipDraw): hand over to the scroll at scrub 0. */
  private enterScrub() {
    this.forced = null;
    this.elapsed = DRAW_MS;
    this.phase = 'scrub';
    this.apply({ draw: 1, scrub: 0, progress: progressAtScrub(0) });
  }

  private finish() {
    this.completed = true;
    this.draw = this.scrub = this.progress = 1;
    this.elapsed = DRAW_MS;
    this.forced = null;
    this.phase = 'done';
  }

  /** Start the clock. Idempotent: a second call never restarts or rewinds a running or finished intro. Returns true if it started now. */
  start(): boolean {
    if (this.phase !== 'idle') return false;
    this.phase = 'running';
    return true;
  }

  /** Jump straight to the finished state, for good (reduced motion, no WebGL, a failure, a deep link). Nothing scrubs afterwards. */
  skip() {
    this.skipped = true;
    this.finish();
  }

  /**
   * The draw half is not played (a page restored part-way through the pinned runway): start in the scrub half, at its beginning, and let
   * the scroll position say where. Does nothing once the intro has started.
   */
  skipDraw() {
    if (this.phase !== 'idle') return;
    this.enterScrub();
  }

  /**
   * The DRAW half is over, whatever the clock did or did not manage to play (the watchdog): land on the pose the clock would have
   * reached at its end and hand the rest to the scroll. Unlike skip(), the intro is still scrubbable: the second half can only be
   * scrolled through, it never finishes by itself. Works from any state; does nothing once the draw is complete.
   */
  finishDraw() {
    if (this.drawn) return;
    this.enterScrub();
  }

  /**
   * Back to the very first state: nothing drawn, clock at zero, not started. Used when the footer's NEMO'S zoom loops back into the
   * hero. The caller starts it again (start()) once the hero is actually on screen.
   */
  rewind() {
    this.phase = 'idle';
    this.skipped = false;
    this.completed = false;
    this.elapsed = 0;
    this.forced = null;
    this.apply({ draw: 0, scrub: 0, progress: 0 });
  }

  /**
   * Release the completion lock without touching the picture (the hero unmounted). A fresh mount then takes the scrub value from the
   * scroll position again: past the runway it lands on the finished hero (and locks at once), inside it the second half scrubs as before.
   * A skip()ped hero stays finished: skip is for good, not a lock.
   */
  unlock() {
    if (!this.skipped) this.completed = false;
  }

  /**
   * Explicit fast-forward (a CTA that navigates past the hero): play what is left of the DRAW, in order, over `durMs` regardless of the
   * clock; the scrub half then belongs to the scroll as always. Starts the intro first if it has not started. Never interrupts a
   * fast-forward that is already running, and does nothing once the draw is complete.
   */
  force(durMs: number = HERO_DRAW.fastForwardMs): boolean {
    if (this.drawn || this.forced) return false;
    const starting = this.phase === 'idle';
    this.phase = 'running';
    this.forced = { from: this.progress, t: 0, dur: Math.max(1, durMs) };
    return starting;
  }

  /** Advance the draw clock by one frame. `dtMs` is the real frame time; it is clamped so a stall can never skip ahead. */
  step(dtMs: number) {
    if (this.phase !== 'running') return;
    const dt = Math.min(Math.max(0, dtMs), HERO_DRAW.maxFrameMs);

    const f = this.forced;
    if (f) {
      f.t += dt;
      const u = clamp01(f.t / f.dur);
      const p = f.from + (DRAW_END - f.from) * easeInOut(u);
      const draw = clamp01(p / DRAW_END);
      this.apply({ draw, scrub: 0, progress: p });
      this.elapsed = draw * DRAW_MS; // keep the clock where the picture is
      if (u >= 1) this.enterScrub();
      return;
    }

    this.elapsed += dt;
    if (this.elapsed >= DRAW_MS) {
      this.enterScrub();
      return;
    }
    this.apply(introAt(this.elapsed));
  }

  /**
   * The scroll position's say in the second half, 0..1 (how far through the pinned runway the page is). Ignored until the draw is
   * complete, after skip(), and once the scrub has reached its end (locked: scrolling back up does not reverse it). Reaching 1 is what
   * locks it. Returns true if anything changed.
   */
  setScrub(v: number): boolean {
    if (!this.drawn || this.skipped || this.completed) return false;
    const scrub = clamp01(Number.isNaN(v) ? 0 : v); // +-Infinity clamp like any other out-of-range value; only NaN has no direction
    // The one-way door: from here the finished hero stays finished. Before the no-change check below, because after unlock() the picture
    // is already the finished one and the lock still has to come back.
    if (scrub >= 1) this.completed = true;
    if (scrub === this.scrub && this.phase === (scrub >= 1 ? 'done' : 'scrub')) return false;
    this.draw = 1;
    this.scrub = scrub;
    this.progress = progressAtScrub(scrub);
    this.phase = scrub >= 1 ? 'done' : 'scrub';
    return true;
  }
}
