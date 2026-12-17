'use client';
import { useLayoutEffect, type RefObject } from 'react';

/**
 * Sizes a display heading so its widest line spans `fill` of `box`'s width (capped at `maxPx`).
 *
 * Same idea as useFitText, for a heading of one or more lines: every line is an inline-block carrying `data-fit`
 * (and `data-indent`, its left offset in em). The lines are measured at a probe size and the heading is scaled linearly
 * (width is proportional to font-size), so the real font metrics decide, not an estimate. The stylesheet's container-query
 * size stands in until this runs.
 *
 * The heading gets `data-fitted` once the size is final (after the web fonts have loaded), and the entrance animation is
 * keyed off it, so nothing is seen at a provisional size. Re-fits when the box resizes or a font finishes loading.
 */
export function useFitHeadline(box: RefObject<HTMLElement | null>, heading: RefObject<HTMLElement | null>, fill = 0.985, maxPx = Infinity) {
  useLayoutEffect(() => {
    const b = box.current;
    const h = heading.current;
    if (!b || !h) return;
    const PROBE = 100;
    let lastW = -1;
    let raf = 0;
    let cancelled = false;

    const fit = (force = false) => {
      const avail = b.clientWidth;
      if (avail < 1 || (!force && avail === lastW)) return;
      lastW = avail;
      h.style.fontSize = `${PROBE}px`;
      let widest = 0;
      h.querySelectorAll<HTMLElement>('[data-fit]').forEach((line) => {
        widest = Math.max(widest, line.getBoundingClientRect().width + (parseFloat(line.dataset.indent ?? '0') || 0) * PROBE);
      });
      h.style.fontSize = widest < 1 ? '' : `${Math.min(maxPx, (PROBE * avail * fill) / widest).toFixed(2)}px`;
    };

    fit(true);
    const ro = new ResizeObserver(() => fit());
    ro.observe(b);
    const refit = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => fit(true));
    };
    const settle = () => {
      if (cancelled) return;
      fit(true);
      h.dataset.fitted = '';
    };
    if (document.fonts?.ready) void document.fonts.ready.then(settle);
    else settle();
    document.fonts?.addEventListener?.('loadingdone', refit);
    return () => {
      cancelled = true;
      ro.disconnect();
      cancelAnimationFrame(raf);
      document.fonts?.removeEventListener?.('loadingdone', refit);
    };
  }, [box, heading, fill, maxPx]);
}
