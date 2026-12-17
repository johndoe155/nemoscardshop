'use client';
import { useLayoutEffect, type RefObject } from 'react';
import { HERO_DRAW } from '@/components/canvas/hero/heroConfig';
import { heroIntro, type HeroIntroState } from './heroIntro';

/**
 * The four "Trusted by" disks of the hero: they drop out of the divider line above them and land in their resting slots.
 *
 * Driven directly by the hero intro's progress (lib/heroIntro.ts), nothing else: no other element, position or state takes part. In
 * this half of the intro that progress is the scroll position over the hero's pinned runway, so each disk's fall is a pure function of
 * how far the page has been scrolled: scrolling back up lifts them out again, and a fast flick lands on the right picture. Whenever
 * the progress is 1 the disks are simply at rest, and reduced motion / no WebGL gets them at rest at once.
 *
 * Only transform and opacity are written, so nothing here can move the layout. At rest every inline style is removed, which leaves the
 * markup exactly as authored.
 *
 * Hooks (data attributes in Hero.tsx):
 *   [data-hero-disk]   one per disk (the row passed to the hook is their positioned ancestor)
 */

/** Second-half progress (0..1) at which each disk starts to fall, and how long a fall takes. The last one lands just before the range ends. */
export const DISK_FALL_START = [0.4, 0.52, 0.64, 0.76] as const;
export const DISK_FALL_SPAN = 0.2;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

/**
 * Where a disk sits for a fall progress e (0..1): offset above its resting place as a share of the fall distance, plus its squash.
 * Gravity-in, a small damped rebound on landing.
 */
export function diskFall(e: number): { lift: number; sx: number; sy: number; opacity: number; grow: number } {
  const land = 0.72;
  if (e <= 0) return { lift: 1, sx: 1, sy: 1, opacity: 0, grow: 0.55 };
  if (e >= 1) return { lift: 0, sx: 1, sy: 1, opacity: 1, grow: 1 };
  const opacity = clamp01(e / 0.12);
  if (e < land) {
    const f = e / land;
    return { lift: 1 - f * f, sx: 1, sy: 1, opacity, grow: lerp(0.55, 1, easeOutCubic(f)) };
  }
  const r = (e - land) / (1 - land);
  const bump = Math.sin(Math.PI * clamp01(r));
  const squash = Math.sin(Math.PI * clamp01(r * 1.6)) * (1 - r);
  return { lift: 0.1 * bump * (1 - r), sx: 1 + 0.08 * squash, sy: 1 - 0.12 * squash, opacity: 1, grow: 1 };
}

/** Hero progress -> the second half of the intro (0..1). (Hero progress = DRAW_END * draw + (1 - DRAW_END) * scrub, see lib/heroIntroCore.ts.) */
export const scrubOf = (progress: number) => clamp01((progress - HERO_DRAW.end) / (1 - HERO_DRAW.end));

export function useHeroDisks(row: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const trust: HTMLElement | null = row.current;
    if (!trust) return;
    const disks: HTMLElement[] = Array.from(trust.querySelectorAll<HTMLElement>('[data-hero-disk]'));
    if (!disks.length) return;

    let dist = 40; // fall height: from the divider line down to a disk's centre, measured from layout (never from rects: disks carry transforms)
    let last: HeroIntroState = heroIntro.getState();
    let raf = 0;

    const rest = () => {
      disks.forEach((d) => {
        d.style.opacity = '';
        d.style.transform = '';
        d.style.willChange = '';
      });
    };

    const apply = (state: HeroIntroState) => {
      last = state;
      if (state.done || state.progress >= 1) {
        rest();
        return;
      }
      const scrub = scrubOf(state.progress);
      disks.forEach((d, i) => {
        const e = clamp01((scrub - DISK_FALL_START[Math.min(i, DISK_FALL_START.length - 1)]) / DISK_FALL_SPAN);
        if (e >= 1) {
          d.style.opacity = '';
          d.style.transform = '';
          d.style.willChange = '';
          return;
        }
        const s = diskFall(e);
        d.style.willChange = 'transform, opacity';
        d.style.opacity = s.opacity.toFixed(3);
        d.style.transform = `translate3d(0,${(-s.lift * dist).toFixed(2)}px,0) scale(${(s.grow * s.sx).toFixed(4)},${(s.grow * s.sy).toFixed(4)})`;
      });
    };

    const measure = () => {
      const d = disks[0];
      dist = Math.max(8, trust.clientTop + d.offsetTop + d.offsetHeight / 2 - 0.5);
      apply(last);
    };
    const scheduleMeasure = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };

    // first pass before paint: the disks start in their pre-drop state (or at rest, if the intro is already finished)
    dist = Math.max(8, trust.clientTop + disks[0].offsetTop + disks[0].offsetHeight / 2 - 0.5);
    apply(last);
    const off = heroIntro.subscribe(apply);
    const ro = new ResizeObserver(scheduleMeasure);
    ro.observe(trust);
    document.fonts?.ready.then(scheduleMeasure);

    return () => {
      off();
      ro.disconnect();
      cancelAnimationFrame(raf);
      rest();
    };
  }, [row]);
}
