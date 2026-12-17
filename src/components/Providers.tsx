'use client';
import { useEffect, useRef, useState } from 'react';
import Lenis from 'lenis';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useVaultStore } from '@/store/useVaultStore';
import { initSounds, sounds } from '@/lib/sounds';
import { registerLenis } from '@/lib/smoothScroll';
import { mediaUrl } from '@/lib/site/media';
import { useSiteContent } from '@/lib/useSiteContent';

if (typeof window !== 'undefined') {
  gsap.registerPlugin(ScrollTrigger);
}

export function Providers({ children }: { children: React.ReactNode }) {
  const lenisRef = useRef<Lenis | null>(null);
  const setScrollProgress = useVaultStore((s) => s.setScrollProgress);
  const setPointer = useVaultStore((s) => s.setPointer);
  const setAudioEnabled = useVaultStore((s) => s.setAudioEnabled);
  const setFinishType = useVaultStore((s) => s.setFinishType);
  const idleTimerRef = useRef<NodeJS.Timeout | null>(null);
  const [nemoActive, setNemoActive] = useState(false);
  // Load the admin-editable site content (claims + media overrides) once for the whole app.
  // Publishes the media map module-wide so canvas painters resolve overrides too.
  useSiteContent();

  useEffect(() => {
    const lenis = new Lenis({
      autoRaf: false,
      lerp: 0.08,
      wheelMultiplier: 0.9,
      touchMultiplier: 1.2,
    });
    lenisRef.current = lenis;
    registerLenis(lenis);

    lenis.on('scroll', (e: { progress: number }) => {
      setScrollProgress(e.progress);
      ScrollTrigger.update();
    });

    // One named callback, so the cleanup removes exactly the one that was added. (It used to remove a fresh arrow function, which
    // matched nothing: every mount left a ticker driving a destroyed Lenis, and StrictMode / HMR stacked them.)
    const raf = (time: number) => lenis.raf(time * 1000);
    gsap.ticker.add(raf);
    gsap.ticker.lagSmoothing(0);

    // Where Nemo lands after the idle delay: the last click (falling back to the last pointer position, then the viewport
    // centre). Plain numbers updated by the handlers; the DOM is only touched once, when the idle timer fires.
    let lastX = window.innerWidth / 2;
    let lastY = window.innerHeight / 2;
    let clickX = -1;
    let clickY = -1;
    // Nemo stays hidden until the visitor's first click; the idle countdown only runs after that.
    let hasClicked = false;

    const placeNemo = () => {
      const el = document.getElementById('nemo-follower');
      if (!el) return;
      const mascot = el.querySelector<HTMLElement>('[data-nemo-mascot]');
      const x = clickX >= 0 ? clickX : lastX;
      const y = clickY >= 0 ? clickY : lastY;
      // Centre the mascot image (the container's top-left child) on the point; one transform write, no tween.
      const w = mascot?.offsetWidth ?? 64;
      const h = mascot?.offsetHeight ?? 64;
      el.style.transform = `translate3d(${Math.round(x - w / 2)}px, ${Math.round(y - h / 2)}px, 0)`;
    };

    const armIdle = () => {
      setNemoActive(false);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      if (!hasClicked) return;
      idleTimerRef.current = setTimeout(() => {
        placeNemo();
        setNemoActive(true);
      }, 10000); // 10s idle
    };

    const onPointerMove = (e: PointerEvent) => {
      lastX = e.clientX;
      lastY = e.clientY;
      setPointer(e.clientX / window.innerWidth, e.clientY / window.innerHeight);
      armIdle();
    };
    const onPointerDown = (e: PointerEvent) => {
      clickX = lastX = e.clientX;
      clickY = lastY = e.clientY;
      hasClicked = true;
      armIdle();
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerdown', onPointerDown, true);

    const onFirstInteraction = () => {
      initSounds();
      setAudioEnabled(true);
      window.removeEventListener('click', onFirstInteraction);
      window.removeEventListener('keydown', onFirstInteraction);
    };
    window.addEventListener('click', onFirstInteraction);
    window.addEventListener('keydown', onFirstInteraction);

    // Konami code + full holo mode
    let code: string[] = [];
    const konami = ['ArrowUp','ArrowUp','ArrowDown','ArrowDown','ArrowLeft','ArrowRight','ArrowLeft','ArrowRight','b','a'];
    const onKeyDown = (e: KeyboardEvent) => {
      code.push(e.key);
      code = code.slice(-10);
      if (code.join(',') === konami.join(',')) {
        // Full holo mode
        setFinishType('holo');
        document.body.style.filter = 'hue-rotate(0deg)';
        sounds.success();
        
        // Make all cards holo visually
        const slabs = document.querySelectorAll('.slab-frame');
        slabs.forEach((slab) => {
          const el = slab as HTMLElement;
          el.style.filter = 'hue-rotate(90deg) saturate(1.5)';
          el.style.transition = 'filter 0.5s';
        });
        
        // Show banner
        const banner = document.createElement('div');
        banner.innerHTML = `
          <div style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#FF4D00;color:white;padding:20px 32px;font-family:var(--font-mono);font-size:14px;z-index:99999;border:2px solid white;box-shadow:0 0 40px rgba(255,77,0,0.5);text-align:center;">
            <div style="font-weight:bold;font-size:18px;margin-bottom:8px;">🌈 HOLO MODE UNLOCKED 🌈</div>
            <div>Every slab is rainbow foil now • gravity is having an identity crisis • Nemo is dancing</div>
            <div style="margin-top:8px;font-size:10px;opacity:0.8;">Hit ESC to go back to normal • the Konami code lives on</div>
          </div>
        `;
        document.body.appendChild(banner);
        setTimeout(() => banner.remove(), 4000);
        
        // Invert gravity effect
        gsap.to('body', {
          filter: 'hue-rotate(180deg)',
          duration: 0.5,
          yoyo: true,
          repeat: 3,
          onComplete: () => {
            document.body.style.filter = '';
            slabs.forEach((slab) => ((slab as HTMLElement).style.filter = ''));
          }
        });
      }
      
      if (e.key === 'Escape') {
        document.body.style.filter = '';
        document.querySelectorAll<HTMLElement>('.slab-frame').forEach((slab) => (slab.style.filter = ''));
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      registerLenis(null);
      gsap.ticker.remove(raf);
      lenis.destroy();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('click', onFirstInteraction);
      window.removeEventListener('keydown', onFirstInteraction);
      window.removeEventListener('keydown', onKeyDown);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    };
  }, []);

  return (
    <>
      {children}
      {/* Nemo idle follower - real mascot */}
      <div className={`fixed top-0 left-0 pointer-events-none z-[9999] transition-opacity duration-1000 ${nemoActive ? 'opacity-100' : 'opacity-0'}`} id="nemo-follower">
        {/* Sized to the mascot (not the wider label below) so the badge hugs its corner; the bounce is on this wrapper so the two move as one */}
        <div className="relative w-16 h-16 animate-bounce">
          <img data-nemo-mascot src={mediaUrl('/mascot/idle.png')} alt="Nemo having a wander" className="w-16 h-16 object-contain drop-shadow-[0_0_20px_rgba(255,77,0,0.5)]" />
          <div className="absolute top-1 right-1 w-5 h-5 bg-[#F5F3EF] p-1 rounded-full border border-[#FF4D00]/20 grid place-items-center">
            <img src={mediaUrl('/logo-mark-orange.svg')} alt="N" className="w-full h-full object-contain" />
          </div>
        </div>
        <div className="mt-1 font-mono text-[8px] tracking-widest bg-black text-white px-1.5 py-0.5 border border-white/20 whitespace-nowrap">
          NEMO • BORED
        </div>
      </div>
    </>
  );
}

export function CustomCursor() {
  const cursorRef = useRef<HTMLDivElement>(null);
  const followerRef = useRef<HTMLDivElement>(null);
  const cursorHover = useVaultStore((s) => s.cursorHover);
  const cursorLabel = useVaultStore((s) => s.cursorLabel);
  const mouse = useRef({ x: 0, y: 0 });
  const followerPos = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      mouse.current.x = e.clientX;
      mouse.current.y = e.clientY;
      if (cursorRef.current) {
        cursorRef.current.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0) translate(-50%, -50%)`;
      }
    };
    window.addEventListener('mousemove', onMove);

    let raf: number;
    const animate = () => {
      followerPos.current.x += (mouse.current.x - followerPos.current.x) * 0.12;
      followerPos.current.y += (mouse.current.y - followerPos.current.y) * 0.12;
      if (followerRef.current) {
        followerRef.current.style.transform = `translate3d(${followerPos.current.x}px, ${followerPos.current.y}px, 0) translate(-50%, -50%)`;
      }
      raf = requestAnimationFrame(animate);
    };
    animate();

    return () => {
      window.removeEventListener('mousemove', onMove);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <>
      <div ref={cursorRef} className={`custom-cursor ${cursorHover ? 'hover' : ''}`} data-label={cursorLabel} />
      <div ref={followerRef} className="custom-cursor-follower" style={{
        width: cursorHover ? '48px' : '32px',
        height: cursorHover ? '48px' : '32px',
        borderColor: cursorHover ? 'rgba(255,77,0,0.5)' : 'rgba(245,243,239,0.2)'
      }} />
    </>
  );
}
