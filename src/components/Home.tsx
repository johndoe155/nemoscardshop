'use client';
import { useState, useEffect, useSyncExternalStore } from 'react';
import type { FoilOverrides, GalleryCard } from '@/data/gallery';
import { Navbar } from '@/components/Navbar';
import { Preloader } from '@/components/Preloader';
import { Hero } from '@/components/Hero';
import { heroIntro } from '@/lib/heroIntro';
import { MarqueeGallery } from '@/components/MarqueeGallery';
import { Gallery } from '@/components/Gallery';
import { HowItWorks } from '@/components/HowItWorks';
import { Forge } from '@/components/Forge';
import { Partnerships } from '@/components/Partnerships';
import { About } from '@/components/About';
import { OrderStatus } from '@/components/OrderStatus';
import { Footer } from '@/components/Footer';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

if (typeof window !== 'undefined') {
  gsap.registerPlugin(ScrollTrigger);
}

/**
 * Marketing home. `initialGallery` comes from the server (published rows in `gallery_items`,
 * managed at /admin/gallery); the Gallery falls back to its static dataset when it is empty.
 * `marqueeFoils` are the foil-type edits made to the marquee's launch cards in the same screen.
 */
export function Home({ initialGallery = [], marqueeFoils }: { initialGallery?: GalleryCard[]; marqueeFoils?: FoilOverrides }) {
  const [loading, setLoading] = useState(true);
  // "Is this the client?" — the GSAP-driven markup only renders after hydration, so the preloader
  // does not flash on the server-rendered HTML. useSyncExternalStore is the hydration-safe way to
  // ask: the server snapshot is false, the client snapshot is true, and nothing ever changes after
  // that, which is exactly why no state write is needed.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );

  useEffect(() => {
    // Scroll progress bar
    const progress = document.getElementById('scroll-progress');
    if (!progress) return;
    
    const updateProgress = () => {
      const scrollTop = window.scrollY;
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      const p = docHeight > 0 ? scrollTop / docHeight : 0;
      gsap.to(progress, { scaleX: p, duration: 0.3, ease: 'power2.out' });
    };
    
    window.addEventListener('scroll', updateProgress);
    return () => window.removeEventListener('scroll', updateProgress);
  }, []);

  // Konami easter egg
  useEffect(() => {
    let code: string[] = [];
    const konami = ['ArrowUp','ArrowUp','ArrowDown','ArrowDown','ArrowLeft','ArrowRight','ArrowLeft','ArrowRight','b','a'];
    const onKeyDown = (e: KeyboardEvent) => {
      code.push(e.key);
      code = code.slice(-10);
      if (code.join(',') === konami.join(',')) {
        document.body.style.filter = 'hue-rotate(90deg)';
        setTimeout(() => { document.body.style.filter = ''; }, 3000);
        const el = document.createElement('div');
        el.textContent = 'HOLO MODE UNLOCKED • EVERY SLAB IS RAINBOW NOW';
        el.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#FF4D00;color:white;padding:12px 24px;font-family:var(--font-mono);font-size:12px;z-index:99999;';
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 3000);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!mounted) return null;

  return (
    <main className="relative w-full">
      {loading && (
        <Preloader
          onComplete={() => {
            setLoading(false);
            heroIntro.arm(); // the hero is now visible: its intro clock may start (once the stroke canvas and textures are ready)
          }}
        />
      )}
      
      <div className={`${loading ? 'opacity-0' : 'opacity-100'} transition-opacity duration-700`}>
        <Navbar />
        <Hero />
        <MarqueeGallery foilOverrides={marqueeFoils} />
        <Gallery cards={initialGallery} />
        <HowItWorks />
        <Forge />
        <Partnerships />
        <About />
        <OrderStatus />
        <Footer />

        {/* FAQ Quick */}
        <section className="py-12 px-6 md:px-12 xl:px-24 bg-[#050505] border-t border-[#1A1A1A]">
          <div className="max-w-[1600px] mx-auto flex flex-wrap gap-8 font-mono text-[10px] leading-relaxed">
            <div className="flex-1 min-w-[240px]">
              <div className="text-[#F5F3EF]/30 mb-2">SUPPORTED CHAINS</div>
              <div className="text-[#F5F3EF]/60">Ethereum, Base, Polygon, Arbitrum and Optimism at launch. Other chains land later: the Forge only fetches what it can actually read.</div>
            </div>
            <div className="flex-1 min-w-[240px]">
              <div className="text-[#F5F3EF]/30 mb-2">OWNERSHIP, BRIEFLY</div>
              <div className="text-[#F5F3EF]/60">At production time our team manually checks ownership against public on-chain data. It&apos;s read-only public information, so your keys are never involved. Automatic wallet sign-in is on the roadmap. Your art, your call. The full rights rundown lives in the IP Policy.</div>
            </div>
            <div className="flex-1 min-w-[240px]">
              <div className="text-[#F5F3EF]/30 mb-2">SHIPPING</div>
              <div className="text-[#F5F3EF]/60">Free inside the US. $15 flat everywhere else, with no minimum and no sneaky fees. Allow 7–12 days from order to shipped, then tracking lands in your inbox and right here the moment the label scans.</div>
            </div>
            <div className="flex-1 min-w-[240px]">
              <div className="text-[#F5F3EF]/30 mb-2">RETURNS</div>
              <div className="text-[#F5F3EF]/60">Made to order, so it&apos;s yours once production starts. If it shows up with a defect, we reprint it free. No forms, no interrogation.</div>
            </div>
          </div>
        </section>

        {/* Copyright: the very last thing on the page. The year is computed at render time so it never goes stale
            (this component only renders after mount, so there is no server/client year mismatch to worry about). */}
        <div className="px-6 md:px-12 xl:px-24 py-8 bg-[#050505] border-t border-[#1A1A1A]">
          <p className="max-w-[1600px] mx-auto text-center font-mono font-bold text-[11px] md:text-xs tracking-widest text-[#F5F3EF]">
            ©{new Date().getFullYear()} NEMO&apos;S CARD SHOP
          </p>
        </div>
      </div>
    </main>
  );
}
