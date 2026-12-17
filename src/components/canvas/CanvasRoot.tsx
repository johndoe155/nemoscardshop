'use client';
import { Canvas } from '@react-three/fiber';
import { Preload, PerspectiveCamera } from '@react-three/drei';
import { Suspense, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { HeroScene } from './hero/HeroScene';
import { HeroStrokes } from './HeroStrokes';
import { resolveHeroPhases } from './hero/heroConfig';
import { heroIntro } from '@/lib/heroIntro';
import { WebGLGuard } from './WebGLGuard';
import { ContextGuard, useContextRecovery } from './ContextGuard';

// NOTE: no post-processing here, deliberately. This canvas is full-viewport,
// FIXED, and alpha-composited over the page; a Bloom composer on a transparent
// HalfFloat buffer can produce visible background artifacts (milky/dark veil
// from premultiplied-alpha mismatch, black-bleed in the blur kernel) — which
// read as "the hero background looks off". The shader's fresnel highlight is
// strong enough to carry the hero without bloom. Bloom lives in ForgePreview
// only, where the canvas is opaque and contained.
function Scene() {
  return (
    <>
      <PerspectiveCamera makeDefault position={[0, 0, 4]} fov={35} />
      <ambientLight intensity={0.6} />
      <directionalLight position={[5, 5, 5]} intensity={1.2} />
      <directionalLight position={[-5, -2, 3]} intensity={0.5} color="#FF4D00" />
      <pointLight position={[0, 2, 2]} intensity={0.8} color="#00E5FF" />

      <Suspense fallback={null}>
        <HeroScene />
      </Suspense>

      {/* Fog for depth: the hero scene fogs each of its layers from these values */}
      <fog attach="fog" args={['#080808', 5, 15]} />
    </>
  );
}

/** If WebGL is unavailable (or the scene throws) there is nothing to play: finish the intro, which releases the scroll lock. */
function HeroIntroSkip() {
  useEffect(() => {
    heroIntro.skip();
  }, []);
  return null;
}

/** The radial vignette eases in with the stroke intro's crossfade rather than switching on early. */
function HeroVignette() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = ({ progress }: { progress: number }) => {
      el.style.opacity = String(resolveHeroPhases(progress).vignette);
    };
    apply(heroIntro.getState());
    return heroIntro.subscribe(apply);
  }, []);
  return (
    <div
      ref={ref}
      className="absolute inset-0 pointer-events-none"
      style={{ opacity: 0, background: `radial-gradient(ellipse at center, transparent 40%, rgba(8,8,8,0.8) 100%)` }}
    />
  );
}

/** The hero is only treated as off screen once it has stayed that way this long, so the canvas always draws its cleared frame first. */
const HERO_HIDE_DELAY_MS = 300;

/**
 * True while any part of the hero (the [data-hero] wrapper) is on screen or within a quarter of a
 * viewport of it. The canvas is fixed behind the whole page, so it can never be observed itself: the hero section is the thing
 * that says whether it is worth drawing. Defaults to true (keep drawing) whenever visibility cannot be determined.
 */
function useHeroVisible(active: boolean): boolean {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    if (!active || typeof IntersectionObserver === 'undefined') return;

    let io: IntersectionObserver | null = null;
    let hideTimer: number | null = null;
    let findTimer: number | null = null;
    let tries = 0;

    const clearHide = () => {
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
    };

    const observe = (el: Element) => {
      io = new IntersectionObserver(
        (entries) => {
          const latest = entries[entries.length - 1];
          if (!latest) return;
          if (latest.isIntersecting) {
            clearHide();
            setVisible(true); // resume at once: never make the hero wait for the pause delay
          } else if (hideTimer === null) {
            hideTimer = window.setTimeout(() => {
              hideTimer = null;
              setVisible(false);
            }, HERO_HIDE_DELAY_MS);
          }
        },
        { rootMargin: '25% 0px', threshold: 0 }
      );
      io.observe(el);
    };

    // The hero mounts after this component (layout -> Home -> Hero), so look for it for a few seconds.
    // If it never shows up the canvas simply keeps drawing, as before.
    const find = () => {
      const el = document.querySelector('[data-hero]');
      if (el) {
        findTimer = null;
        observe(el);
        return;
      }
      if (++tries < 50) findTimer = window.setTimeout(find, 100);
    };
    find();

    return () => {
      clearHide();
      if (findTimer !== null) window.clearTimeout(findTimer);
      io?.disconnect();
    };
  }, [active]);

  return visible;
}

export function CanvasRoot() {
  // The hero scene belongs to the home page only: legal, contact, tracking, checkout-return and
  // admin routes get a plain dark background instead of a full-viewport WebGL scene behind them.
  const pathname = usePathname();
  const isHome = pathname === '/';

  const heroVisible = useHeroVisible(isHome);
  const recovery = useContextRecovery('hero');

  if (!isHome) return null;
  return (
    <div className="fixed inset-0 w-full h-[100vh] pointer-events-none z-0">
      {/* Without WebGL the page shows its plain dark background and the intro is finished at once (no scroll lock) */}
      <WebGLGuard fallback={<HeroIntroSkip />}>
        {recovery.gaveUp ? (
          <HeroIntroSkip />
        ) : (
          <Canvas
            key={recovery.canvasKey}
            gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
            dpr={[1, 2]}
            // Fixed behind the page, so drawing it while the hero is scrolled away (or the context is gone) is wasted GPU time.
            frameloop={heroVisible && !recovery.contextLost ? 'always' : 'never'}
            style={{ background: 'transparent' }}
          >
            <ContextGuard label="hero" onLost={recovery.onLost} onRestored={recovery.onRestored} />
            <Scene />
            <Preload all />
          </Canvas>
        )}
      </WebGLGuard>

      {/* The stroke intro: 2D canvas over the scene (which crossfades in beneath it), under the vignette so it is darkened like the scene */}
      <HeroStrokes />

      {/* Vignette overlay */}
      <HeroVignette />
    </div>
  );
}
