import { useLayoutEffect, type RefObject } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { cubicBezier } from './cubicBezier';
import { ABOUT_SEQUENCE } from '@/data/aboutSequence';

if (typeof window !== 'undefined') {
  gsap.registerPlugin(ScrollTrigger);
}

/**
 * About image: pin, shrink, release (markup in components/About.tsx, styles in components/aboutImagePin.css).
 *
 *   start   the image has fully entered the viewport and sits CLEAR px above its bottom edge. From here its centre is locked
 *           to the viewport (position: fixed at the rect it had at that scroll position, so the hand-off is pixel-exact).
 *   scrub   one ScrollTrigger ties progress 0..1 directly to scroll: the image scales down around its locked centre, over the
 *           text that keeps scrolling behind it, and steps through its eight frames (data/aboutSequence.ts). The first scroll
 *           delta past `start` already moves it: the scale curve has a live slope at 0 (see SHRINK_EASE), so there is no
 *           dead zone between parking and shrinking. Fully reversible; scrolling back up plays it backwards, frames included.
 *   end     the scroll position at which the bottom of the "Real Person. Real Slabs. No VC." block has cleared the top of the
 *           shrunken image by the dock's gap. Scaling stops, the lock is released, and the image is handed back to the
 *           document: offset by exactly the scrolled distance, it lands in the dock (a CSS-reserved box beneath the text) and
 *           scrolls away with the page.
 *
 * The sequence is a pure function of scroll progress, never of time: frame k owns the k/8 to (k+1)/8 slice of the run and
 * replaces frame k-1 with a hard cut at the boundary. There is no fade, no transition and no timer, so a frame is on
 * screen exactly while the scroll is inside its slice. Progress 0 is frame 1, progress 1 is frame 8, and the same
 * progress always shows the same frame, in either direction. Frames are stacked in one stage and cover-fitted, so
 * the box never changes when a frame swaps; only which one is visible does.
 *
 * The dock is the single source of truth for the end state: the stylesheet sizes it (size, scale, gap)
 * and this file reads its real geometry, so layout and timing cannot drift apart. Everything animated is transform + opacity.
 * The pin is position: fixed (not a counter-translate), so it stays rock steady on touch devices, where scrolling is native.
 *
 * Positions are functions, re-read on every ScrollTrigger refresh (window resize, fonts, layout changes above), and a
 * ResizeObserver refreshes this trigger alone when the column or the text block changes size.
 * Reduced motion: nothing is created; the image stays in the flow and the dock is hidden by the stylesheet.
 *
 * Dev only: `?aboutPin=debug` draws ScrollTrigger markers.
 */

/** Bottom clearance (px) at which the pin engages: the image is fully in view with this much air under it. */
const CLEAR = 56;
/** Only for an image taller than the viewport can show: it pins when its top reaches this inset (clears the fixed navbar). */
const TOP_SAFE = 96;

/**
 * The shrink's curve. The site's in-out (0.65, 0, 0.35, 1) starts flat, which under a 1:1 scrub reads as a dead zone: the
 * image sits still for the first stretch of scroll after it parks (0.2% of the shrink by 5% of the scroll). This curve starts
 * at slope 1 (the image tracks the scroll one-to-one from the first delta) and still arrives flat (slope 0 at 1), so the
 * shrink answers the very next scroll delta and settles into the dock softly.
 */
const SHRINK_EASE = cubicBezier(0.3, 0.3, 0.4, 1);
const SOFT_OUT = cubicBezier(0.22, 1, 0.36, 1);

/** Number of frames in the sequence (fixed by data/aboutSequence.ts). */
const FRAMES = ABOUT_SEQUENCE.length;

type PinState = 'idle' | 'pinned' | 'released';

export function useAboutImagePin(
  slotRef: RefObject<HTMLElement | null>,
  frameRef: RefObject<HTMLElement | null>,
  shadowRef: RefObject<HTMLElement | null>,
  dockRef: RefObject<HTMLElement | null>,
  statementRef: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    const slot = slotRef.current;
    const frame = frameRef.current;
    const shadow = shadowRef.current;
    const dock = dockRef.current;
    const statement = statementRef.current;
    if (!slot || !frame || !shadow || !dock || !statement) return;

    const debug = process.env.NODE_ENV !== 'production' && new URLSearchParams(window.location.search).get('aboutPin') === 'debug';
    const frames = Array.from(frame.querySelectorAll<HTMLImageElement>('.about-pin-media > img'));
    const mm = gsap.matchMedia();

    mm.add('(prefers-reduced-motion: no-preference)', () => {
      /** Live geometry, in document space. Reads layout only; the slot is never transformed, so this is the same in every state. */
      const measure = () => {
        const sy = window.scrollY;
        const vh = window.innerHeight;
        const sr = slot.getBoundingClientRect();
        const dr = dock.getBoundingClientRect();
        const gap = parseFloat(getComputedStyle(dock).marginTop) || 0;
        const scale = sr.width > 1 && dr.width > 1 ? dr.width / sr.width : 0.5; // uniform: the dock shares the slot's aspect ratio
        const h = sr.height;
        const docTop = sr.top + sy;

        // start: the image's bottom edge CLEAR above the viewport bottom (or, if it is too tall to fit, its top at TOP_SAFE)
        const start = Math.min(docTop + h - (vh - CLEAR), docTop - TOP_SAFE);
        // where the locked centre sits in the viewport
        const centre = docTop - start + h / 2;
        // end: text block bottom + gap = top of the shrunken image, with the centre still locked at `centre`
        const textBottom = statement.getBoundingClientRect().bottom + sy;
        const end = Math.max(start + 1, textBottom + gap + (h * scale) / 2 - centre);
        return { start, end, scale };
      };

      /** The fixed rect the image holds while pinned: exactly where its slot is at the moment of `start`. */
      const place = (self: ScrollTrigger) => {
        const r = slot.getBoundingClientRect();
        const s = frame.style;
        s.setProperty('--pin-top', `${r.top + window.scrollY - self.start}px`);
        s.setProperty('--pin-left', `${r.left}px`);
        s.setProperty('--pin-w', `${r.width}px`);
        s.setProperty('--pin-h', `${r.height}px`);
      };

      // Warm every frame now, so none is decoded for the first time mid-scroll (that is what would read as a flicker).
      for (const img of frames) img.decode?.().catch(() => {});

      /** Shows the one frame that owns scroll progress p (0..1): a hard cut, written only when the frame changes. */
      let shown = -1;
      const drawSequence = (p: number) => {
        const k = Math.min(FRAMES - 1, Math.floor(Math.min(1, Math.max(0, p)) * FRAMES)); // progress 1 stays on the last frame
        if (k === shown) return;
        shown = k;
        frames.forEach((img, i) => {
          img.style.opacity = i === k ? '1' : '0';
        });
        frame.dataset.seq = String(k + 1); // 1-based index of the visible frame (dev aid, e.g. for the inspector)
      };

      let state: PinState | null = null;
      const sync = (self: ScrollTrigger, force = false) => {
        const p = self.progress;
        const next: PinState = p <= 0 ? 'idle' : p >= 1 ? 'released' : 'pinned';
        if (!force && next === state) return;
        state = next;
        frame.dataset.pin = next;
        // released: the image rejoins the page offset by exactly the distance scrolled while pinned, so nothing jumps
        gsap.set(frame, { y: next === 'released' ? self.end - self.start : 0 });
      };

      const tl = gsap.timeline({ defaults: { overwrite: false } });
      tl.fromTo(frame, { scale: 1 }, { scale: () => measure().scale, ease: SHRINK_EASE, duration: 1 }, 0).fromTo(
        shadow,
        { opacity: 0 },
        { opacity: 1, ease: SOFT_OUT, duration: 0.4 }, // the lift reads early, then holds
        0,
      );

      const st = ScrollTrigger.create({
        trigger: slot,
        animation: tl,
        scrub: true, // Lenis already smooths the scroll; any extra catch-up lag here would only detach the image from it
        start: () => measure().start,
        end: () => measure().end,
        invalidateOnRefresh: true,
        markers: debug,
        onUpdate: (self) => {
          sync(self);
          drawSequence(self.progress);
        },
        onRefresh: (self) => {
          place(self);
          sync(self, true);
          drawSequence(self.progress);
        },
      });
      place(st);
      sync(st, true);
      drawSequence(st.progress);

      // Own-size changes (column width, font swap in the text block, anything above): refresh this trigger alone.
      let raf = 0;
      let seen = false;
      let disposed = false;
      const ro = new ResizeObserver(() => {
        if (!seen) {
          seen = true; // the initial observation
          return;
        }
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => st.refresh());
      });
      ro.observe(slot);
      ro.observe(statement);
      ro.observe(document.body);
      document.fonts?.ready.then(() => {
        if (!disposed) st.refresh();
      });

      return () => {
        disposed = true;
        cancelAnimationFrame(raf);
        ro.disconnect();
        st.kill();
        tl.kill();
        gsap.set([frame, shadow], { clearProps: 'all' });
        for (const img of frames) img.style.removeProperty('opacity'); // back to the stylesheet: frame 1 alone
        delete frame.dataset.pin;
        delete frame.dataset.seq;
        for (const v of ['--pin-top', '--pin-left', '--pin-w', '--pin-h']) frame.style.removeProperty(v);
      };
    });

    return () => mm.revert();
  }, [slotRef, frameRef, shadowRef, dockRef, statementRef]);
}
