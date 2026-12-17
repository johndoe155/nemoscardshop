import { describe, expect, it } from 'vitest';
import { HERO_DRAW } from '@/components/canvas/hero/heroConfig';
import { IntroCore, introAt, progressAtScrub } from '@/lib/heroIntroCore';

/**
 * The hero intro is a draw clock followed by a scroll-driven scrub. These tests pin the properties that make it deterministic: the same
 * picture at the same point of the clock whatever the frame rate, the same picture at the same scroll position whichever way it was
 * reached, strict phase order, no skipping on a stall, and a hand-off between the halves that is exact.
 */

/** Small seeded PRNG so "jittery frames" are the same frames every run. */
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

/** Play the draw clock until the core leaves 'running'. */
function drawn(frame: () => number) {
  const c = new IntroCore();
  c.start();
  const trace: Array<{ progress: number; draw: number; scrub: number }> = [];
  let guard = 0;
  while (c.phase === 'running' && guard++ < 100000) {
    c.step(frame());
    trace.push({ progress: c.progress, draw: c.draw, scrub: c.scrub });
  }
  return { c, trace };
}

describe('hero intro: the draw clock', () => {
  it('covers only the draw half: 0 .. HERO_DRAW.end, joined to the scrub at exactly HERO_DRAW.end', () => {
    expect(introAt(0).progress).toBe(0);
    expect(introAt(HERO_DRAW.duration).progress).toBeCloseTo(HERO_DRAW.end, 12);
    expect(introAt(HERO_DRAW.duration * 5).progress).toBeCloseTo(HERO_DRAW.end, 12); // the clock has no say past the draw
    expect(introAt(HERO_DRAW.duration * 5).scrub).toBe(0);
    expect(progressAtScrub(0)).toBe(HERO_DRAW.end);
    expect(progressAtScrub(1)).toBe(1);
  });

  it('does nothing until it is started, and start() is idempotent', () => {
    const c = new IntroCore();
    c.step(16);
    expect(c.progress).toBe(0);
    expect(c.phase).toBe('idle');
    expect(c.start()).toBe(true);
    c.step(16);
    const p = c.progress;
    expect(p).toBeGreaterThan(0);
    expect(c.start()).toBe(false); // a second start must not restart the clock
    expect(c.progress).toBe(p);
  });

  it('never moves backwards and hands over to the scroll exactly once, at exactly HERO_DRAW.end', () => {
    const { c, trace } = drawn(() => 16.7);
    for (let i = 1; i < trace.length; i++) {
      expect(trace[i].progress).toBeGreaterThanOrEqual(trace[i - 1].progress);
      expect(trace[i].draw).toBeGreaterThanOrEqual(trace[i - 1].draw);
    }
    expect(c.phase).toBe('scrub');
    expect(c.drawn).toBe(true);
    expect(c.done).toBe(false);
    expect(c.progress).toBe(HERO_DRAW.end);
    expect(c.draw).toBe(1);
    expect(c.scrub).toBe(0);
    expect(trace.length).toBeGreaterThan(600); // ~11.6 s of 16.7 ms frames
    c.step(16); // the clock has nothing left to move: the second half belongs to the scroll
    expect(c.progress).toBe(HERO_DRAW.end);
  });

  it('has no timer in the second half: only setScrub moves it', () => {
    const { c } = drawn(() => 16);
    for (let i = 0; i < 5000; i++) c.step(16);
    expect(c.progress).toBe(HERO_DRAW.end);
    expect(c.scrub).toBe(0);
    c.setScrub(0.3);
    const p = c.progress;
    for (let i = 0; i < 5000; i++) c.step(16);
    expect(c.progress).toBe(p);
  });

  it('runs the phases strictly in order: the scrub is untouched until the draw is complete, and ignores the scroll until then', () => {
    const c = new IntroCore();
    expect(c.setScrub(0.8)).toBe(false); // idle: nothing to scrub yet
    expect(c.progress).toBe(0);
    c.start();
    for (let i = 0; i < 100; i++) {
      c.step(16);
      expect(c.setScrub(0.8)).toBe(false); // the visitor scrolled during the draw: the scroll lock should have stopped it, and the core ignores it anyway
      expect(c.scrub).toBe(0);
    }
    expect(c.progress).toBeLessThan(HERO_DRAW.end);
  });

  it('plays the same draw at any frame rate: progress is a pure function of the clock', () => {
    const fixed = (ms: number) => () => ms;
    const jitter = (() => {
      const r = rng(42);
      return () => 4 + r() * 90; // 4..94 ms, all under the per-frame ceiling
    })();
    for (const frame of [fixed(8), fixed(16.6), fixed(33.3), fixed(50), jitter]) {
      const c = new IntroCore();
      c.start();
      let guard = 0;
      while (c.phase === 'running' && guard++ < 200000) {
        c.step(frame());
        if (c.phase === 'running') expect(c.progress).toBeCloseTo(introAt(c.elapsed).progress, 12);
      }
      expect(c.drawn).toBe(true);
    }
  });

  it('a stall (hidden tab, long GC pause) pauses the draw instead of skipping ahead', () => {
    const c = new IntroCore();
    c.start();
    c.step(16);
    const before = c.elapsed;
    c.step(60_000); // one frame arrives a minute late
    expect(c.elapsed - before).toBeLessThanOrEqual(HERO_DRAW.maxFrameMs);
    expect(c.drawn).toBe(false);
    expect(c.progress).toBeLessThan(0.01); // still at the very start
    c.step(-5); // a clock that goes backwards is ignored
    expect(c.elapsed - before).toBeLessThanOrEqual(HERO_DRAW.maxFrameMs);
  });
});

describe('hero intro: the scroll-driven scrub', () => {
  const scrubbing = () => drawn(() => 16).c;

  it('progress is a pure function of the scrub value, the same whichever way it was reached', () => {
    const c = scrubbing();
    const at = (v: number) => {
      c.setScrub(v);
      return c.progress;
    };
    const forward = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.999].map(at);
    const backward = [0.999, 0.9, 0.75, 0.5, 0.25, 0.1, 0].map(at).reverse();
    expect(backward).toEqual(forward); // no hysteresis, no stuck state: scrubbing back replays the same pictures (until the end is reached)
    for (let i = 1; i < forward.length; i++) expect(forward[i]).toBeGreaterThan(forward[i - 1]);
    expect(forward[0]).toBe(HERO_DRAW.end);
    expect(forward[forward.length - 1]).toBeLessThan(1);
    // a jump (a fast flick, a scrollTo) is the same function as a walk
    expect(at(0.62)).toBe(progressAtScrub(0.62));
    expect(at(0.05)).toBe(progressAtScrub(0.05));
  });

  it('`done` is exactly progress 1, and is not reached before the scrub is', () => {
    const c = scrubbing();
    expect(c.setScrub(0.999)).toBe(true);
    expect(c.done).toBe(false);
    expect(c.locked).toBe(false);
    expect(c.progress).toBeLessThan(1);
    expect(c.setScrub(1)).toBe(true);
    expect(c.done).toBe(true);
    expect(c.progress).toBe(1);
    expect(c.setScrub(1)).toBe(false); // nothing changed
  });

  it('clamps, and treats a broken input as the start rather than propagating NaN', () => {
    const c = scrubbing();
    c.setScrub(-3);
    expect(c.progress).toBe(HERO_DRAW.end);
    c.setScrub(Number.NaN);
    expect(c.progress).toBe(HERO_DRAW.end);
    c.setScrub(7);
    expect(c.progress).toBe(1);
    expect(c.done).toBe(true);
    const d = scrubbing();
    d.setScrub(Number.POSITIVE_INFINITY);
    expect(d.progress).toBe(1);
    expect(d.done).toBe(true);
  });

  it('keeps the two halves consistent with the combined progress', () => {
    const c = scrubbing();
    for (const v of [0, 0.2, 0.55, 0.8, 0.3, 1]) {
      c.setScrub(v);
      expect(c.draw).toBe(1);
      expect(c.progress).toBeCloseTo(HERO_DRAW.end * c.draw + (1 - HERO_DRAW.end) * c.scrub, 12);
    }
  });
});

describe('hero intro: the completion lock', () => {
  const scrubbing = () => drawn(() => 16).c;

  it('reaching the end of the scrub locks the finished hero: scrolling back up no longer reverses it', () => {
    const c = scrubbing();
    c.setScrub(0.6);
    expect(c.locked).toBe(false);
    expect(c.setScrub(1)).toBe(true);
    expect(c.locked).toBe(true);
    expect(c.done).toBe(true);
    for (const v of [0.99, 0.4, 0, -2, Number.NaN, 1]) {
      expect(c.setScrub(v)).toBe(false);
      expect(c.phase).toBe('done');
      expect(c.progress).toBe(1);
      expect(c.scrub).toBe(1);
      expect(c.draw).toBe(1);
    }
  });

  it('a jump straight past the end (a flick, a reload below the hero) locks at once', () => {
    const c = scrubbing();
    expect(c.setScrub(40)).toBe(true);
    expect(c.locked).toBe(true);
    expect(c.setScrub(0.2)).toBe(false);
    expect(c.progress).toBe(1);
  });

  it('does not lock before the end: the second half stays reversible up to the last bit of the runway', () => {
    const c = scrubbing();
    c.setScrub(0.9999);
    expect(c.locked).toBe(false);
    expect(c.setScrub(0.3)).toBe(true);
    expect(c.progress).toBeCloseTo(progressAtScrub(0.3), 12);
  });

  it('rewind() clears the lock: the replayed intro scrubs again, and locks again at its own end', () => {
    const c = scrubbing();
    c.setScrub(1);
    c.rewind();
    expect(c.locked).toBe(false);
    c.start();
    while (c.phase === 'running') c.step(16);
    expect(c.setScrub(0.5)).toBe(true);
    expect(c.progress).toBeCloseTo(progressAtScrub(0.5), 12);
    c.setScrub(1);
    expect(c.locked).toBe(true);
    expect(c.setScrub(0.5)).toBe(false);
  });

  it('unlock() (the hero unmounted) frees the scrub without touching the picture, so a fresh mount follows the scroll', () => {
    const c = scrubbing();
    c.setScrub(1);
    c.unlock();
    expect(c.locked).toBe(false);
    expect(c.progress).toBe(1); // nothing is repainted by the unlock itself
    expect(c.setScrub(0.25)).toBe(true);
    expect(c.progress).toBeCloseTo(progressAtScrub(0.25), 12);
    expect(c.setScrub(5)).toBe(true); // and it locks again the moment it is finished again
    expect(c.locked).toBe(true);
  });

  it('unlock() then an unchanged finished scrub (a remount past the runway) locks again even though the picture does not change', () => {
    const c = scrubbing();
    c.setScrub(1);
    c.unlock();
    expect(c.setScrub(3)).toBe(false); // the picture is already the finished one: nothing to repaint...
    expect(c.locked).toBe(true); // ...but the lock is back
    expect(c.setScrub(0.2)).toBe(false);
    expect(c.progress).toBe(1);
  });

  it('a skipped hero is finished for good: unlock() does not make it scrubbable', () => {
    const c = new IntroCore();
    c.skip();
    expect(c.locked).toBe(true);
    c.unlock();
    expect(c.locked).toBe(true);
    expect(c.setScrub(0.2)).toBe(false);
    expect(c.progress).toBe(1);
  });
});

describe('hero intro: skip, skipDraw, rewind', () => {
  it('skip() finishes at once, for good: the scroll can no longer move it', () => {
    const c = new IntroCore();
    c.skip();
    expect(c.done).toBe(true);
    expect(c.progress).toBe(1);
    expect(c.skipped).toBe(true);
    expect(c.setScrub(0.2)).toBe(false);
    expect(c.progress).toBe(1);
  });

  it('rewind() returns to the un-started first state (scrub included) and can play again', () => {
    const c = new IntroCore();
    c.skip();
    c.rewind();
    expect(c.phase).toBe('idle');
    expect(c.skipped).toBe(false);
    expect(c.progress).toBe(0);
    expect(c.draw).toBe(0);
    expect(c.scrub).toBe(0);
    expect(c.elapsed).toBe(0);
    c.step(16);
    expect(c.progress).toBe(0); // idle until started
    c.start();
    c.step(16);
    expect(c.progress).toBeGreaterThan(0);

    const d = drawn(() => 16).c;
    d.setScrub(0.7);
    d.rewind();
    expect(d.progress).toBe(0);
    expect(d.scrub).toBe(0);
    expect(d.drawn).toBe(false);
    expect(d.locked).toBe(false);
  });

  it('finishDraw() lands on the draw\'s end pose from any state and leaves the scrub to the scroll (never to 1)', () => {
    const c = new IntroCore();
    c.start();
    for (let i = 0; i < 50; i++) c.step(16);
    c.finishDraw();
    expect(c.phase).toBe('scrub');
    expect(c.drawn).toBe(true);
    expect(c.done).toBe(false);
    expect(c.skipped).toBe(false);
    expect(c.progress).toBe(HERO_DRAW.end);
    expect(c.setScrub(0.4)).toBe(true); // the scroll still drives the second half
    expect(c.progress).toBeCloseTo(HERO_DRAW.end + (1 - HERO_DRAW.end) * 0.4, 12);
    c.finishDraw(); // idempotent: does nothing once the draw is complete
    expect(c.progress).toBeCloseTo(HERO_DRAW.end + (1 - HERO_DRAW.end) * 0.4, 12);
  });

  it('skipDraw() starts in the scrub half without playing the draw, and only from idle', () => {
    const c = new IntroCore();
    c.skipDraw();
    expect(c.phase).toBe('scrub');
    expect(c.drawn).toBe(true);
    expect(c.progress).toBe(HERO_DRAW.end);
    expect(c.skipped).toBe(false);
    expect(c.setScrub(0.5)).toBe(true);

    const r = new IntroCore();
    r.start();
    r.step(16);
    const p = r.progress;
    r.skipDraw(); // already running: not its call
    expect(r.phase).toBe('running');
    expect(r.progress).toBe(p);
  });
});

describe('hero intro: fast-forward (a CTA that navigates past the hero)', () => {
  it('plays what is left of the draw, in order, within fastForwardMs, and lands exactly on HERO_DRAW.end, in the scrub', () => {
    const c = new IntroCore();
    c.start();
    for (let i = 0; i < 100; i++) c.step(16); // ~1.6 s in
    const from = c.progress;
    expect(c.force()).toBe(false);
    let t = 0;
    let last = from;
    while (!c.drawn && t < HERO_DRAW.fastForwardMs + 200) {
      c.step(16);
      t += 16;
      expect(c.progress).toBeGreaterThanOrEqual(last);
      expect(c.progress).toBeLessThanOrEqual(HERO_DRAW.end);
      last = c.progress;
    }
    expect(c.phase).toBe('scrub');
    expect(c.done).toBe(false);
    expect(c.progress).toBe(HERO_DRAW.end);
    expect(t).toBeLessThanOrEqual(HERO_DRAW.fastForwardMs + 16);
  });

  it('starts an un-started intro, and a second force() never restarts it', () => {
    const c = new IntroCore();
    expect(c.force()).toBe(true); // it started the intro
    c.step(16);
    const p = c.progress;
    expect(c.force()).toBe(false);
    c.step(16);
    expect(c.progress).toBeGreaterThanOrEqual(p);
  });

  it('does nothing once the draw is complete: the rest of the intro is the scroll, not a fast-forward', () => {
    const c = new IntroCore();
    c.skipDraw();
    c.setScrub(0.3);
    expect(c.force()).toBe(false);
    c.step(16);
    expect(c.scrub).toBe(0.3);
  });

  it('keeps the draw half consistent with the combined progress while it plays', () => {
    const c = new IntroCore();
    c.start();
    for (let i = 0; i < 300; i++) c.step(16);
    c.force();
    while (!c.drawn) {
      c.step(16);
      if (c.drawn) break;
      expect(c.progress).toBeCloseTo(HERO_DRAW.end * c.draw, 10);
      expect(c.scrub).toBe(0);
    }
  });
});
