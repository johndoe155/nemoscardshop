'use client';
import { useRef } from 'react';
import { SlabFrame } from './ui/SlabFrame';
import { AboutLoop } from './AboutLoop';
import { HeroSignature } from './ui/HeroSignature';
import { useVaultStore } from '@/store/useVaultStore';
import { useFounderPortraitFx } from '@/lib/useFounderPortraitFx';
import { useFitText } from '@/lib/useFitText';
import { useAboutImagePin } from '@/lib/useAboutImagePin';
import { useAboutSignature } from '@/lib/useAboutSignature';
import { ABOUT_SEQUENCE } from '@/data/aboutSequence';
import { useSiteContent } from '@/lib/useSiteContent';
import './aboutHeadline.css';
import './aboutImagePin.css';
import './aboutSignature.css';

export function About() {
  const setCursor = useVaultStore((s) => s.setCursor);
  const { claims, mediaUrl } = useSiteContent();
  const portraitRef = useRef<HTMLDivElement>(null);
  useFounderPortraitFx(portraitRef);
  const whoBoxRef = useRef<HTMLDivElement>(null);
  const whoRef = useRef<HTMLHeadingElement>(null);
  useFitText(whoBoxRef, whoRef);
  // The image pins and shrinks over the "Real Person" block, stepping through eight frames as it goes, then docks beneath it
  // (lib/useAboutImagePin.ts; the frames live in data/aboutSequence.ts).
  const pinSlotRef = useRef<HTMLDivElement>(null);
  const pinFrameRef = useRef<HTMLDivElement>(null);
  const pinShadowRef = useRef<HTMLSpanElement>(null);
  const pinDockRef = useRef<HTMLDivElement>(null);
  const statementRef = useRef<HTMLHeadingElement>(null);
  useAboutImagePin(pinSlotRef, pinFrameRef, pinShadowRef, pinDockRef, statementRef);
  // A smaller copy of the hero signature, signed once when it scrolls fully into view (lib/useAboutSignature.ts).
  const signRef = useRef<HTMLDivElement>(null);
  useAboutSignature(signRef);
  return (
    <section id="about" className="relative py-24 md:py-32 px-6 md:px-12 xl:px-24 bg-[#080808]">
      <div className="max-w-[1600px] mx-auto grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[0.8fr_1.2fr] gap-12 md:gap-24 items-start">
        <div className="lg:sticky lg:top-32">
          <SlabFrame label="FOUNDER • NEMO • @heyitsnemo_" foil>
            <div ref={portraitRef} data-engaged="false" data-inview="true" className="founder-portrait aspect-[4/5] bg-[#0a0a0a] relative overflow-hidden">
              {/* Shivers by default; hover / press-and-hold swaps it for the edge glint (see .founder-shiver in globals.css). */}
              <img src="/mascot/front.png" alt="Nemo front" draggable={false} className="founder-shiver w-full h-full object-cover" />
              <div className="absolute inset-0 bg-gradient-to-t from-black via-transparent to-transparent" />
              {/* Glint: a highlight that travels around the mascot's own silhouette (see .founder-glint in globals.css). */}
              <div className="founder-glint" aria-hidden="true">
                <svg width="0" height="0" focusable="false" className="absolute">
                  <filter id="founder-rim" x="-5%" y="-5%" width="110%" height="110%" colorInterpolationFilters="sRGB">
                    {/* Rim = the PNG's alpha minus a copy eroded by 2px: a thin band that hugs the edge, whatever its shape. */}
                    <feMorphology in="SourceAlpha" operator="erode" radius="2" result="core" />
                    <feComposite in="SourceAlpha" in2="core" operator="out" result="rim" />
                    <feGaussianBlur in="rim" stdDeviation="0.7" result="rimSoft" />
                    <feFlood floodColor="#FFF4E6" result="rimInk" />
                    <feComposite in="rimInk" in2="rimSoft" operator="in" result="rimFinal" />
                    {/* Halo = a blurred rim kept only outside the silhouette, so the figure's interior stays untouched. */}
                    <feGaussianBlur in="rim" stdDeviation="3" result="haloBlur" />
                    <feComposite in="haloBlur" in2="SourceAlpha" operator="out" result="haloOut" />
                    <feFlood floodColor="#FF4D00" floodOpacity="0.85" result="haloInk" />
                    <feComposite in="haloInk" in2="haloOut" operator="in" result="haloFinal" />
                    <feMerge>
                      <feMergeNode in="haloFinal" />
                      <feMergeNode in="rimFinal" />
                    </feMerge>
                  </filter>
                </svg>
                <img src={mediaUrl('/mascot/front.png')} alt="" className="founder-glint__rim w-full h-full object-cover" />
              </div>
              <div className="absolute bottom-0 left-0 right-0 p-6">
                <div className="font-display font-black text-[32px] leading-none tracking-tighter text-white">NEMO</div>
                <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] mt-1">PENGUIN • MAKER • COLLECTOR</div>
              </div>
              <div className="absolute top-4 right-4 w-12 h-12 bg-[#F5F3EF] p-2 rounded-full grid place-items-center rotate-12 border border-[#FF4D00]/20">
                <img src={mediaUrl('/logo-mark-orange.svg')} alt="N" className="w-full h-full object-contain" />
              </div>
              <img src={mediaUrl('/mascot/thumbs-up.png')} alt="thumbs" className="absolute bottom-20 right-4 w-16 h-16 object-contain hidden md:block" />
            </div>
          </SlabFrame>
          
          <div className="mt-4 flex gap-2">
            <a href="https://x.com/nemoscardshop" target="_blank" rel="noopener noreferrer" onMouseEnter={() => setCursor(true, "FOLLOW")} onMouseLeave={() => setCursor(false)} className="flex-1 h-10 bg-[#1A1A1A] border border-[#2A2A2A] grid place-items-center font-mono text-[10px] tracking-widest hover:border-[#F5F3EF]/20 transition-colors cursor-none">X / TWITTER</a>
            <a href="#" onClick={(e) => e.preventDefault()} onMouseEnter={() => setCursor(true, "SOON")} onMouseLeave={() => setCursor(false)} className="flex-1 h-10 bg-[#1A1A1A] border border-[#2A2A2A] grid place-items-center font-mono text-[10px] tracking-widest hover:border-[#F5F3EF]/20 transition-colors cursor-none">INSTAGRAM</a>
          </div>
        </div>

        <div className="about-pin-scope">
          <div className="flex items-center gap-3 mb-8">
            <span className="font-mono text-[10px] tracking-[0.3em] text-[#FF4D00]">05 / ABOUT</span>
            <div className="w-12 h-[1px] bg-[#FF4D00]" />
          </div>

          {/* Sized to fill the column edge to edge (lib/useFitText.ts). */}
          <div ref={whoBoxRef} className="about-who-wrap">
            <h2 ref={whoRef} className="about-who font-display font-black leading-[0.85] tracking-tighter uppercase">
              MY WHY
            </h2>
          </div>

          <div className="mt-12 font-body text-[16px] md:text-[18px] leading-[1.6] text-[#F5F3EF]/70 max-w-[560px]">
            <h3 className="font-mono text-[0.75rem] leading-none tracking-widest text-[#F5F3EF]/40 mb-4">
              It Started With A Grudge
            </h3>
            <p className="text-[#F5F3EF] text-[20px] leading-[1.4] font-medium">
              I started Nemo&rsquo;s Card Shop because I wanted my own NFT as a physical card and nobody made one that didn&rsquo;t look like cheap merch.
            </p>
            <div ref={signRef}>
              <HeroSignature placement="about" className="about-sign" />
            </div>
          </div>

          {/* Gap roughly the height of the block above, then the caption, then a full-width gallery image. */}
          <figure className="mt-32">
            <figcaption className="mb-6 md:mb-8 ml-auto w-[min(14rem,100%)] text-left font-body text-[0.75rem] leading-[1.5] text-[#FF4D00]">
              I learned injection molding, found an optical-grade printer, and spent months getting the bevel right.
            </figcaption>
            {/* The slot holds the image's place in the flow; the frame inside it is what pins, shrinks and docks (aboutImagePin.css). */}
            <div ref={pinSlotRef} className="about-pin-slot">
              {/* Line-art loop (components/AboutLoop.tsx): out of the flow, bottom-aligned in the slot, so the photo (z-index 25) covers it
                  by default and the gap from the slot to the statement stays the original mt-12. It is seen once the photo has shrunk away. */}
              <AboutLoop />
              <div ref={pinFrameRef} className="about-pin-frame">
                <span ref={pinShadowRef} className="about-pin-shadow" aria-hidden="true" />
                {/* One portrait stage, eight stacked frames. The first is the resting image; the script cuts to the right frame by scroll. */}
                <div className="about-pin-media">
                  {ABOUT_SEQUENCE.map((frame) => (
                    <img key={frame.src} src={frame.src} alt="" draggable={false} decoding="async" />
                  ))}
                </div>
              </div>
            </div>
          </figure>

          <div className="mt-12">
            <h2 ref={statementRef} className="font-display font-black leading-[0.85] tracking-tighter uppercase" style={{ fontSize: 'clamp(2rem, 1.2rem + 3.4vw, 7rem)' }}>
              Real Person.<br/>
              Real Slabs.<br/>
              <span className="font-light italic lowercase">No VC.</span>
            </h2>
          </div>

          {/* Reserves the shrunken image's final footprint beneath the block above; the image docks here (aboutImagePin.css). */}
          <div ref={pinDockRef} className="about-pin-dock" aria-hidden="true" />

          <div className="mt-12 space-y-6 font-body text-[16px] md:text-[18px] leading-[1.6] text-[#F5F3EF]/70 max-w-[560px]">
            <div className="pt-6 border-t border-[#1A1A1A]">
              <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/30 mb-3">THE HONEST FINE PRINT</div>
              <ul className="space-y-2 font-mono text-[11px] text-[#F5F3EF]/60">
                <li className="flex gap-2"><span className="text-[#FF4D00]">—</span> We never hold your wallet or keys. Ever. Read-only, all the way.</li>
                <li className="flex gap-2"><span className="text-[#FF4D00]">—</span> You confirm you hold the rights before we print. Simple as that.</li>
                <li className="flex gap-2"><span className="text-[#FF4D00]">—</span> Made to order, so it&apos;s final once production starts. No small print games.</li>
                <li className="flex gap-2"><span className="text-[#FF4D00]">—</span> 2,847 slabs shipped. If we mess one up, the reprint is on us.</li>
              </ul>
            </div>
          </div>

          <div className="mt-12 grid grid-cols-3 gap-4 max-w-[560px]">
            {[
              { n: claims.slabs_forged, l: 'Slabs Forged' },
              { n: claims.communities, l: 'Communities' },
              { n: claims.avg_rating, l: 'Avg Rating' },
            ].map(s => (
              <div key={s.l} className="border border-[#1A1A1A] p-2 sm:p-4 bg-[#0a0a0a]">
                <div className="font-display font-black text-[22px] sm:text-[28px] leading-none tracking-tighter tabular">{s.n}</div>
                <div className="font-mono text-[9px] tracking-widest text-[#F5F3EF]/40 mt-1 uppercase">{s.l}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
