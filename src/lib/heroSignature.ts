'use client';
import { useLayoutEffect, type RefObject } from 'react';
import { HERO_SIGNATURE } from '@/components/canvas/hero/heroConfig';
import { DISK_FALL_START, scrubOf } from './heroDisks';
import { heroIntro, type HeroIntroState } from './heroIntro';

/**
 * The hero signature (components/ui/HeroSignature.tsx) is signed in the closing stretch of the intro, with the last "Trusted by" disks.
 *
 * Driven by the hero intro's progress (lib/heroIntro.ts) and nothing else, exactly like lib/heroDisks.ts: in this half of the intro that
 * progress is the scroll position over the hero's pinned runway, so each frame of the mark is a pure function of how far the page has been
 * scrolled. It is written forwards and unwritten backwards, and whenever the progress is 1 it is simply at rest. Reduced motion / no WebGL
 * finish the intro at once, so they get the finished mark.
 *
 * The window is borrowed from the disks, not retuned: it opens when the third disk starts to fall (the first of the final two)
 * and closes at the end of the runway, which is where the last disk lands. No extra scrolling is added.
 *
 * Only custom properties are written (to the mark's own root, never an ancestor, so style recalc stays inside the mark) and the CSS in
 * components/heroSignature.css turns them into stroke-dashoffset / opacity / transform. At rest every inline style is removed and
 * `data-state="rest"` hands the finished look to CSS, which leaves the markup exactly as authored.
 *
 * Hooks (data attributes in Hero.tsx / HeroSignature.tsx):
 *   [data-hero-sign]   one per placement (phone slot, desktop column); only one is displayed at a time
 */

/** Scrub-half progress (0..1) window the signature's own clock is stretched over. */
const WINDOW_START = DISK_FALL_START[DISK_FALL_START.length - 2];
const WINDOW_END = 1;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const seg = ([a, b]: readonly [number, number], t: number) => clamp01((t - a) / (b - a));

export interface SignatureValues {
  /** 0..1 how much of each pen stroke is down */
  name: number;
  flourish: number;
  /** 0..1 the ink dot (opacity, and its scale from 0.4) */
  dot: number;
  /** 0..1 whole-mark fade-in */
  fade: number;
  /** 0..1 how far the whole mark has risen into place (1 = at rest) */
  rise: number;
}

/** Scrub-half progress -> eased value of every part of the signature. Pure; scrubbing backwards just replays it in reverse. */
export function resolveSignature(scrub: number): SignatureValues {
  const t = clamp01((scrub - WINDOW_START) / (WINDOW_END - WINDOW_START));
  const { ease, entrance } = HERO_SIGNATURE;
  return {
    name: ease.name(seg(HERO_SIGNATURE.name, t)),
    flourish: ease.flourish(seg(HERO_SIGNATURE.flourish, t)),
    dot: ease.dot(seg(HERO_SIGNATURE.dot, t)),
    fade: seg([0, entrance.fade], seg(entrance.span, t)),
    rise: ease.entrance(seg(entrance.span, t)),
  };
}

type Phase = 'pending' | 'scrub' | 'rest';
const VARS = ['--sig-name-o', '--sig-flourish-o', '--sig-dot', '--sig-dot-s', '--sig-a', '--sig-y', '--sig-name-v', '--sig-flourish-v'] as const;

export function useHeroSignature(scope: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const root = scope.current;
    if (!root) return;
    const marks = Array.from(root.querySelectorAll<HTMLElement>('[data-hero-sign]'));
    if (!marks.length) return;
    const svgs = marks.map((m) => m.querySelector<SVGSVGElement>('.hero-sign__svg'));

    let phase: Phase | null = null;
    let lastKey = '';

    /** pending = not signed yet (hidden by the CSS defaults) | scrub = being written | rest = finished, markup as authored */
    const enter = (next: Phase) => {
      if (next === phase) return;
      phase = next;
      lastKey = '';
      marks.forEach((m, i) => {
        m.dataset.state = next;
        if (next !== 'scrub') VARS.forEach((v) => m.style.removeProperty(v));
        const svg = svgs[i];
        if (svg) svg.style.willChange = next === 'scrub' ? 'transform, opacity' : '';
      });
    };

    const apply = (state: HeroIntroState) => {
      if (state.done || state.progress >= 1) {
        enter('rest');
        return;
      }
      const scrub = scrubOf(state.progress);
      if (scrub <= WINDOW_START) {
        enter('pending');
        return;
      }
      enter('scrub');
      const v = resolveSignature(scrub);
      const vals = [
        (1 - v.name).toFixed(4),
        (1 - v.flourish).toFixed(4),
        v.dot.toFixed(3),
        (0.4 + 0.6 * v.dot).toFixed(3),
        v.fade.toFixed(3),
        ((1 - v.rise) * HERO_SIGNATURE.entrance.lift).toFixed(2) + 'px',
        // A fully "undrawn" dashed path with round caps still paints a dot at its start (the zero-length dash that ends exactly on
        // the path's first point). Each pen stroke is therefore not painted at all until its own part of the timeline has begun.
        v.name > 0 ? 'visible' : 'hidden',
        v.flourish > 0 ? 'visible' : 'hidden',
      ];
      const key = vals.join('|');
      if (key === lastKey) return; // most frames (a resting scroll, the ends of the window) change nothing
      lastKey = key;
      marks.forEach((m) => VARS.forEach((name, i) => m.style.setProperty(name, vals[i])));
    };

    // first pass before paint: the mark starts un-signed (or finished, if the intro is already over)
    apply(heroIntro.getState());
    const off = heroIntro.subscribe(apply);
    return () => {
      off();
      enter('rest');
    };
  }, [scope]);
}
