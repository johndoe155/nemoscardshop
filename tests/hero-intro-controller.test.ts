import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HERO_DRAW } from '@/components/canvas/hero/heroConfig';
import { HeroIntroController } from '@/lib/heroIntro';
import { progressAtScrub } from '@/lib/heroIntroCore';
import { SCROLL_LOCK_CLASS } from '@/lib/heroScrollLock';
import { FakeResizeObserver, FakeWindow, fakeDocument } from './stubs/fake-dom';

/** gsap's ticker is replaced by one the test drives by hand, so "frames" are exactly the ones the test asks for. */
const ticker = vi.hoisted(() => {
  const fns = new Set<(t: number, dt: number) => void>();
  return {
    fns,
    add: (f: (t: number, dt: number) => void) => void fns.add(f),
    remove: (f: (t: number, dt: number) => void) => void fns.delete(f),
  };
});
vi.mock('gsap', () => ({ default: { ticker } }));

const frame = (dt = 16) => Array.from(ticker.fns).forEach((f) => f(0, dt));
const frames = (ms: number, dt = 16) => {
  for (let t = 0; t < ms; t += dt) frame(dt);
};
const plainPage = { isContentEditable: false, closest: () => null };

const VIEW = 800; // viewport (and, by default, stage) height in px
const RUNWAY = 2000; // the pinned runway in px

/**
 * Like real elements: the wrapper's viewport top moves opposite to the page's scroll position, and it is taller than the stage by the
 * runway exactly while data-pin is "on" (which is what the stylesheet does).
 */
function makeEls(win: FakeWindow, opts: { stageH?: number; runway?: number } = {}) {
  const stageH = opts.stageH ?? VIEW;
  const runway = opts.runway ?? RUNWAY;
  const props = new Map<string, string>();
  const wrapper = {
    dataset: {} as Record<string, string>,
    style: {
      setProperty: (k: string, v: string) => void props.set(k, v),
      removeProperty: (k: string) => void props.delete(k),
    },
    getBoundingClientRect: () => ({ top: -win.scrollY }),
    get offsetHeight() {
      return wrapper.dataset.pin === 'on' ? stageH + runway : stageH;
    },
  };
  return { wrapper, stage: { offsetHeight: stageH }, viewport: { offsetHeight: VIEW }, props };
}

describe('heroIntro controller', () => {
  let win: FakeWindow;
  let doc: ReturnType<typeof fakeDocument>;
  let now: number;
  let hero: HeroIntroController;
  let els: ReturnType<typeof makeEls>;
  const locked = () => doc.classes.has(SCROLL_LOCK_CLASS);

  beforeEach(() => {
    win = new FakeWindow();
    doc = fakeDocument();
    now = 0;
    ticker.fns.clear();
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('performance', { now: () => now });
    vi.stubGlobal('console', { ...console, warn: () => {}, error: () => {} });
    hero = new HeroIntroController();
    els = makeEls(win);
  });
  afterEach(() => {
    hero.detach();
    vi.unstubAllGlobals();
  });

  const attach = () => hero.attach(els as never);
  /** Arm and play the draw clock until it hands over to the scroll. */
  const playDraw = () => {
    attach();
    hero.arm();
    let guard = 0;
    while (!hero.drawn && guard++ < 5000) frame();
    expect(hero.drawn).toBe(true);
    settleHandOff();
  };
  /** The page is handed to the scroll once the visitor's input has been quiet for HERO_DRAW.handOffQuietMs: let that pass. */
  const settleHandOff = () => {
    now += HERO_DRAW.handOffMaxMs; // the quiet hand-off is measured with performance.now(), which the test drives by hand
    let guard = 0;
    while (locked() && guard++ < 500) frame();
    expect(locked()).toBe(false);
  };
  /** Scroll to a position inside the pinned range (0 = its start) and let one frame pass. */
  const scrollTo = (y: number) => {
    win.scrollY = y;
    frame();
  };

  describe('the draw: clock + scroll lock', () => {
    it('locks the page the moment the hero mounts, before anything has started', () => {
      attach();
      expect(locked()).toBe(true);
      expect(hero.phase).toBe('idle');
      frames(2000);
      expect(hero.phase).toBe('idle'); // not armed: still waiting for the hero to be on screen
      expect(win.dispatch('wheel', { deltaY: 100 }).defaultPrevented).toBe(true);
    });

    it('starts when armed, announces it once, and marks the wrapper', () => {
      let starts = 0;
      hero.onStart(() => starts++);
      attach();
      hero.arm();
      hero.arm(); // idempotent
      frame();
      expect(hero.phase).toBe('running');
      expect(starts).toBe(1);
      expect(els.wrapper.dataset.intro).toBe('running');
    });

    it('waits for what the first frames need, then starts', () => {
      attach();
      hero.hold('strokes');
      hero.hold('textures');
      hero.arm();
      frames(1000);
      expect(hero.phase).toBe('idle');
      hero.release('strokes');
      frames(160);
      expect(hero.phase).toBe('idle'); // still holding textures
      hero.release('textures');
      expect(hero.phase).toBe('running');
      expect(hero.progress).toBe(0); // and it starts from 0: nothing was played while waiting
    });

    it('starts anyway after holdTimeoutMs if a hold is never released', () => {
      attach();
      hero.hold('strokes');
      hero.arm();
      now += HERO_DRAW.holdTimeoutMs - 1;
      frame();
      expect(hero.phase).toBe('idle');
      now += 2;
      frame();
      expect(hero.phase).toBe('running');
    });

    it('holds are ignored once the intro is running, so a later set switch can never stall it', () => {
      attach();
      hero.arm();
      frame();
      hero.hold('textures');
      frames(100);
      expect(hero.progress).toBeGreaterThan(0);
    });

    it('keeps the page locked for the whole draw, against every route', () => {
      attach();
      hero.arm();
      for (let i = 0; i < 30; i++) {
        frames(400);
        if (hero.drawn) break;
        expect(locked()).toBe(true);
        expect(win.dispatch('keydown', { key: 'PageDown', target: plainPage }).defaultPrevented).toBe(true);
        expect(win.dispatch('wheel', { deltaY: 400 }).defaultPrevented).toBe(true);
        win.scrollY = 1500; // a programmatic jump
        win.dispatch('scroll');
        expect(win.scrollY).toBe(0);
      }
      expect(hero.drawn).toBe(true);
    });

    it('wheel input during the draw never reaches the scrub: the hero is still at the hand-off pose when the lock lifts', () => {
      attach();
      hero.arm();
      while (!hero.drawn) {
        win.dispatch('wheel', { deltaY: 300 });
        win.scrollY = 600; // a jump the lock has to undo
        win.dispatch('scroll');
        frame();
      }
      expect(win.scrollY).toBe(0);
      expect(hero.progress).toBe(HERO_DRAW.end);
    });

    it('releases the page the frame the draw completes, hands over at exactly HERO_DRAW.end, and cleans up everything', () => {
      const seen: Array<{ progress: number; done: boolean; drawn: boolean }> = [];
      hero.subscribe((s) => seen.push({ progress: s.progress, done: s.done, drawn: s.drawn }));
      playDraw();
      expect(hero.progress).toBe(HERO_DRAW.end);
      expect(hero.done).toBe(false);
      expect(locked()).toBe(false);
      expect(win.count()).toBe(0); // no lock listeners left behind (and the scrub adds none: it reads scrollY on the ticker)
      expect(win.liveIntervals).toBe(0); // no watchdog left behind
      expect(els.wrapper.dataset.intro).toBe('scrub');
      expect(seen[seen.length - 1]).toEqual({ progress: HERO_DRAW.end, done: false, drawn: true });
      expect(seen.filter((s) => s.drawn).every((s) => s.progress >= HERO_DRAW.end)).toBe(true); // `drawn` is never reported before the draw is whole
      expect(seen.filter((s) => s.done).every((s) => s.progress === 1)).toBe(true); // `done` is never reported before progress is 1
      win.scrollY = 300;
      win.dispatch('scroll');
      expect(win.scrollY).toBe(300); // scrolling is free now
      expect(win.dispatch('wheel', { deltaY: 100 }).defaultPrevented).toBe(false); // and nothing hijacks the wheel
    });
  });

  describe('the pin', () => {
    it('pins the hero from the moment it mounts: runway length from config, stage height published for the sticky offset', () => {
      attach();
      expect(els.wrapper.dataset.pin).toBe('on');
      expect(els.props.get('--hero-runway')).toBe('250svh');
      expect(els.props.get('--hero-stage-h')).toBe(`${VIEW}px`);
    });

    it('is in view for the whole runway and until the hero has scrolled clear of the viewport', () => {
      playDraw();
      scrollTo(RUNWAY);
      expect(hero.inView()).toBe(true);
      scrollTo(RUNWAY + VIEW - 1);
      expect(hero.inView()).toBe(true);
      scrollTo(RUNWAY + VIEW);
      expect(hero.inView()).toBe(false);
    });
  });

  describe('the scrub: strictly driven by scroll', () => {
    it('is a pure function of the scroll position, forwards and in reverse', () => {
      playDraw();
      const at = (y: number) => {
        scrollTo(y);
        return hero.progress;
      };
      expect(at(0)).toBe(HERO_DRAW.end);
      const ys = [0, 250, 500, 1000, 1500, 1999]; // short of the end of the runway: reaching the end locks the hero (see 'the completion lock')
      const forward = ys.map(at);
      const backward = [...ys].reverse().map(at).reverse();
      expect(backward).toEqual(forward); // scrubbing back replays the very same pictures: no stuck state, no hysteresis
      for (let i = 1; i < forward.length; i++) expect(forward[i]).toBeGreaterThan(forward[i - 1]);
      ys.forEach((y, i) => expect(forward[i]).toBeCloseTo(progressAtScrub(y / RUNWAY), 12));
      expect(at(1000)).toBeCloseTo(progressAtScrub(0.5), 12);
    });

    it('has no timer of its own: standing still changes nothing, however long', () => {
      playDraw();
      scrollTo(900);
      const p = hero.progress;
      frames(60_000);
      expect(hero.progress).toBe(p);
      expect(hero.phase).toBe('scrub');
    });

    it('lands on the right picture after a fast flick, in either direction', () => {
      playDraw();
      scrollTo(-120); // rubber-banding above the top
      expect(hero.progress).toBe(HERO_DRAW.end);
      scrollTo(1700); // flung deep into the runway, then back out of it
      expect(hero.progress).toBeCloseTo(progressAtScrub(1700 / RUNWAY), 12);
      scrollTo(700);
      expect(hero.progress).toBeCloseTo(progressAtScrub(700 / RUNWAY), 12);
      expect(hero.done).toBe(false);
      scrollTo(RUNWAY * 3); // and flung straight past the whole runway
      expect(hero.progress).toBe(1);
      expect(hero.done).toBe(true);
    });

    it('`done` is exactly the end of the runway', () => {
      playDraw();
      scrollTo(RUNWAY - 1);
      expect(hero.done).toBe(false);
      scrollTo(RUNWAY);
      expect(hero.done).toBe(true);
      expect(hero.progress).toBe(1);
      expect(els.wrapper.dataset.intro).toBe('done');
    });

    it('tells every subscriber on the same frame, in both directions (disks, signature, scene)', () => {
      const seen: number[] = [];
      playDraw();
      hero.subscribe((s) => seen.push(s.progress));
      scrollTo(500);
      scrollTo(1500);
      scrollTo(1000);
      expect(seen).toEqual([progressAtScrub(0.25), progressAtScrub(0.75), progressAtScrub(0.5)]);
      scrollTo(1000); // no change, no emit
      expect(seen.length).toBe(3);
    });

    it('`away` is 0 for the whole runway and only grows once the hero is actually leaving', () => {
      playDraw();
      scrollTo(RUNWAY);
      expect(hero.getState().away).toBe(0);
      scrollTo(RUNWAY + VIEW / 2);
      expect(hero.getState().away).toBeCloseTo(0.5, 12);
      scrollTo(RUNWAY + VIEW * 3);
      expect(hero.getState().away).toBe(1);
      scrollTo(RUNWAY - 10); // back inside the runway: no recede while pinned
      expect(hero.getState().away).toBe(0);
    });

    it('a stage taller than the viewport is pinned by its bottom edge: the scrub starts once it has scrolled up by the difference', () => {
      els = makeEls(win, { stageH: VIEW + 300 });
      playDraw();
      scrollTo(300); // the lower part of the hero scrolling into view: not pinned yet
      expect(hero.progress).toBe(HERO_DRAW.end);
      scrollTo(300 + RUNWAY / 2);
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.5), 12);
      scrollTo(300 + RUNWAY);
      expect(hero.done).toBe(true);
      expect(hero.getState().away).toBe(0);
    });

    it('with no runway measured (stylesheet missing, wrapper hidden) the picture is held where it is: only scrolling can finish it', () => {
      els = makeEls(win, { runway: 0 });
      playDraw();
      expect(hero.done).toBe(false);
      expect(hero.progress).toBe(HERO_DRAW.end);
      win.scrollY = 5000;
      frames(600);
      expect(hero.progress).toBe(HERO_DRAW.end); // not even a scroll position can finish what has no runway to be scrolled through
    });

    it('a runway that vanishes for a moment mid-scrub does not finish the hero', () => {
      playDraw();
      scrollTo(300 + RUNWAY / 2);
      const mid = hero.progress;
      els.wrapper.dataset.pin = 'off'; // the wrapper loses its runway (e.g. hidden) and the observer re-measures
      (hero as unknown as { measure(): void }).measure();
      frames(300);
      expect(hero.done).toBe(false);
      expect(hero.progress).toBe(mid);
    });

    it('does not advance on its own: wheel momentum from the draw is held back, then nothing moves until the visitor scrolls', () => {
      attach();
      hero.arm();
      while (!hero.drawn) {
        win.dispatch('wheel', { deltaY: 120 }); // a hand that never lets go
        frame();
      }
      expect(locked()).toBe(true); // the draw is over but the hand is still moving: the page is not handed over yet
      expect(hero.progress).toBe(HERO_DRAW.end);
      for (let i = 0; i < 10; i++) {
        win.dispatch('wheel', { deltaY: 120 });
        win.scrollY = 700;
        win.dispatch('scroll');
        frame();
        expect(win.scrollY).toBe(0);
        expect(hero.progress).toBe(HERO_DRAW.end);
      }
      settleHandOff(); // the hand lets go
      expect(hero.progress).toBe(HERO_DRAW.end);
      frames(5000); // however long nobody scrolls
      expect(hero.progress).toBe(HERO_DRAW.end);
      expect(hero.done).toBe(false);
    });
  });

  describe('the completion lock: once the scrub has finished, it stays finished', () => {
    it('scrolling back up through the runway does not reverse the finished hero', () => {
      playDraw();
      scrollTo(1000);
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.5), 12); // still scrubbed both ways before the end
      scrollTo(RUNWAY);
      expect(hero.done).toBe(true);
      for (const y of [RUNWAY - 10, RUNWAY - 400, 1000, 250, 0, -120]) {
        scrollTo(y);
        expect(hero.progress).toBe(1);
        expect(hero.done).toBe(true);
        expect(els.wrapper.dataset.intro).toBe('done');
      }
      scrollTo(RUNWAY * 2); // and forwards again: nothing changes either
      expect(hero.progress).toBe(1);
    });

    it('does not lock before the end of the runway: one pixel short is still reversible', () => {
      playDraw();
      scrollTo(RUNWAY - 1);
      expect(hero.done).toBe(false);
      scrollTo(600);
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.3), 12);
    });

    it('tells no subscriber anything on the way back: the disks, the signature and the scene are left as they are', () => {
      playDraw();
      scrollTo(RUNWAY); // exactly at the end of the runway: `away` is 0 here
      const seen: Array<{ progress: number; done: boolean }> = [];
      hero.subscribe((s) => seen.push({ progress: s.progress, done: s.done }));
      scrollTo(RUNWAY - 500);
      scrollTo(300);
      expect(seen).toEqual([]); // `away` is 0 before and after, progress stays 1: no emit at all
    });

    it('the post-runway recede (`away`) still follows the scroll: only the scrubbed half is locked', () => {
      playDraw();
      scrollTo(RUNWAY + VIEW / 2);
      expect(hero.getState().away).toBeCloseTo(0.5, 12);
      scrollTo(RUNWAY + VIEW / 4);
      expect(hero.getState().away).toBeCloseTo(0.25, 12);
      expect(hero.progress).toBe(1);
    });

    it('keeps the pin: the runway is not collapsed under the visitor', () => {
      playDraw();
      scrollTo(RUNWAY + 50);
      scrollTo(RUNWAY - 300);
      expect(els.wrapper.dataset.pin).toBe('on');
      expect(els.props.get('--hero-runway')).toBe('250svh');
    });

    it('a page loaded (or restored) past the runway is in the locked finished state straight away', () => {
      win.scrollY = RUNWAY + 300;
      attach();
      expect(locked()).toBe(false);
      expect(hero.done).toBe(true);
      expect(hero.progress).toBe(1);
      expect(els.wrapper.dataset.intro).toBe('done');
      hero.arm();
      frames(2000);
      expect(hero.phase).toBe('done'); // nothing starts a draw over a page that is already past the hero
      scrollTo(RUNWAY / 2); // scrolling back up into the runway does not bring the second half back
      expect(hero.done).toBe(true);
      expect(hero.progress).toBe(1);
    });

    it('a page restored inside the runway is not locked: it scrubs from there, and locks when it gets to the end', () => {
      win.scrollY = 1000;
      attach();
      expect(hero.done).toBe(false);
      scrollTo(500);
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.25), 12);
      scrollTo(RUNWAY);
      expect(hero.done).toBe(true);
      scrollTo(500);
      expect(hero.progress).toBe(1);
    });

    it('detach() (unmount) takes the lock with it and leaves nothing behind: a fresh mount follows the scroll position', () => {
      playDraw();
      scrollTo(RUNWAY + 10);
      expect(hero.done).toBe(true);
      hero.detach();
      expect(win.count()).toBe(0);
      expect(win.liveIntervals).toBe(0);
      expect(ticker.fns.size).toBe(0);
      expect(locked()).toBe(false);

      win.scrollY = 600; // the visitor comes back part-way into the runway
      attach();
      expect(hero.done).toBe(false);
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.3), 12);
      scrollTo(RUNWAY + 10);
      expect(hero.done).toBe(true); // and it locks again when it is finished again
      scrollTo(100);
      expect(hero.progress).toBe(1);
    });

    it('re-attaching (StrictMode, remount) past the runway lands on the locked finished hero', () => {
      playDraw();
      scrollTo(RUNWAY + 400);
      hero.detach();
      attach();
      expect(hero.done).toBe(true);
      scrollTo(200);
      expect(hero.progress).toBe(1);
    });

    it('a skipped hero stays finished across an unmount: skip is for good, not a lock', () => {
      attach();
      hero.skip();
      hero.detach();
      attach();
      expect(hero.done).toBe(true);
      scrollTo(900);
      expect(hero.progress).toBe(1);
    });
  });

  describe('complete(): the CTAs and the navbar', () => {
    it('fast-forwards the draw, and the page is already free when its promise resolves', async () => {
      attach();
      hero.arm();
      frames(2000);
      let freeWhenResolved: boolean | null = null;
      const p = hero.complete().then(() => {
        freeWhenResolved = !locked();
      });
      frames(HERO_DRAW.fastForwardMs + 100);
      await p;
      expect(hero.drawn).toBe(true);
      expect(hero.progress).toBe(HERO_DRAW.end); // it waited for the draw only: the scrub is the scroll's
      expect(freeWhenResolved).toBe(true);
      expect(await hero.complete()).toBe(undefined); // nothing to wait for once the draw is over
    });

    it('resolves at once while scrubbing', async () => {
      playDraw();
      scrollTo(900);
      await hero.complete();
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.45), 12);
    });
  });

  describe('when there is no draw to play', () => {
    it('skip() before the hero mounts: no lock, no runway', () => {
      hero.skip();
      attach();
      expect(locked()).toBe(false);
      expect(hero.done).toBe(true);
      expect(els.wrapper.dataset.intro).toBe('done');
      expect(els.wrapper.dataset.pin).not.toBe('on');
      expect(els.props.has('--hero-runway')).toBe(false);
      scrollTo(900);
      expect(hero.progress).toBe(1); // the finished hero stays finished: the scroll does not scrub it
    });

    it('skip() while locked (reduced motion, shader failure) releases the page and takes the runway away', () => {
      let layouts = 0;
      attach();
      hero.onLayout(() => layouts++);
      expect(locked()).toBe(true);
      expect(els.wrapper.dataset.pin).toBe('on');
      hero.skip();
      expect(locked()).toBe(false);
      expect(win.count()).toBe(0);
      expect(els.wrapper.dataset.pin).toBe('off');
      expect(els.props.has('--hero-runway')).toBe(false);
      expect(layouts).toBe(1); // everything below learns the document got shorter
      hero.skip();
      expect(layouts).toBe(1);
    });

    it('skip() while the visitor is inside the runway leaves it in place: no jump', () => {
      playDraw();
      scrollTo(900);
      hero.skip();
      expect(els.wrapper.dataset.pin).toBe('on');
      expect(hero.progress).toBe(1);
      scrollTo(300);
      expect(hero.progress).toBe(1); // finished for good, the scroll no longer scrubs it
    });

    it('a deep link gets the finished hero, never a lock or a runway', () => {
      win.location.hash = '#forge';
      attach();
      expect(locked()).toBe(false);
      expect(hero.done).toBe(true);
      expect(els.wrapper.dataset.pin).not.toBe('on');
    });

    it('a page restored inside the runway skips the draw but keeps the pin: the scrub carries on from the scroll position', () => {
      win.scrollY = 1000;
      attach();
      expect(locked()).toBe(false);
      expect(hero.phase).toBe('scrub');
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.5), 12);
      expect(els.wrapper.dataset.pin).toBe('on');
      hero.arm();
      frames(2000);
      expect(hero.phase).toBe('scrub'); // nothing starts a draw over a page that is already part-way through
      scrollTo(250);
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.125), 12);
    });
  });

  describe('lifecycle', () => {
    it('detach() (unmount) releases the lock, the ticker, the watchdog, and anyone waiting', async () => {
      attach();
      hero.arm();
      frames(500);
      const waiting = hero.complete();
      hero.detach();
      expect(locked()).toBe(false);
      expect(win.count()).toBe(0);
      expect(win.liveIntervals).toBe(0);
      expect(ticker.fns.size).toBe(0);
      await waiting; // resolves, does not hang forever
    });

    it('detach() while scrubbing leaves nothing behind either', () => {
      playDraw();
      scrollTo(800);
      hero.detach();
      expect(win.count()).toBe(0);
      expect(win.liveIntervals).toBe(0);
      expect(ticker.fns.size).toBe(0);
      expect(locked()).toBe(false);
    });

    it('re-attaching (StrictMode, remount) resumes a running draw and re-locks it', () => {
      attach();
      hero.arm();
      frames(1000);
      const p = hero.progress;
      hero.detach();
      attach();
      expect(locked()).toBe(true);
      expect(hero.progress).toBe(p); // not restarted, not skipped
      frames(160);
      expect(hero.progress).toBeGreaterThan(p);
    });

    it('re-attaching while scrubbing resumes the scrub from wherever the page is, with no lock', () => {
      playDraw();
      scrollTo(1400);
      hero.detach();
      attach();
      expect(locked()).toBe(false);
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.7), 12);
    });

    it('rewind(): the first state again, page locked, runway kept, replays only once armed, and scrubs again afterwards', () => {
      const rewinds: number[] = [];
      let starts = 0;
      let layouts = 0;
      hero.onRewind(() => rewinds.push(hero.epoch));
      hero.onStart(() => starts++);
      playDraw();
      hero.onLayout(() => layouts++);
      scrollTo(RUNWAY + 50);
      expect(hero.done).toBe(true);
      expect(locked()).toBe(false);

      win.scrollY = 0; // the footer zoom puts the page at the top first
      expect(hero.rewind()).toBe(true);
      expect(hero.phase).toBe('idle');
      expect(hero.progress).toBe(0);
      expect(hero.epoch).toBe(1);
      expect(rewinds).toEqual([1]);
      expect(locked()).toBe(true);
      expect(els.wrapper.dataset.pin).toBe('on');
      expect(layouts).toBe(0); // the runway never went away, so nothing below has moved
      frames(1000);
      expect(hero.phase).toBe('idle'); // the zoom overlay is still up: it does not play unseen

      hero.arm();
      frame();
      expect(hero.phase).toBe('running');
      expect(starts).toBe(2);
      while (!hero.drawn) frame();
      settleHandOff();
      expect(locked()).toBe(false);
      scrollTo(RUNWAY / 2);
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.5), 12); // the lock of the first run is gone: the replay scrubs both ways again
      scrollTo(RUNWAY);
      expect(hero.done).toBe(true);
      scrollTo(RUNWAY / 2);
      expect(hero.progress).toBe(1); // ...and locks again at its own end
    });

    it('rewind() does nothing when the intro was skipped (no WebGL / reduced motion)', () => {
      attach();
      hero.skip();
      expect(hero.rewind()).toBe(false);
      expect(locked()).toBe(false);
    });

    it('rewind() after a skip that had collapsed the runway is refused, so the runway never comes back unasked', () => {
      attach();
      hero.skip();
      hero.rewind();
      expect(els.wrapper.dataset.pin).toBe('off');
    });
  });

  describe('the watchdog', () => {
    it('if the draw can never finish (a device too slow for the capped clock), the page is given back at the draw\'s end pose and the second half stays with the scroll', () => {
      attach();
      hero.arm();
      // 2 fps: the clock advances at most maxFrameMs per frame, so the draw cannot reach its end before lockMaxMs of wall time
      const seconds = HERO_DRAW.lockMaxMs / 1000;
      for (let s = 0; s < seconds - 1; s++) {
        now += 1000;
        frame(500);
        frame(500);
        win.fireIntervals(1);
      }
      expect(locked()).toBe(true);
      expect(hero.drawn).toBe(false);
      now += 1000;
      frame(500);
      win.fireIntervals(1); // the watchdog fires: the draw is cut, the intro is not
      expect(locked()).toBe(false);
      expect(hero.drawn).toBe(true);
      expect(hero.phase).toBe('scrub');
      expect(hero.progress).toBe(HERO_DRAW.end); // not 1: the watchdog never finishes the scroll-driven half
      expect(hero.done).toBe(false);
      expect(els.wrapper.dataset.pin).toBe('on'); // the runway is still needed: the scrub belongs to the scroll
      scrollTo(RUNWAY / 2);
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.5), 12);
      expect(hero.done).toBe(false);
      frames(10_000); // and nobody scrolling still changes nothing
      expect(hero.progress).toBeCloseTo(progressAtScrub(0.5), 12);
      expect(hero.done).toBe(false);
    });

    it('does not count time while the tab is hidden', () => {
      attach();
      doc.visibilityState = 'hidden';
      win.fireIntervals(HERO_DRAW.lockMaxMs / 1000 + 10);
      expect(locked()).toBe(true);
      expect(hero.drawn).toBe(false);
    });

    it('is gone once the draw is over: a scrub that lasts as long as it likes can never trip it', () => {
      playDraw();
      expect(win.liveIntervals).toBe(0);
      win.fireIntervals(HERO_DRAW.lockMaxMs / 1000 + 10);
      expect(hero.phase).toBe('scrub');
      expect(els.wrapper.dataset.pin).toBe('on');
    });
  });
});
