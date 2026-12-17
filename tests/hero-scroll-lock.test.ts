import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeroScrollLock, SCROLL_LOCK_CLASS } from '@/lib/heroScrollLock';
import { FakeWindow, fakeDocument } from './stubs/fake-dom';

/**
 * The scroll lock must stop every route to scrolling while the hero intro plays, and leave nothing behind when it releases.
 * No browser here: a minimal window/document is faked, which is enough because the lock only uses addEventListener, scrollY,
 * scrollTo and the root element's classList.
 */

function fakeLenis(stopped = false) {
  const l = {
    isStopped: stopped,
    stops: 0,
    starts: 0,
    scrolls: [] as number[],
    stop() {
      l.isStopped = true;
      l.stops++;
    },
    start() {
      l.isStopped = false;
      l.starts++;
    },
    scrollTo(y: number) {
      l.scrolls.push(y);
    },
  };
  return l;
}

/** A focused control that uses the keyboard itself, as `target.closest(...)` answers it. */
const control = { isContentEditable: false, closest: () => ({}) };
const plainPage = { isContentEditable: false, closest: () => null };

describe('HeroScrollLock', () => {
  let win: FakeWindow;
  let doc: ReturnType<typeof fakeDocument>;
  let lenis: ReturnType<typeof fakeLenis> | null;
  let limit: number;
  let lock: HeroScrollLock;

  beforeEach(() => {
    win = new FakeWindow();
    doc = fakeDocument();
    lenis = null;
    limit = 0;
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    lock = new HeroScrollLock({ limitY: () => limit, lenis: () => lenis as never });
  });
  afterEach(() => {
    lock.release();
    vi.unstubAllGlobals();
  });

  it('engages and releases cleanly: class, every listener, idempotent both ways', () => {
    lock.engage();
    lock.engage();
    expect(lock.engaged).toBe(true);
    expect(doc.classes.has(SCROLL_LOCK_CLASS)).toBe(true);
    expect(win.count('wheel')).toBe(1);
    expect(win.count('touchmove')).toBe(1);
    expect(win.count('keydown')).toBe(1);
    expect(win.count('scroll')).toBe(1);

    lock.release();
    lock.release();
    expect(lock.engaged).toBe(false);
    expect(doc.classes.has(SCROLL_LOCK_CLASS)).toBe(false);
    expect(win.count()).toBe(0); // nothing outlives the lock
  });

  it('swallows wheel scrolling, but not ctrl+wheel (zoom)', () => {
    lock.engage();
    const down = win.dispatch('wheel', { deltaY: 120 });
    expect(down.defaultPrevented).toBe(true);
    expect(down.stopped).toBe(true); // Lenis (a later listener) never hears it
    const zoom = win.dispatch('wheel', { deltaY: 120, ctrlKey: true });
    expect(zoom.defaultPrevented).toBe(false);
  });

  it('swallows one-finger touch drags, but not two-finger pinch', () => {
    lock.engage();
    expect(win.dispatch('touchmove', { touches: [{}] }).defaultPrevented).toBe(true);
    expect(win.dispatch('touchmove', { touches: [{}, {}] }).defaultPrevented).toBe(false);
  });

  it('swallows the downward scroll keys on the page', () => {
    lock.engage();
    for (const key of ['ArrowDown', 'PageDown', 'End', ' ']) {
      expect(win.dispatch('keydown', { key, target: plainPage }).defaultPrevented).toBe(true);
    }
  });

  it('leaves alone what is not a downward page scroll', () => {
    lock.engage();
    expect(win.dispatch('keydown', { key: ' ', shiftKey: true, target: plainPage }).defaultPrevented).toBe(false); // shift+space = up
    expect(win.dispatch('keydown', { key: 'ArrowUp', target: plainPage }).defaultPrevented).toBe(false);
    expect(win.dispatch('keydown', { key: 'Tab', target: plainPage }).defaultPrevented).toBe(false);
    expect(win.dispatch('keydown', { key: 'ArrowDown', ctrlKey: true, target: plainPage }).defaultPrevented).toBe(false);
  });

  it('lets a focused control keep Space / the arrows (a button must still be pressable)', () => {
    lock.engage();
    expect(win.dispatch('keydown', { key: ' ', target: control }).defaultPrevented).toBe(false);
    expect(win.dispatch('keydown', { key: 'ArrowDown', target: control }).defaultPrevented).toBe(false);
  });

  it('puts the page straight back after a programmatic jump (scrollTo, scrollIntoView, #hash, focus)', () => {
    lock.engage();
    win.scrollY = 1800;
    win.dispatch('scroll');
    expect(win.scrollY).toBe(0);
    expect(win.scrollToCalls.length).toBe(1);

    win.scrollY = 0.3; // sub-pixel noise is not a jump
    win.dispatch('scroll');
    expect(win.scrollToCalls.length).toBe(1);
  });

  it('engaging while the page is already below the limit pulls it back at once', () => {
    win.scrollY = 900;
    lock.engage();
    expect(win.scrollY).toBe(0);
  });

  it('respects a non-zero limit and never drags the page down toward it', () => {
    limit = 300;
    lock.engage();
    win.scrollY = 120; // above the limit: free
    win.dispatch('scroll');
    expect(win.scrollY).toBe(120);
    win.scrollY = 700;
    win.dispatch('scroll');
    expect(win.scrollY).toBe(300);
  });

  it('keeps Lenis stopped, re-stops it if someone restarts it, and restarts it only if it stopped it', () => {
    lenis = fakeLenis(false);
    lock.engage();
    expect(lenis.isStopped).toBe(true);
    lenis.start(); // e.g. the footer zoom or a dialog closing
    lock.tick();
    expect(lenis.isStopped).toBe(true);
    lock.release();
    expect(lenis.isStopped).toBe(false); // handed back
  });

  it('does not restart a Lenis that something else had already stopped', () => {
    lenis = fakeLenis(true);
    lock.engage();
    lock.release();
    expect(lenis.stops).toBe(0);
    expect(lenis.starts).toBe(0);
    expect(lenis.isStopped).toBe(true);
  });

  it('syncs Lenis when it has to clamp, so Lenis does not scroll the page back down', () => {
    lenis = fakeLenis(false);
    lock.engage();
    win.scrollY = 500;
    win.dispatch('scroll');
    expect(lenis.scrolls).toEqual([0]);
  });

  it('after release, nothing intercepts input and nothing clamps', () => {
    lock.engage();
    lock.release();
    win.scrollY = 1200;
    win.dispatch('scroll');
    expect(win.scrollY).toBe(1200);
    expect(win.dispatch('wheel', { deltaY: 100 }).defaultPrevented).toBe(false);
    expect(win.dispatch('keydown', { key: 'PageDown', target: plainPage }).defaultPrevented).toBe(false);
  });
});
