import type { Metadata } from "next";
import Link from "next/link";
import { ContactForm } from "@/components/ContactForm";
import { env } from "@/lib/env";

export const metadata: Metadata = {
  title: "Contact | Nemo's Card Shop",
  description: "Questions about an order, a slab, or a collection? Talk to the bench. We answer within one business day.",
  alternates: { canonical: "/contact" },
};

/**
 * /contact — the page the footer has always linked to.
 *
 * `ContactForm` and `POST /api/contact` were both complete, but nothing mounted the form and this
 * route did not exist, so "Contact" in the footer (and every "email support" fallback in the legal
 * pages, the tracker and the order emails that point at a form) landed on a 404. The form posts to
 * the existing API, which writes a `contact_messages` row that shows up in /admin/messages.
 */
export default function ContactPage() {
  const support = env().SUPPORT_EMAIL;
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-[#F5F3EF]">
      <div className="max-w-[880px] mx-auto px-5 md:px-10 py-20 md:py-28">
        <div className="font-mono text-[10px] tracking-[0.3em] uppercase text-[#FF4D00] mb-4">Support / Contact</div>
        <h1 className="font-display font-black text-[clamp(34px,7vw,68px)] uppercase leading-[0.88] tracking-tight">
          Talk to
          <br />
          <span className="italic font-normal">the bench</span>
        </h1>
        <p className="font-mono text-[12px] leading-relaxed text-[#F5F3EF]/50 mt-6 max-w-[54ch]">
          One person reads these. Ordered wrong finish, tracking stuck, or a collection you want slabbed:
          send it through. Orders get a reply inside one business day; everything else, usually the same day.
        </p>

        <div className="grid grid-cols-1 lg:grid-cols-[1.4fr_0.6fr] gap-10 mt-12">
          <div className="border border-[#1A1A1A] bg-[#0F0F0F] p-6 md:p-8">
            <ContactForm supportEmail={support} />
          </div>

          <aside className="space-y-6 font-mono text-[11px] leading-relaxed text-[#F5F3EF]/50">
            <div>
              <div className="text-[9px] uppercase tracking-widest text-[#F5F3EF]/30 mb-2">Email directly</div>
              <a href={`mailto:${support}`} className="text-[#FF4D00] hover:text-white transition-colors break-all">
                {support}
              </a>
            </div>
            <div>
              <div className="text-[9px] uppercase tracking-widest text-[#F5F3EF]/30 mb-2">Already ordered?</div>
              <Link href="/#status" className="text-[#F5F3EF]/70 hover:text-white transition-colors underline decoration-[#FF4D00]/50 underline-offset-2">
                Track an order by number
              </Link>{" "}
              (faster than email if you just want the status).
            </div>
            <div>
              <div className="text-[9px] uppercase tracking-widest text-[#F5F3EF]/30 mb-2">Before you write</div>
              <ul className="space-y-2">
                <li>
                  <Link href="/shipping-returns#refunds" className="hover:text-white transition-colors underline decoration-[#FF4D00]/40 underline-offset-2">
                    Refund policy
                  </Link>{" "}
                  (pieces are made to order).
                </li>
                <li>
                  <Link href="/shop" className="hover:text-white transition-colors underline decoration-[#FF4D00]/40 underline-offset-2">
                    Shop stock
                  </Link>{" "}
                  (what&rsquo;s ready to ship right now).
                </li>
                <li>
                  <Link href="/ip-policy" className="hover:text-white transition-colors underline decoration-[#FF4D00]/40 underline-offset-2">
                    IP policy
                  </Link>{" "}
                  (if the artwork isn&rsquo;t yours).
                </li>
              </ul>
            </div>
          </aside>
        </div>
      </div>
    </main>
  );
}
