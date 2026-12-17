'use client';
import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowIcon } from '@/components/ui/ArrowIcon';
import { NemoMark } from '@/components/ui/NemoMark';
import { useVaultStore } from '@/store/useVaultStore';
import { useMagnetic } from '@/lib/magnetic';
import { sounds } from '@/lib/sounds';
import { useAutoRedirect } from '@/lib/useAutoRedirect';
import { useFitHeadline } from '@/lib/useFitHeadline';
import { displayPath, suggestFor } from '@/lib/notFound';
import '@/components/notFound.css';

/** Long enough to read the page and choose a link, short enough that nobody is stranded. */
const REDIRECT_MS = 20_000;

/** The second headline line steps in by this much (em), and the fit measures it with the same number. */
const TITLE_INDENT = 0.9;

/**
 * Recovery links. Same treatment as the footer's legal row (see Footer.tsx), and the same plain anchors: a full load keeps
 * the home page's scene, scroll engine and preloader in their normal start-up order.
 */
const LINKS = [
  { label: 'Shop', href: '/shop' },
  { label: 'Forge', href: '/#forge' },
  { label: 'Shipping & Returns', href: '/shipping-returns' },
  { label: 'Contact', href: '/contact' },
  { label: 'Terms', href: '/terms' },
] as const;

/** An <a> dressed as the site's magnetic button (same classes, magnet, cursor ring and sound as ui/MagneticButton). */
function ButtonLink({ href, size, className = '', children }: { href: string; size: 'sm' | 'md'; className?: string; children: ReactNode }) {
  const magneticRef = useMagnetic();
  const setCursor = useVaultStore((s) => s.setCursor);
  const sizes = { sm: 'h-9 px-5 text-[11px]', md: 'h-14 px-8 text-[12px]' };
  return (
    <a
      ref={magneticRef as React.Ref<HTMLAnchorElement>}
      href={href}
      className={`magnetic-btn magnetic-btn--link inline-flex items-center font-bold tracking-widest uppercase relative overflow-hidden rounded-none bg-[#F5F3EF] text-[#080808] hover:text-white ${sizes[size]} ${className}`}
      onMouseEnter={() => {
        setCursor(true, 'GO');
        sounds.hover();
      }}
      onMouseLeave={() => setCursor(false)}
      onClick={() => sounds.click()}
    >
      <span className="relative z-10 flex w-full items-center justify-between gap-3">{children}</span>
    </a>
  );
}

/** The page's chrome, in the Navbar's own pieces: the N tile and wordmark, a centre pill, and the cream button. */
function Header() {
  const setCursor = useVaultStore((s) => s.setCursor);
  return (
    <header>
      <a
        href="/"
        aria-label="Nemo’s Card Shop, home"
        className="fixed z-[52] top-4 left-4 md:top-6 md:left-6 flex items-center gap-3 cursor-none"
        onMouseEnter={() => setCursor(true, 'HOME')}
        onMouseLeave={() => setCursor(false)}
      >
        <span className="relative grid h-10 w-10 place-items-center bg-[#F5F3EF] p-1.5">
          <NemoMark className="h-full w-full" />
        </span>
        <span className="hidden md:block leading-none">
          <span className="block font-display font-black text-[16px] tracking-tight">NEMO&rsquo;S</span>
          <span className="block font-mono text-[9px] tracking-[0.2em] opacity-60 -mt-1">CARD SHOP • EST 2023</span>
        </span>
      </a>

      <div className="nf-pill hidden md:flex fixed z-50 top-4 md:top-6 left-1/2 -translate-x-1/2 items-center gap-3 rounded-full border border-[#2A2A2A] bg-[#1A1A1A]/80 px-6 py-3 backdrop-blur-xl">
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#FF4D00]" />
        <span className="font-mono text-[10px] font-bold uppercase leading-none tracking-[0.3em] text-[#F5F3EF]/70">Not found</span>
      </div>

      <div className="fixed z-50 top-[18px] right-4 md:top-[26px] md:right-6 flex">
        <ButtonLink href="/" size="sm">
          Home
          <ArrowIcon direction="up-right" className="nf-arrow" />
        </ButtonLink>
      </div>
    </header>
  );
}

export function NotFoundView() {
  const router = useRouter();
  const pathname = usePathname();
  const setCursor = useVaultStore((s) => s.setCursor);
  const shown = displayPath(pathname || '/');
  const suggestion = suggestFor(pathname || '/');

  const copyRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLParagraphElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // "404" is the widest thing in the column and spans it; the title is sized to the same column, and capped so it stays a step below.
  useFitHeadline(copyRef, codeRef, 0.985, 272);
  useFitHeadline(copyRef, titleRef, 0.985, 120);

  const redirect = useAutoRedirect(REDIRECT_MS, () => router.push('/'));
  const { pause } = redirect;

  // Never leave the cursor ring in a link's state if the page is left while hovering one.
  useEffect(() => () => setCursor(false), [setCursor]);

  // Any key press means someone is using the page: stop the countdown (Resume brings it back).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
      pause();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pause]);

  const paused = redirect.state === 'paused';
  const label = redirect.state === 'done' ? 'Heading home' : paused ? 'Redirect paused' : `Heading home in ${redirect.seconds}s`;

  return (
    <div className="nf relative z-10 flex flex-col bg-[#080808]" data-lenis-prevent="">
      <Header />

      <main className="nf-main">
        <div className="nf-inner">
          <div className="nf-copy" ref={copyRef}>
            <p className="nf-code nf-fit" ref={codeRef} aria-hidden="true">
              <span className="nf-line">
                <span data-fit="">404</span>
              </span>
            </p>
            <h1 className="nf-title nf-fit" ref={titleRef}>
              <span className="nf-sr">Error 404. </span>
              <span className="nf-line">
                <span data-fit="">Someone</span>
              </span>
              <span className="nf-line nf-line-accent" style={{ marginLeft: `${TITLE_INDENT}em` }}>
                <span data-fit="" data-indent={TITLE_INDENT}>screwed up.</span>
              </span>
            </h1>
            <p className="nf-lede nf-fade">
              Nothing is shelved at <code>{shown}</code>. The link may be out of date, or a character off.
              {suggestion && (
                <>
                  {' '}Did you mean <a href={suggestion.href}>{suggestion.label}</a>?
                </>
              )}
            </p>

            <div className="nf-actions nf-fade">
              <ButtonLink href="/" size="md">
                Back to the vault
                <ArrowIcon direction="up-right" className="nf-arrow" sizeClass="h-[1.25em] w-[1.25em]" />
              </ButtonLink>
              <div className="nf-auto" data-state={redirect.state}>
                <p className="nf-auto-row">
                  <span>{label}</span>
                  {redirect.state !== 'done' && (
                    <button type="button" className="nf-auto-toggle" onClick={paused ? redirect.resume : redirect.pause}>
                      {paused ? 'Resume' : 'Pause'}
                    </button>
                  )}
                </p>
                <span className="nf-timer" aria-hidden="true">
                  <i style={{ transform: `scaleX(${redirect.progress})` }} />
                </span>
              </div>
            </div>
          </div>
        </div>

        <nav aria-label="Quick links" className="nf-links nf-fade flex flex-wrap items-center justify-center gap-x-6 gap-y-2 md:gap-x-10">
          {LINKS.map((link, i) => (
            <Fragment key={link.href}>
              {i > 0 && <span aria-hidden="true" className="hidden md:block w-px h-3 bg-[#F5F3EF]/20" />}
              <a
                href={link.href}
                onMouseEnter={() => setCursor(true, 'VAULT')}
                onMouseLeave={() => setCursor(false)}
                className="group relative py-2 font-display font-bold text-[12px] md:text-[13px] leading-none tracking-[0.28em] uppercase text-[#F5F3EF]/80 hover:text-[#F5F3EF] transition-colors duration-500 cursor-none"
              >
                {link.label}
                <span aria-hidden="true" className="absolute left-0 right-[0.28em] bottom-0 h-px bg-[#FF4D00] origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-500 ease-out" />
              </a>
            </Fragment>
          ))}
        </nav>
      </main>
    </div>
  );
}
