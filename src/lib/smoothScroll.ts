import type Lenis from 'lenis';

/**
 * Shared handle on the page's Lenis instance (created in Providers.tsx), so any component can start a
 * smooth, eased scroll without owning the scroll engine. Falls back to the browser's native smooth scroll
 * when Lenis is not running (SSR, or before Providers has mounted).
 */
let instance: Lenis | null = null;

export function registerLenis(lenis: Lenis | null) {
  instance = lenis;
}

export function getLenis(): Lenis | null {
  return instance;
}

/** Slow in, long glide, slow out. No hard edge at either end, which is what reads as "buttery". */
const easeInOutQuart = (t: number) => (t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2);

/** Eased scroll to an absolute document Y. Duration grows with distance (1.4s to 2.8s). */
export function smoothScrollToY(y: number, onComplete?: () => void) {
  const distance = Math.abs(y - window.scrollY);
  const duration = Math.min(2.8, Math.max(1.4, 1.1 + distance / 1400));
  if (instance) {
    instance.scrollTo(y, { duration, easing: easeInOutQuart, force: true, onComplete: onComplete ? () => onComplete() : undefined });
    return;
  }
  window.scrollTo({ top: y, behavior: 'smooth' });
}

/** Document Y at which `el`'s top edge meets the top of the viewport (honours the element's `scroll-margin-top`). */
function topOf(el: HTMLElement) {
  const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
  return Math.max(0, el.getBoundingClientRect().top + window.scrollY - margin);
}

/**
 * Eased scroll that lands with the top edge of `el` exactly at the top of the viewport. Layout above the target can still
 * move while the glide runs (hero pin collapse, gallery re-layout), so once the glide ends the position is checked once
 * more and, if it is off by more than a pixel, nudged into place with a short follow-up (at most twice, so it cannot loop).
 */
export function smoothScrollToElement(el: HTMLElement) {
  let corrections = 2;
  const settle = () => {
    const y = topOf(el);
    if (corrections-- <= 0 || Math.abs(y - window.scrollY) <= 1 || !instance) return;
    instance.scrollTo(y, { duration: 0.35, easing: easeInOutQuart, force: true, onComplete: settle });
  };
  smoothScrollToY(topOf(el), settle);
}
