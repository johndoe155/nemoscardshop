'use client';
import { useEffect, useRef, useState } from 'react';
import { heroIntro } from '@/lib/heroIntro';
import { HERO_ASSETS, type HeroSetName } from './hero/heroAssets';
import { HERO_DRAW } from './hero/heroConfig';
import { nextHeroSet } from './hero/heroLayout';
import { HeroStrokeEngine } from './hero/heroStrokes';
import { mediaUrl } from '@/lib/site/media';
import type { HeroContourSet } from './hero/heroStrokeTypes';

/** Contours are code-split per set: a phone never downloads the desktop paths (and vice versa). */
const CONTOURS: Record<HeroSetName, () => Promise<{ default: HeroContourSet }>> = {
  desktop: () => import('./hero/contours/desktop'),
  mobile: () => import('./hero/contours/mobile'),
};

interface Art {
  data: HeroContourSet;
  bg: HTMLImageElement;
  cloud: HTMLImageElement;
}

const loadImage = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`[hero] could not load ${url}`));
    img.src = url;
  });

/**
 * The stroke intro's canvas: sits between the WebGL scene and the DOM vignette, in the same fixed viewport box as the scene, so a
 * stroke and the pixel it traces share one coordinate system. It is a pure function of heroIntro.progress (see HeroStrokeEngine),
 * which is also what drives the scene's crossfade, so the two can never drift apart.
 *
 * It does nothing until the art has loaded, rebuilds when the viewport or the desktop/mobile art set changes, and tears itself down
 * for good the moment the draw is complete. The intro clock WAITS for it (heroIntro.hold / release): the draw starts only once the
 * first plan is built, so the opening strokes are drawn as they happen instead of being caught up in one frame after a late build.
 * If anything fails the hold is released and the scene's own crossfade still plays: the intro degrades to a plain fade, never to a
 * broken hero.
 */
export function HeroStrokes() {
  const ref = useRef<HTMLCanvasElement>(null);
  // The canvas tears itself down for good once the draw is complete. When the footer's NEMO'S zoom loops back into the hero and the
  // intro is rewound (heroIntro.rewind), it must come back: a new epoch re-runs the effect below from scratch.
  const [epoch, setEpoch] = useState(0);
  useEffect(
    () =>
      heroIntro.onRewind(() => {
        heroIntro.hold('strokes'); // before the new run is armed: the replay waits for the rebuilt canvas too
        setEpoch((n) => n + 1);
      }),
    []
  );

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.style.display = ''; // (a dev-mode remount must undo the previous teardown)
    const isDone = ({ done, progress }: { done: boolean; progress: number }) => done || progress >= HERO_DRAW.end;
    if (isDone(heroIntro.getState()) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      canvas.style.display = 'none';
      heroIntro.release('strokes');
      return;
    }
    heroIntro.hold('strokes'); // the clock does not start until the first plan is built (released below)

    const engine = new HeroStrokeEngine(canvas);
    const arts = new Map<HeroSetName, Promise<Art>>();
    let set: HeroSetName | null = null;
    let token = 0;
    let finished = false;
    let timer = 0;

    const art = (name: HeroSetName) => {
      let p = arts.get(name);
      if (!p) {
        const A = HERO_ASSETS[name];
        p = Promise.all([CONTOURS[name](), loadImage(mediaUrl(A.background.url)), loadImage(mediaUrl(A.cloud.url))]).then(([m, bg, cloud]) => ({ data: m.default, bg, cloud }));
        arts.set(name, p);
      }
      return p;
    };

    const finish = () => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      unsubscribe();
      observer.disconnect();
      engine.dispose();
      arts.clear();
      canvas.style.display = 'none';
      heroIntro.release('strokes'); // never leave the clock waiting on a canvas that is gone
    };

    const rebuild = async () => {
      if (finished) return;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w < 2 || h < 2) return;
      const mine = ++token;
      const name = (set = nextHeroSet(set, w / h));
      try {
        const a = await art(name);
        if (finished || mine !== token) return; // a newer resize superseded this one
        if (isDone(heroIntro.getState())) return finish();
        engine.build(name, a.data, a.bg, a.cloud);
        engine.render(heroIntro.progress, { catchUp: true }); // a rebuild clears the canvas: repaint to the present moment
        heroIntro.release('strokes'); // ready: the intro clock may start (a no-op on every rebuild after the first)
      } catch (err) {
        console.error('[hero] stroke intro unavailable, the scene will simply fade in', err);
        finish();
      }
    };
    const schedule = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(rebuild, ms);
    };

    const onState = (s: { done: boolean; progress: number }) => {
      if (finished) return;
      if (isDone(s)) {
        if (engine.ready) engine.render(s.progress); // lands the strokes' own fade-out on exactly 0 before the canvas goes
        finish();
        return;
      }
      engine.render(s.progress);
    };
    const unsubscribe = heroIntro.subscribe(onState);

    // first build waits a beat so it never competes with hydration; resizes (and the first observation) are debounced
    const observer = new ResizeObserver(() => schedule(set ? 160 : 450));
    observer.observe(canvas);

    return finish;
  }, [epoch]);

  return <canvas ref={ref} aria-hidden className="absolute inset-0 h-full w-full pointer-events-none" />;
}
