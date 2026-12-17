import gsap from 'gsap';
import { HERO_DRAW, HERO_PIN } from '@/components/canvas/hero/heroConfig';
import { getLenis } from './smoothScroll';
import { IntroCore, type IntroPhase } from './heroIntroCore';
import { HeroScrollLock } from './heroScrollLock';

/**
 * Hero intro controller. Owns the intro state (heroIntroCore.ts), the scroll lock (heroScrollLock.ts), the pinned runway and the
 * signals the rest of the hero reacts to.
 *
 * The intro has two halves with two drivers:
 *
 *  1. DRAW (strokes + crossfade, progress 0 .. HERO_DRAW.end). A single clock driven by gsap.ticker (not the R3F loop, so it still runs,
 *     and still releases the page, when WebGL is unavailable). While it plays the page cannot be scrolled (below the top of the hero)
 *     by any route: wheel, touch, keyboard, scrollbar, anchor links, scrollTo / scrollIntoView, Lenis. The page is released the frame
 *     the draw completes, or on skip(), or on detach(), or by the watchdog (which lands the draw on its end pose, never skips the
 *     intro: the scrub half stays with the scroll): it can never stay locked past HERO_DRAW.lockMaxMs.
 *
 *  2. SCRUB (cloud, mountain, disks, signature, progress HERO_DRAW.end .. 1). Scroll-driven and nothing else. The hero stage is
 *     `position: sticky` inside a wrapper HERO_PIN.runway viewport-heights taller than it, so the viewport stays framed on the hero
 *     while the page scrolls through that runway; each frame the scroll position is turned into a 0..1 scrub value and handed to the core.
 *     Progress is a pure function of scrollY: scrolling back replays the second half in reverse, and a fast flick lands on the right
 *     picture. Nothing is hijacked: after the draw the page scrolls natively (and through Lenis), exactly like any other section, and
 *     when the runway ends the stage is released and the hero scrolls away into the next section.
 *
 * Lifecycle:
 *   attach()   the hero mounted: measure, pin it (unless the intro does not apply) and lock the page (unless the draw is already over)
 *   arm()      the hero is on screen (the preloader has gone): the clock may start
 *   hold(k)    something the first frames need (the stroke canvas, the scene textures) is not ready yet: the clock waits
 *   release(k) ...and now it is. The clock starts once armed and nothing is held (or after HERO_DRAW.holdTimeoutMs)
 *   start      listeners (onStart) hear it: the title entrance and the clock begin in the same frame
 *   drawn      the draw is complete (progress exactly HERO_DRAW.end); the page is released; complete() waiters resolve
 *   done       progress is exactly 1 (the end of the runway). Locked: scrolling back up does not take it back to the scrub.
 *
 * DOM contract (see Hero.tsx / heroIntro.css):
 *   [data-hero]       wrapper; carries data-intro="idle" | "running" | "scrub" | "done" and data-pin="on" | "off". Existing code
 *                     (heroGate, CanvasRoot) measures it. With data-pin="on" it is taller than the stage by the runway.
 *   .hero-pin__stage  the part that stays framed in the viewport while the runway scrolls by
 *   [data-hero-vp]    optional, a 100svh probe: the viewport height the pin is laid out against (stable under a phone's URL bar)
 */
export interface HeroIntroState {
  progress: number;
  /** Progress is exactly 1 (end of the runway, or skipped). Locked once reached: it stays until the hero unmounts or the intro is rewound. */
  done: boolean;
  /** The draw half is complete: the strokes are gone, the page is free, the scroll drives the rest. */
  drawn: boolean;
  /**
   * 0..1 over the first viewport of scroll AFTER the pinned runway has ended, i.e. once the hero actually starts leaving (0 before
   * that). Drives post-intro parallax.
   */
  away: number;
}
type Listener = (s: HeroIntroState) => void;

interface Els {
  wrapper: HTMLElement;
  stage: HTMLElement;
  /** A 100svh-tall probe, if the markup has one; window.innerHeight otherwise. */
  viewport?: HTMLElement | null;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class HeroIntroController {
  private core = new IntroCore();
  private els: Els | null = null;
  /**
   * Document-space geometry, in px:
   *  startY   top of the hero (where the page is held during the draw)
   *  pinY     scroll position at which the stage is stuck to the viewport and the runway starts (startY, or later when the stage is
   *           taller than the viewport and has to scroll up to its own bottom edge first)
   *  runway   length of the pinned range (0 when the hero is not pinned)
   *  endY     bottom of the wrapper: the hero is entirely off screen from here
   */
  private geo = { startY: 0, stageH: 0, pinY: 0, runway: 0, endY: Infinity };
  private listeners = new Set<Listener>();
  private startListeners = new Set<() => void>();
  private rewindListeners = new Set<() => void>();
  private layoutListeners = new Set<() => void>();
  private waiters: Array<() => void> = [];
  private ro: ResizeObserver | null = null;
  private lastEmit = { progress: -1, done: false, drawn: false, away: -1 };
  private lock = new HeroScrollLock({ limitY: () => this.geo.startY, lenis: () => getLenis() });
  /** The hero is on screen: the clock may start (once nothing is held). */
  private revealed = false;
  private revealedAt = 0;
  private holds = new Set<string>();
  private watchdog = 0;
  private lockedMs = 0;
  /**
   * The intro cannot play on this device (reduced motion, no WebGL, a failure): skip() was called. Unlike a deep-link skip (/#forge:
   * the draw has nothing to play over on that visit, but the footer loop can still replay it), this is for good.
   */
  private noIntro = false;
  /** rewind() has been called and arm() has not yet: the footer zoom is still up and the replay's clock has not started. */
  private replaying = false;
  /** performance.now() at which the draw completed while the lock was still held for the hand-off (0: not waiting). */
  private drawnAt = 0;
  /** Counts rewinds. Things that keep damped state of their own (the scene's parallax) compare it to know the hero started over. */
  epoch = 0;

  get progress() {
    return this.core.progress;
  }
  get done() {
    return this.core.done;
  }
  /** The draw half is complete (the page is free, the scroll drives the rest). */
  get drawn() {
    return this.core.drawn;
  }
  get phase(): IntroPhase {
    return this.core.phase;
  }
  getState(): HeroIntroState {
    return { progress: this.core.progress, done: this.core.done, drawn: this.core.drawn, away: this.awayScroll() };
  }

  private awayScroll() {
    if (!this.core.done || typeof window === 'undefined') return 0;
    const y = window.scrollY - (this.geo.pinY + this.geo.runway);
    return clamp01(y / (window.innerHeight || 1));
  }

  /** True while any part of the hero can still be on screen (the pinned runway included). The fixed canvas stops drawing once this is false. */
  inView() {
    return typeof window === 'undefined' || window.scrollY < this.geo.endY;
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** Called when the clock starts (and again after every rewind + start): whatever should begin together with the intro. */
  onStart(fn: () => void) {
    this.startListeners.add(fn);
    return () => {
      this.startListeners.delete(fn);
    };
  }

  /** Called after every rewind(), the core already reset: whatever tore itself down once the draw finished (the stroke canvas) starts again. */
  onRewind(fn: () => void) {
    this.rewindListeners.add(fn);
    return () => {
      this.rewindListeners.delete(fn);
    };
  }

  /**
   * Called when the pinned runway appears or disappears after the hero has mounted (a late skip(), a rewind()): the document got
   * longer or shorter, so everything below that measured its position (ScrollTriggers) should measure again.
   */
  onLayout(fn: () => void) {
    this.layoutListeners.add(fn);
    return () => {
      this.layoutListeners.delete(fn);
    };
  }

  attach(els: Els) {
    this.detach();
    this.els = els;
    this.measure();

    // The draw only plays for a visitor who lands on the top of the home page. A deep link (/#forge) has nothing to play it over: show
    // the finished hero (no pin, no lock). A page restored part-way down (a reload mid-runway) skips the draw but keeps the pin, so
    // the scroll position it was restored to keeps meaning the same thing and the scrub simply carries on from there.
    if (this.core.phase === 'idle' && !this.revealed && typeof window !== 'undefined') {
      if (window.location.hash) this.core.skip();
      else if (window.scrollY > this.geo.startY + 2) this.core.skipDraw();
    }

    this.syncPin(false);
    els.wrapper.dataset.intro = this.core.phase;
    this.ro = new ResizeObserver(() => this.measure());
    this.ro.observe(els.wrapper);
    this.ro.observe(els.stage);
    if (els.viewport) this.ro.observe(els.viewport);
    gsap.ticker.add(this.tick);
    if (!this.core.drawn) this.engageLock();
    this.tick(0, 0); // publish the current state; no time passes
  }

  /** The hero unmounted (or is about to remount): nothing of the intro's machinery may outlive it, and nobody may wait on it forever. */
  detach() {
    gsap.ticker.remove(this.tick);
    this.ro?.disconnect();
    this.ro = null;
    this.replaying = false;
    this.core.unlock(); // the completion lock belongs to this mount: the next one reads the scroll position afresh
    this.disengageLock();
    this.els = null;
    this.flushWaiters();
  }

  /**
   * The hero is now visible (the preloader has gone): the intro clock may start, as soon as everything its first frames need is ready.
   * Until then the hero stays on its near-black start state and the page stays locked.
   */
  arm() {
    if (this.revealed) return;
    this.revealed = true;
    this.revealedAt = performance.now();
    if (this.replaying) {
      // The footer zoom is over. Everything that counted time or input while it was up (the watchdog, the hand-off quiet period
      // that the zoom's own wheel input fed) starts over, so the replay is timed exactly like a first load.
      this.replaying = false;
      this.lockedMs = 0;
      this.drawnAt = 0;
      this.lock.lastInputAt = -Infinity;
    }
    this.maybeStart();
  }

  /** Something the first frames need is not ready yet. Idempotent per key. Always pair with release(key). */
  hold(key: string) {
    if (this.core.phase === 'idle') this.holds.add(key);
  }

  release(key: string) {
    if (!this.holds.delete(key)) return;
    this.maybeStart();
  }

  /** Reduced motion / no WebGL / a failure: the finished hero, no lock, no scrub. Safe to call before or after attach, and more than once. */
  skip() {
    this.noIntro = true;
    this.core.skip();
    this.syncPin(true);
    this.afterChange();
  }

  /**
   * Put the hero back to its first, un-drawn state: the intro is rewound, the page is locked again, and the clock starts when
   * arm() is called (the footer's NEMO'S zoom does that once its overlay is gone, so the replay is seen, not played behind it).
   * Called with the page already at the top. Returns false, and changes nothing, when there is no intro to replay (reduced motion /
   * no WebGL): the hero is then just the finished hero.
   */
  rewind(): boolean {
    const e = this.els;
    // Refused only when the intro cannot play at all (skip()). A deep-link visit (/#forge) is skipped in attach() without that flag: the
    // visitor never saw the intro, and the footer loop must still replay it from its first state, not show the settled hero.
    if (!e || this.noIntro) return false;
    this.core.rewind();
    this.replaying = true;
    this.revealed = false;
    this.holds.clear();
    this.epoch++;
    e.wrapper.dataset.intro = this.core.phase;
    this.syncPin(true);
    this.measure();
    this.lastEmit = { progress: -1, done: false, drawn: false, away: -1 }; // the next tick tells every listener, whatever it last heard
    this.engageLock();
    this.rewindListeners.forEach((fn) => fn());
    this.tick(0, 0); // publish the current state; no time passes
    return true;
  }

  /**
   * Resolves once the DRAW is complete and the page is free to scroll. If it is still playing it is fast-forwarded first (in order,
   * over HERO_DRAW.fastForwardMs), so a CTA that scrolls past the hero never waits the full length and never cuts the scene mid-reveal.
   * The scrub half is not waited for: it belongs to the scroll, so the glide to the CTA's target scrubs it on the way. Resolves at once
   * if there is nothing to wait for.
   */
  complete(): Promise<void> {
    if ((this.core.drawn && !this.lock.engaged) || !this.els) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      if (this.core.force()) this.notifyStart();
    });
  }

  private maybeStart() {
    if (this.core.phase !== 'idle' || !this.revealed || !this.els) return;
    if (this.holds.size > 0) {
      if (performance.now() - this.revealedAt < HERO_DRAW.holdTimeoutMs) return;
      console.warn('[hero] starting the intro without:', Array.from(this.holds).join(', '));
      this.holds.clear();
    }
    if (this.core.start()) this.notifyStart();
  }

  private notifyStart() {
    if (this.els) this.els.wrapper.dataset.intro = this.core.phase;
    this.startListeners.forEach((fn) => fn());
  }

  /**
   * Pin the hero (the runway exists) while there is an intro to scrub; unpin it when the intro does not apply (skipped), so a hero that
   * is just "the finished hero" has no dead scroll range behind it. A skip that arrives while the visitor is already inside the runway
   * leaves it in place instead: taking it away would drag the whole page under them.
   */
  private syncPin(notify: boolean) {
    const e = this.els;
    if (!e) return;
    const want = !this.core.skipped;
    const on = e.wrapper.dataset.pin === 'on';
    if (want === on) return;
    if (!want && typeof window !== 'undefined' && window.scrollY > this.geo.pinY + 2) return;
    e.wrapper.dataset.pin = want ? 'on' : 'off';
    if (want) e.wrapper.style.setProperty('--hero-runway', `${HERO_PIN.runway * 100}svh`);
    else e.wrapper.style.removeProperty('--hero-runway');
    this.measure();
    if (notify) this.layoutListeners.forEach((fn) => fn());
  }

  private measure() {
    const e = this.els;
    if (!e) return;
    const stageH = e.stage.offsetHeight;
    const pinned = e.wrapper.dataset.pin === 'on';
    const view = e.viewport?.offsetHeight || window.innerHeight || stageH;
    // The sticky offset (heroIntro.css) pins a stage taller than the viewport by its bottom edge. The wrapper's top margin (same file) is
    // derived from this variable and moves the stage there from scroll 0, so write it BEFORE reading the wrapper's position below.
    e.wrapper.style.setProperty('--hero-stage-h', `${stageH}px`);
    const top = e.wrapper.getBoundingClientRect().top + window.scrollY;
    this.geo = {
      startY: top,
      stageH,
      pinY: pinned ? top + Math.max(0, stageH - view) : top,
      runway: pinned ? Math.max(0, e.wrapper.offsetHeight - stageH) : 0,
      endY: top + e.wrapper.offsetHeight,
    };
  }

  /** Scroll position -> scrub value, handed to the core. A pure function of scrollY and the measured geometry; nothing is smoothed or timed. */
  private syncScrub() {
    if (!this.core.drawn || this.core.skipped) return;
    const { pinY, runway } = this.geo;
    // No runway measured (the CSS is not there yet, the wrapper is hidden for a moment): hold the picture where it is. Never finish it:
    // the second half may only complete by being scrolled to its end.
    if (runway <= 1) return;
    this.core.setScrub((window.scrollY - pinY) / runway);
  }

  private engageLock() {
    this.lock.engage();
    this.lock.lastInputAt = -Infinity;
    this.drawnAt = 0;
    window.clearInterval(this.watchdog);
    this.lockedMs = 0;
    // Independent of the ticker and of the intro state: if anything below ever fails to finish the draw, the page is still given back.
    // Counts time the tab is visible, so a background tab that loads slowly is not "timed out" before anyone has seen the hero.
    this.watchdog = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (this.replaying) return; // the footer zoom is still up (it is scrubbed by hand, however long that takes): the clock has not started
      this.lockedMs += 1000;
      if (this.lockedMs >= HERO_DRAW.lockMaxMs && !this.core.drawn) {
        console.error('[hero] the intro did not finish in time: releasing the page');
        // Finish only the DRAW (land on its end pose and give the page back): never skip() the intro here. skip() would force the
        // scroll-driven second half to its end with no scroll at all, which is exactly what the second half must never do.
        this.core.finishDraw();
        this.disengageLock();
        this.afterChange();
      }
    }, 1000);
  }

  private disengageLock() {
    window.clearInterval(this.watchdog);
    this.watchdog = 0;
    this.lock.release();
  }

  private flushWaiters() {
    if (!this.waiters.length) return;
    const w = this.waiters;
    this.waiters = [];
    w.forEach((r) => r());
  }

  /** State changed outside the ticker (skip): do what the next tick would do. */
  private afterChange() {
    if (this.els) this.tick(0, 0);
    else this.flushWaiters();
  }

  private tick = (_time: number, deltaMs: number) => {
    const els = this.els;
    if (!els) return;

    if (!this.core.drawn) {
      this.maybeStart();
      this.core.step(deltaMs);
    }

    if (this.core.drawn) {
      // the draw is over: the page is handed over to the scroll once the visitor's input has gone quiet (at once when skipped or when
      // they were not touching it). Release BEFORE anything waiting on it runs. Until then the lock holds the page at the hand-off pose.
      if (this.watchdog || this.lock.engaged) {
        if (this.handOffReady()) this.disengageLock();
        else this.lock.tick();
      }
      if (!this.lock.engaged) this.syncScrub();
    } else {
      this.drawnAt = 0;
      this.lock.tick();
    }
    if (els.wrapper.dataset.intro !== this.core.phase) els.wrapper.dataset.intro = this.core.phase;

    const { progress, done, drawn } = this.core;
    const away = this.awayScroll();
    const last = this.lastEmit;
    if (progress !== last.progress || done !== last.done || drawn !== last.drawn || away !== last.away) {
      this.lastEmit = { progress, done, drawn, away };
      const s = { progress, done, drawn, away };
      this.listeners.forEach((fn) => fn(s));
    }
    if (drawn && !this.lock.engaged) this.flushWaiters();
  };

  /** The draw is complete: may the page be given to the scroll? Not while momentum from the draw is still arriving (see HERO_DRAW.handOffQuietMs). */
  private handOffReady(): boolean {
    if (this.core.skipped) return true;
    const now = performance.now();
    if (!this.drawnAt) this.drawnAt = now || 1;
    return now - this.lock.lastInputAt >= HERO_DRAW.handOffQuietMs || now - this.drawnAt >= HERO_DRAW.handOffMaxMs;
  }
}

export const heroIntro = new HeroIntroController();
