import { useLayoutEffect, type RefObject } from 'react';

/**
 * Sizes a single-line heading so its text spans `fill` of the width of `box`: as large as the line can be without wrapping or overflowing.
 * The stylesheet carries a container-query fallback (see .about-who in components/aboutHeadline.css) for the frames before this runs; this
 * replaces it with the font's real metrics: the text is measured at a probe size and scaled linearly (width is proportional to font-size).
 * Re-fits on every change of the box's width and whenever a web font finishes loading.
 */
export function useFitText(box: RefObject<HTMLElement | null>, text: RefObject<HTMLElement | null>, fill = 0.985) {
  useLayoutEffect(() => {
    const b = box.current;
    const t = text.current;
    if (!b || !t) return;
    const PROBE = 100;
    let lastW = -1;
    let raf = 0;

    const fit = (force = false) => {
      const avail = b.clientWidth;
      if (avail < 1 || (!force && avail === lastW)) return;
      lastW = avail;
      t.style.fontSize = `${PROBE}px`;
      const range = document.createRange();
      range.selectNodeContents(t);
      const w = range.getBoundingClientRect().width;
      t.style.fontSize = w < 1 ? '' : `${((PROBE * avail * fill) / w).toFixed(2)}px`;
    };

    fit(true);
    const ro = new ResizeObserver(() => fit());
    ro.observe(b);
    const refit = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => fit(true));
    };
    document.fonts?.ready.then(refit);
    document.fonts?.addEventListener?.('loadingdone', refit);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
      document.fonts?.removeEventListener?.('loadingdone', refit);
    };
  }, [box, text, fill]);
}
