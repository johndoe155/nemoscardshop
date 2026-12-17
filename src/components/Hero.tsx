'use client';
import { useLayoutEffect, useRef } from 'react';
import { MagneticButton } from './ui/MagneticButton';
import { HeroMarquee } from './HeroMarquee';
import { useVaultStore } from '@/store/useVaultStore';
import { sounds } from '@/lib/sounds';
import { heroIntro } from '@/lib/heroIntro';
import { useHeroDisks } from '@/lib/heroDisks';
import { useHeroSignature } from '@/lib/heroSignature';
import { useHeroEntrance } from '@/lib/useHeroEntrance';
import { useSiteClaims } from '@/lib/useSiteContent';
import { hasWebGL } from './canvas/WebGLGuard';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { smoothScrollToElement } from '@/lib/smoothScroll';
import { HeroSignature } from './ui/HeroSignature';
import { DiskGlyph } from './ui/DiskGlyph';
import './heroIntro.css';

if (typeof window !== 'undefined') {
  gsap.registerPlugin(ScrollTrigger);
}

export function Hero() {
  const pinRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLElement>(null);
  const trustRef = useRef<HTMLDivElement>(null);
  const claims = useSiteClaims();
  const setCursor = useVaultStore((s) => s.setCursor);

  // Hero intro (lib/heroIntro.ts): the draw clock + the scroll lock that goes with it, the pinned runway the second half is scrolled
  // through, and the signals the rest of the hero reacts to. Reduced motion / no WebGL get the finished hero: no lock, no runway. The
  // cleanup releases the page and every listener, so nothing of the intro outlives this component.
  useLayoutEffect(() => {
    if (!pinRef.current || !stageRef.current) return;
    heroIntro.attach({ wrapper: pinRef.current, stage: stageRef.current, viewport: viewportRef.current });
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !hasWebGL()) heroIntro.skip();
    return () => heroIntro.detach();
  }, []);

  // The runway appearing / disappearing after mount (a late skip, the footer replay) changes the document's length: everything below
  // that measured its position (ScrollTriggers) measures again.
  useLayoutEffect(() => heroIntro.onLayout(() => ScrollTrigger.refresh()), []);

  // The four "Trusted by" disks drop into place as the page is scrolled through the pinned runway (lib/heroDisks.ts).
  useHeroDisks(trustRef);

  // The signature is written alongside the last two disks, by the same scroll (lib/heroSignature.ts).
  useHeroSignature(containerRef);

  // Subtitle and specs come in when the intro's draw clock starts, not when this component happens to mount (lib/useHeroEntrance.ts).
  useHeroEntrance(containerRef);

  const scrollTo = (id: string) => {
    sounds.click();
    // let the draw finish first (instantly if it already has) so the scene is never cut mid-reveal; the scroll then scrubs the rest on its way
    heroIntro.complete().then(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }));
  };

  /** "Start Forging": same landing as the navbar's button, the exact top edge of the Forge section, through Lenis. */
  const scrollToForge = () => {
    sounds.click();
    heroIntro.complete().then(() => {
      const el = document.getElementById('forge');
      if (el) smoothScrollToElement(el);
    });
  };

  return (
    <div ref={pinRef} data-hero data-intro="idle" className="hero-pin">
    {/* Measuring probe: 100svh, the viewport height the pin is laid out against (does not move with a phone's URL bar) */}
    <div ref={viewportRef} data-hero-vp aria-hidden="true" className="hero-pin__vp" />
    <div ref={stageRef} className="hero-pin__stage">
    <section ref={containerRef} className="relative min-h-[100vh] min-h-svh w-full flex flex-col justify-start px-6 md:px-12 xl:px-24 pt-24 pb-[4.5rem] overflow-hidden">
      {/* Grid overlay */}
      <div className="absolute inset-0 opacity-[0.02] pointer-events-none" style={{
        backgroundImage: `linear-gradient(rgba(255,255,255,0.1) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.1) 1px, transparent 1px)`,
        backgroundSize: '80px 80px'
      }} />

      <div className="relative z-10 max-w-[1600px] w-full mx-auto flex-1 grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[1.2fr_0.8fr] gap-12 items-stretch">
        <div className="hero-title-wrap relative z-[1] flex flex-col">
          <h1 data-hero-title className="hero-title font-display font-black leading-[0.85] tracking-[-0.04em] uppercase overflow-hidden">
            Touch<br/>
            <span className="font-light italic lowercase tracking-tight">grass.</span><br/>
            <span className="text-[#F5F3EF]/25">Touch</span><br/>
            <span className="foil-text">Slabs.</span>
          </h1>

          {/* Phones: the signature sits in the slack between headline and CTAs. The slot is the old gap (same minimum, same
              flex growth) made a little taller on short screens; from lg up it is hidden and the gap is the old padding. */}
          <div className="relative flex-1 min-h-[clamp(4.25rem,12svh,8.5rem)] lg:hidden">
            <HeroSignature className="absolute inset-0" />
          </div>

          <div className="mt-auto lg:pt-[clamp(3rem,10vh,7rem)]">
          <div data-hero-cta className="flex flex-wrap justify-end gap-3">
            <MagneticButton size="lg" cursorLabel="FORGE" onClick={scrollToForge}>
              Start Forging — $25
            </MagneticButton>
            <button
              onClick={() => scrollTo('gallery')}
              onMouseEnter={() => setCursor(true, 'PHYSICS')}
              onMouseLeave={() => setCursor(false)}
              className="h-14 px-8 border border-[#2A2A2A] text-[12px] font-bold tracking-widest uppercase text-[#F5F3EF]/60 hover:text-[#F5F3EF] hover:border-[#FF4D00]/50 transition-colors cursor-none group"
            >
              <span className="flex items-center gap-2">
                Go Toss Slabs
                <span className="w-1.5 h-1.5 bg-[#FF4D00] rounded-full group-hover:animate-ping" />
              </span>
            </button>
          </div>

          <div className="mt-8 max-w-[420px]">
            <p className="hero-desc font-body text-[16px] md:text-[18px] leading-[1.5] text-[#F5F3EF]/70">
              We turn your NFTs into museum-grade physical slabs.
              <span className="text-[#F5F3EF] font-medium"> Not merch. Artifacts.</span>
            </p>

            <div ref={trustRef} className="mt-12 flex items-center gap-6 pt-6 border-t border-[#1A1A1A]">
              <div className="flex -space-x-2">
                {[1,2,3,4].map(i => (
                  <div key={i} data-hero-disk className="w-8 h-8 rounded-full bg-[#1A1A1A] border-2 border-[#080808] grid place-items-center font-mono text-[10px]"><DiskGlyph /></div>
                ))}
              </div>
              <div className="font-mono text-[11px] leading-tight text-[#F5F3EF]">{claims.communities_note}</div>
            </div>
          </div>
          </div>
        </div>

        <div className="relative lg:h-[80vh] hidden lg:flex lg:self-center items-center justify-center">
          {/* Desktop: the signature anchors the open right-hand column, balancing the headline mass. Bounded by the column and by
              viewport height, so it never crowds the specs below it on short windows. */}
          <HeroSignature className="w-full max-w-[min(100%,88vh)] -translate-y-[6%]" />
          <div className="hero-specs absolute bottom-12 right-0 font-mono text-[10px] leading-relaxed text-[#F5F3EF]/30 text-right">
            <div>BUILD: NMO-VAULT-01 • RAPIER</div>
            <div>FINISH: HOLO • 1/1 • GLSL</div>
            <div>WEIGHT: OPTICAL GRADE • 120G</div>
            <div className="text-[#FF4D00] mt-2 flex items-center justify-end gap-2">
              <span className="w-1.5 h-1.5 bg-[#FF4D00] rounded-full animate-pulse" />
              SHADER ON • PHYSICS ON • 60FPS
            </div>
          </div>
        </div>
      </div>

      <HeroMarquee />
    </section>
    </div>
    </div>
  );
}
