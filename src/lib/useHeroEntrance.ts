'use client';
import { useEffect, type RefObject } from 'react';
import gsap from 'gsap';
import SplitType from 'split-type';
import { heroIntro } from './heroIntro';

/**
 * The hero's text entrance: the subtitle lines and the specs. (The headline slogan is static: it is plain markup, shown from the first frame.)
 *
 * It is one paused GSAP timeline that the intro clock starts (heroIntro.onStart), so it plays in front of the visitor, in the same
 * frame the strokes begin. It used to start when the component mounted, i.e. behind the preloader: by the time the curtain lifted
 * the entrance had already finished animating and its phase was simply never seen.
 *
 * Lifecycle (everything is undone by the effect's cleanup, including the DOM that SplitType rewrote):
 *  - splits the subtitle only after web fonts are ready, so the line breaks it bakes in are the real ones
 *  - re-splits when the container's WIDTH changes (rotate, resize), keeping the timeline's progress; height changes caused by the
 *    split itself cannot loop because only width is watched
 *  - if the draw is already over (reduced motion, no WebGL, deep link, skip, fast-forward, a page restored inside the scrub) the text is simply shown
 *  - a rewind (the footer zoom looping back) puts the text back to its hidden start state and the next start plays it again
 */
export function useHeroEntrance(scope: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = scope.current;
    if (!root) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let disposed = false;
    let descSplit: SplitType | null = null;
    let tl: gsap.core.Timeline | null = null;
    let raf = 0;
    let lastWidth = root.clientWidth;

    const teardown = () => {
      tl?.kill();
      tl = null;
      descSplit?.revert();
      descSplit = null;
    };

    const build = () => {
      const prev = tl ? tl.progress() : 0;
      teardown();

      const desc = root.querySelector<HTMLElement>('.hero-desc');
      descSplit = desc ? new SplitType(desc, { types: 'lines' }) : null;
      const specs = root.querySelectorAll('.hero-specs div');

      // fromTo with the default immediateRender: the start state is applied the moment the timeline is built, so nothing flashes
      tl = gsap.timeline({ paused: true });
      if (descSplit?.lines?.length) {
        tl.fromTo(descSplit.lines, { y: 20, opacity: 0 }, { y: 0, opacity: 1, duration: 0.8, stagger: 0.1, ease: 'power3.out' }, 1.2);
      }
      if (specs.length) {
        tl.fromTo(specs, { x: 20, opacity: 0 }, { x: 0, opacity: 1, duration: 0.6, stagger: 0.08, ease: 'power3.out' }, 1.5);
      }

      settle(prev);
    };

    /** Put the fresh timeline where the intro says it should be. */
    const settle = (resumeAt = 0) => {
      if (!tl) return;
      if (reduced || heroIntro.drawn) {
        tl.progress(1); // nothing to play over: the finished text
      } else if (heroIntro.phase === 'running') {
        tl.progress(resumeAt);
        if (resumeAt < 1) tl.play();
      } else {
        tl.progress(0); // idle: hidden, waiting for the clock
      }
    };

    const offStart = heroIntro.onStart(() => {
      if (tl && !reduced) tl.play(0);
    });
    const offRewind = heroIntro.onRewind(() => {
      tl?.pause(0);
    });
    const offState = heroIntro.subscribe((s) => {
      // skipped / fast-forwarded / failed while the entrance was still hidden or mid-way: show the finished text
      if (s.drawn && tl && tl.progress() < 1) tl.progress(1);
    });

    const onResize = () => {
      const w = root.clientWidth;
      if (Math.abs(w - lastWidth) < 1) return;
      lastWidth = w;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!disposed) build();
      });
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(root);

    const fonts = document.fonts?.ready ?? Promise.resolve();
    fonts.then(
      () => !disposed && build(),
      () => !disposed && build()
    );

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      offStart();
      offRewind();
      offState();
      teardown();
    };
  }, [scope]);
}
