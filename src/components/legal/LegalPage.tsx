import { ArrowIcon } from "@/components/ui/ArrowIcon";
import type { ReactNode } from "react";
import Link from "next/link";

/**
 * Shared layout for /terms, /privacy, /shipping-returns and /ip-policy.
 * Same visual system as the rest of the site: near-black page, orange mono eyebrow, Syne display
 * heading with italic lowercase second line, 1px hairlines, cream body copy.
 */

export const LEGAL_UPDATED = "December 1, 2026";

export const p = "font-body text-[14px] leading-relaxed text-[#F5F3EF]/70 mb-4";
export const ul = "space-y-2 mb-4 pl-1";
export const li = "font-body text-[14px] leading-relaxed text-[#F5F3EF]/70 pl-5 relative before:content-['—'] before:absolute before:left-0 before:text-[#FF4D00]";
export const strong = "font-semibold text-[#F5F3EF]";
export const link = "text-[#F5F3EF] underline decoration-[#FF4D00]/60 underline-offset-2 hover:text-[#FF4D00] transition-colors";

export function Mail({ email, subject }: { email: string; subject?: string }) {
  return (
    <a href={`mailto:${email}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`} className={link}>
      {email}
    </a>
  );
}

export function LegalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={link}>
      {children}
    </Link>
  );
}

export interface LegalSection {
  id: string;
  heading: string;
  body: ReactNode;
}

export function LegalPage({
  eyebrow,
  title,
  italic,
  intro,
  sections,
  supportEmail,
}: {
  eyebrow: string;
  title: string;
  italic: string;
  intro: ReactNode;
  sections: LegalSection[];
  supportEmail: string;
}) {
  return (
    <main className="relative z-10 min-h-screen bg-[#080808]">
      <header className="px-6 md:px-12 xl:px-24 pt-32 md:pt-40 pb-14 border-b border-[#1A1A1A]">
        <div className="max-w-[1100px] mx-auto">
          <div className="flex flex-wrap items-center gap-3 mb-6">
            <span className="font-mono text-[10px] tracking-[0.3em] text-[#FF4D00]">{eyebrow}</span>
            <div className="w-12 h-[1px] bg-[#FF4D00]" />
            <span className="font-mono text-[10px] text-[#F5F3EF]/30">LAST UPDATED {LEGAL_UPDATED.toUpperCase()}</span>
          </div>
          <h1 className="font-display font-black leading-[0.85] tracking-tighter uppercase" style={{ fontSize: "clamp(2.4rem, 1.6rem + 3.2vw, 6rem)" }}>
            {title}
            <br />
            <span className="font-light italic lowercase">{italic}</span>
          </h1>
          <div className="mt-8 max-w-[720px]">{intro}</div>
        </div>
      </header>

      <div className="max-w-[1100px] mx-auto px-6 md:px-12 xl:px-24 py-16 md:py-20 grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[220px_minmax(0,1fr)] gap-12">
        <nav aria-label="On this page" className="hidden lg:block">
          <div className="sticky top-28 space-y-2.5">
            <div className="font-mono text-[9px] tracking-widest text-[#F5F3EF]/30 mb-3">ON THIS PAGE</div>
            {sections.map((s, i) => (
              <a key={s.id} href={`#${s.id}`} className="block font-mono text-[10px] tracking-widest uppercase text-[#F5F3EF]/45 hover:text-[#FF4D00] transition-colors">
                <span className="text-[#F5F3EF]/20 mr-2 tabular">{String(i + 1).padStart(2, "0")}</span>
                {s.heading}
              </a>
            ))}
            <Link href="/" className="block pt-4 font-mono text-[10px] tracking-widest uppercase text-[#F5F3EF]/45 hover:text-[#FF4D00] transition-colors">
              <ArrowIcon direction="left" className="mr-2" />Back to the vault
            </Link>
          </div>
        </nav>

        <article className="max-w-[720px] space-y-14">
          {sections.map((s, i) => (
            <section key={s.id} id={s.id} className="scroll-mt-28">
              <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] mb-3">
                {String(i + 1).padStart(2, "0")} / {s.heading.toUpperCase()}
              </div>
              <h2 className="font-display font-bold text-[22px] md:text-[26px] leading-tight tracking-tight uppercase mb-4">{s.heading}</h2>
              {s.body}
            </section>
          ))}

          <footer className="pt-8 border-t border-[#1A1A1A]">
            <p className={p}>
              Questions about this page? Email <Mail email={supportEmail} subject="Policy question" />. A human answers.
            </p>
          </footer>
        </article>
      </div>
    </main>
  );
}
