/**
 * Footer eraser wipe: the pure maths behind progress and the tool icon. No DOM, no clock, no module state, so every
 * function here is a deterministic function of its arguments (lib/eraserWipe.ts wires it to the page, and
 * scripts/eraser/verify_progress.mjs exercises it).
 *
 * Progress
 *   The wipe's trigger range is a run of scroll travel past the end of the page: `pull` px, 0 .. `range`. Progress is
 *   that position and nothing else, `pull / range` clamped to [0, 1]. The value drawn on screen follows it with a
 *   frame-rate independent exponential ease that carries no velocity, never overshoots, and lands exactly on its
 *   target (so 0 and 1 are real states, not "close enough").
 *
 * Tool
 *   The wipe shows an eraser while progress is being pushed up (erasing) and a paint roller while it is being pulled
 *   back down (restoring). Which one is a function of the shown position's recent travel, with hysteresis: travel
 *   against the current direction flips it only once it exceeds a threshold, so a wobbling thumb or a trackpad's
 *   tail doesn't make the icon thrash, while a clear reversal flips it at once.
 */

export type WipeTool = 'eraser' | 'roller';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Progress from a scroll position inside the trigger range. Non-finite input or a degenerate range reads as 0. */
export function progressFromPull(pull: number, range: number): number {
  if (!Number.isFinite(pull) || !Number.isFinite(range) || range <= 0) return 0;
  return clamp(pull / range, 0, 1);
}

/** Keep a scroll position inside the trigger range, whatever was fed in. */
export function clampPull(pull: number, range: number): number {
  if (!Number.isFinite(pull) || !Number.isFinite(range) || range <= 0) return 0;
  return clamp(pull, 0, range);
}

/** Below this distance (progress units, about half a pixel of travel) the follower lands exactly on its target. */
export const FOLLOW_SNAP = 0.0004;

/**
 * One step of the follower: `rate` is 1/s, `dt` is seconds. Frame-rate independent (two half steps equal one whole
 * step) and monotone: it moves toward `target`, never past it, and snaps onto it inside FOLLOW_SNAP.
 */
export function followProgress(current: number, target: number, dt: number, rate: number): number {
  const d = target - current;
  if (Math.abs(d) < FOLLOW_SNAP) return target;
  if (!(dt > 0) || !(rate > 0)) return current;
  return current + d * (1 - Math.exp(-rate * dt));
}

export interface ToolTracker {
  /** The tool for the current direction. */
  readonly tool: WipeTool;
  /** Feed the shown position (any consistent unit, px of pull here). Returns the tool. */
  update(pos: number): WipeTool;
  /** Take a direction as given (a reverse the caller knows about), re-anchored at `pos`. */
  force(tool: WipeTool, pos: number): void;
  /** Back to the eraser with nothing remembered: the next update() re-anchors. */
  reset(): void;
}

/**
 * Direction with hysteresis. `extreme` is the furthest position reached in the current direction; the direction
 * flips only when the position has come back from it by `threshold` or more, and the new direction then starts from
 * where the flip happened. Equal positions change nothing.
 */
export function createToolTracker(threshold: number): ToolTracker {
  let tool: WipeTool = 'eraser';
  let extreme = 0;
  let seeded = false;

  return {
    get tool() {
      return tool;
    },
    update(pos: number) {
      if (!Number.isFinite(pos)) return tool;
      if (!seeded) {
        seeded = true;
        extreme = pos;
        return tool;
      }
      if (tool === 'eraser') {
        if (pos > extreme) extreme = pos;
        else if (extreme - pos >= threshold) {
          tool = 'roller';
          extreme = pos;
        }
      } else if (pos < extreme) extreme = pos;
      else if (pos - extreme >= threshold) {
        tool = 'eraser';
        extreme = pos;
      }
      return tool;
    },
    force(next: WipeTool, pos: number) {
      tool = next;
      extreme = Number.isFinite(pos) ? pos : 0;
      seeded = true;
    },
    reset() {
      tool = 'eraser';
      extreme = 0;
      seeded = false;
    },
  };
}
