import type Lenis from 'lenis';

/**
 * Holds the page at the top of the hero while the DRAW half of its intro plays, and gives it back cleanly afterwards. (The scroll-driven
 * second half runs with the lock released: the page scrolls natively through the pinned runway, see lib/heroIntro.ts.)
 *
 * "Locked" means the document cannot move below `limitY()` (the top of the hero) by ANY route, so the lock does not depend on
 * any one mechanism being the only thing that touches scroll:
 *
 *  1. CSS      `html.hero-scroll-locked` (components/heroIntro.css): overflow hidden + `touch-action: pinch-zoom`. Stops native wheel,
 *              touch pan, scrollbar drag, and the browser's own Space / PageDown / End / arrow scrolling. Pinch zoom stays available.
 *  2. Events   capture-phase wheel / touchmove / keydown handlers on window. They run before Lenis' own listeners (and before any
 *              component's), so Lenis never sees the gesture, and they cover engines that ignore (1) (iOS rubber-banding).
 *              Keys are only swallowed when the focused element does not itself use them (a button keeps Space, a field keeps
 *              its arrows).
 *  3. Lenis    stopped while locked, and re-stopped every frame, because other code (the footer zoom, the confirm dialog) calls
 *              lenis.start() on its own schedule.
 *  4. Clamp    on every scroll event and every frame: if the document is below the limit for ANY reason (scrollTo, scrollIntoView,
 *              a #hash jump, focus() on an element below the fold, scroll restoration, a Lenis glide that was already running),
 *              it is put straight back, synchronously, before paint.
 *
 * `release()` removes every listener, the class, and restarts Lenis only if this lock was the one that stopped it. It is idempotent
 * and is also what a detach / unmount calls, so nothing outlives the hero.
 *
 * It never decides WHEN to lock or release; heroIntro.ts does (locked from the moment the hero mounts until the draw is complete).
 */

export const SCROLL_LOCK_CLASS = 'hero-scroll-locked';

/** Keys that scroll the page downward. (Shift+Space scrolls up and is left alone; so are the up keys: the page is already at the top.) */
const DOWN_KEYS = new Set(['ArrowDown', 'PageDown', 'End', ' ', 'Spacebar']);

export interface ScrollLockHost {
  /** The furthest document Y the page may be scrolled to while locked (the top of the hero). */
  limitY(): number;
  /** The page's Lenis instance, if there is one right now. */
  lenis(): Lenis | null;
}

/** Elements that use Space / the arrow keys themselves, so those keys must reach them. */
function usesKeyboard(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  if (el.isContentEditable) return true;
  return !!el.closest('input, textarea, select, button, summary, a[href], [role="button"], [role="slider"], [contenteditable=""], [contenteditable="true"]');
}

export class HeroScrollLock {
  private active = false;
  private stoppedLenis = false;
  /** performance.now() of the last wheel / touch / key input the lock swallowed (-Infinity: none). heroIntro.ts hands the page over only once this is quiet. */
  lastInputAt = -Infinity;

  constructor(private host: ScrollLockHost) {}

  get engaged() {
    return this.active;
  }

  engage() {
    if (this.active || typeof window === 'undefined') return;
    this.active = true;
    document.documentElement.classList.add(SCROLL_LOCK_CLASS);
    window.addEventListener('wheel', this.onWheel, { capture: true, passive: false });
    window.addEventListener('touchmove', this.onTouchMove, { capture: true, passive: false });
    window.addEventListener('keydown', this.onKeyDown, { capture: true });
    window.addEventListener('scroll', this.onScroll, { passive: true });
    this.tick();
  }

  release() {
    if (!this.active) return;
    this.active = false;
    window.removeEventListener('wheel', this.onWheel, { capture: true });
    window.removeEventListener('touchmove', this.onTouchMove, { capture: true });
    window.removeEventListener('keydown', this.onKeyDown, { capture: true });
    window.removeEventListener('scroll', this.onScroll);
    document.documentElement.classList.remove(SCROLL_LOCK_CLASS);
    if (this.stoppedLenis) {
      this.stoppedLenis = false;
      this.host.lenis()?.start();
    }
  }

  /** Once per frame while locked: keep Lenis stopped (someone else may have started it) and the page at the limit. */
  tick() {
    if (!this.active) return;
    const lenis = this.host.lenis();
    if (lenis && !lenis.isStopped) {
      lenis.stop();
      this.stoppedLenis = true;
    }
    this.clamp();
  }

  /** Put the document back at the limit if anything moved it below. Synchronous; also keeps Lenis' own position in step. */
  clamp() {
    const limit = Math.max(0, this.host.limitY());
    if (window.scrollY <= limit + 0.5) return;
    const lenis = this.host.lenis();
    if (lenis) lenis.scrollTo(limit, { immediate: true, force: true });
    if (Math.abs(window.scrollY - limit) > 0.5) window.scrollTo({ top: limit, left: 0, behavior: 'instant' });
  }

  private onScroll = () => this.clamp();

  private onWheel = (e: WheelEvent) => {
    if (e.ctrlKey) return; // trackpad pinch / ctrl+wheel is zoom, not scroll
    this.lastInputAt = performance.now();
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  private onTouchMove = (e: TouchEvent) => {
    if (e.touches && e.touches.length > 1) return; // two fingers = pinch zoom
    this.lastInputAt = performance.now();
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!DOWN_KEYS.has(e.key)) return;
    if ((e.key === ' ' || e.key === 'Spacebar') && e.shiftKey) return;
    if (usesKeyboard(e.target)) return;
    this.lastInputAt = performance.now();
    e.preventDefault(); // not stopPropagation: other keydown listeners (the Konami code) still hear the key
  };
}
