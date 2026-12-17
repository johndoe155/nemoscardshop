"use client";

import Link from "next/link";
import { useEffect } from "react";
import { ArrowIcon } from "@/components/ui/ArrowIcon";

/**
 * Route-level error boundary.
 *
 * Without this file an exception anywhere in a page's render tree replaced the whole shop with
 * Next's default "Application error: a client-side exception has occurred" — unstyled, branding-free
 * and with no way back. This keeps the visitor inside the shop, offers a retry that re-renders the
 * segment, and shows the error's digest (which matches the server log entry) so support can find it.
 */
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[ui] route error", error);
  }, [error]);

  return (
    <main className="min-h-screen bg-[#080808] text-[#F5F3EF] flex items-center justify-center px-6 py-24">
      <div className="w-full max-w-[560px] border border-[#2A2A2A] bg-[#0F0F0F] p-8 md:p-10 space-y-6">
        <div className="font-mono text-[10px] tracking-widest uppercase text-[#FF4D00]">Interrupted</div>
        <h1 className="font-display font-black text-[26px] md:text-[30px] uppercase tracking-tight leading-[1.05]">
          Something broke on our side
        </h1>
        <p className="text-[#F5F3EF]/60 text-[14px] leading-relaxed">
          This page failed to finish loading. Nothing was charged and nothing was lost. Try again, and if it keeps
          happening write to{" "}
          <a href="mailto:support@nemoscardshop.us" className="text-[#FF4D00] underline underline-offset-4">
            support@nemoscardshop.us
          </a>
          .
        </p>
        {error.digest ? (
          <p className="font-mono text-[10px] tracking-widest uppercase text-[#F5F3EF]/35">Reference {error.digest}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="button"
            onClick={reset}
            className="px-5 py-3 bg-[#FF4D00] text-[#080808] font-mono text-[11px] uppercase tracking-widest hover:bg-white transition-colors duration-300"
          >
            Try again
          </button>
          <Link
            href="/"
            className="px-5 py-3 border border-[#2A2A2A] font-mono text-[11px] uppercase tracking-widest text-[#F5F3EF]/70 hover:text-white hover:border-[#FF4D00]/50 transition-colors duration-300 inline-flex items-center gap-2"
          >
            <ArrowIcon direction="left" className="w-3 h-3" />
            Back to the shop
          </Link>
        </div>
      </div>
    </main>
  );
}
