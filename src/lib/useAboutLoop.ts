'use client';
import { useEffect, type RefObject } from 'react';

/**
 * Drives the About line-art loop (components/AboutLoop.tsx; every look and the frame cuts themselves are CSS, in components/aboutLoop.css).
 * This hook only flips two attributes on the loop's box:
 *
 *   data-state  "pending" (markup default: held back, un-risen) -> "in" (it has scrolled into view: rises into place, once)
 *   data-run    "false" (markup default: the cuts are paused on frame 1) -> "true" while any of it is on screen, "false" when it
 *               leaves, so nothing animates off screen and the loop always begins on frame 1 when first revealed
 *
 * Reduced motion (or no IntersectionObserver) skips straight to "in" and never runs: the art rests on frame 1.
 * The loop is a pure CSS clock, so there is no timer here to drift, leak or double up under React strict mode.
 */
export function useAboutLoop(box: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = box.current;
    if (!el) return;

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
      el.dataset.state = 'in';
      return;
    }

    // Revealed once the art is mostly on screen (so the rise is seen); after that it only tracks whether any of it is visible.
    let revealed = el.dataset.state === 'in';
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1];
        if (!revealed) {
          if (!e.isIntersecting || e.intersectionRatio < 0.35) return;
          revealed = true;
          el.dataset.state = 'in';
          el.dataset.run = 'true';
          return;
        }
        el.dataset.run = e.isIntersecting ? 'true' : 'false';
      },
      { threshold: [0, 0.35] },
    );
    io.observe(el);

    return () => io.disconnect();
  }, [box]);
}
