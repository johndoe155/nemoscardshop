'use client';
import { useEffect, type RefObject } from 'react';

/**
 * The About signature (components/ui/HeroSignature.tsx, placement="about") is written once, when it has scrolled fully into view.
 *
 * It starts un-signed (data-state="pending": hidden by the CSS defaults). An IntersectionObserver with threshold 1.0 waits until
 * the whole mark is on screen, then flips it to "play" (the stroke animation in components/aboutSignature.css) and disconnects,
 * so scrolling away and back never replays it. When the last keyframe ends it settles to "rest", the finished look.
 * Reduced motion (or no IntersectionObserver) skips straight to "rest".
 *
 * Hook: [data-about-sign] inside `scope`. The hero's own driver (lib/heroSignature.ts) only looks for [data-hero-sign].
 */
export function useAboutSignature(scope: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const mark = scope.current?.querySelector<HTMLElement>('[data-about-sign]');
    if (!mark) return;
    if (mark.dataset.state === 'rest') return;

    const rest = () => {
      mark.dataset.state = 'rest';
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
      rest();
      return;
    }

    // the dot is the last thing to land
    const onEnd = (e: AnimationEvent) => {
      if (e.animationName === 'about-sign-dot') rest();
    };
    mark.addEventListener('animationend', onEnd);

    const io = new IntersectionObserver(
      (entries) => {
        // isIntersecting is true for any overlap (including the first callback if the mark starts half on screen), so also
        // require it to be whole; 0.99 absorbs sub-pixel rounding at threshold 1.0.
        if (!entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.99)) return;
        io.disconnect();
        mark.dataset.state = 'play';
      },
      { threshold: 1.0 },
    );
    io.observe(mark);

    return () => {
      io.disconnect();
      mark.removeEventListener('animationend', onEnd);
    };
  }, [scope]);
}
