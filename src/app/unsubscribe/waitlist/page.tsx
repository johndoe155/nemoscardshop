"use client";

import { useEffect, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { FormNotice } from "@/components/forms/Field";

/**
 * /unsubscribe/waitlist?token=…
 *
 * The visible opt-out link in every waitlist email (join confirmation and back-in-stock). The
 * one-click header in those emails points at the API instead; this page is for the person who
 * clicks the link in the body.
 */
function WaitlistUnsubscribeContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");

  const [loading, setLoading] = useState(!token ? false : true);
  const [success, setSuccess] = useState(false);
  const [message, setMessage] = useState<string | null>(!token ? "This link is missing its unsubscribe code." : null);

  useEffect(() => {
    if (!token) {
      return;
    }

    let isMounted = true;

    fetch(`/api/inventory/waitlist/unsubscribe?token=${encodeURIComponent(token)}`)
      .then((res) => res.json())
      .then((json) => {
        if (!isMounted) return;
        setLoading(false);
        if (json.ok) {
          setSuccess(true);
        } else {
          setMessage(json.error?.message || "That unsubscribe link has expired.");
        }
      })
      .catch((err) => {
        if (!isMounted) return;
        setLoading(false);
        setMessage((err as Error).message);
      });

    return () => {
      isMounted = false;
    };
  }, [token]);

  return (
    <main className="relative z-10 min-h-screen bg-[#080808] px-6 md:px-12 xl:px-24 pt-32 pb-24">
      <div className="max-w-[600px] mx-auto space-y-6">
        <div className="flex items-center gap-3 mb-6">
          <span className="font-mono text-[10px] tracking-[0.3em] text-[#FF4D00]">WAITLIST</span>
          <div className="w-12 h-[1px] bg-[#FF4D00]" />
          <span className="font-mono text-[10px] text-[#F5F3EF]/30">PREFERENCES</span>
        </div>

        {loading && (
          <div className="p-10 border border-[#2A2A2A] bg-[#111] text-center space-y-4">
            <div className="font-display font-bold text-[20px] uppercase tracking-tight">
              Taking you off the list…
            </div>
            <div className="w-6 h-6 border-2 border-[#FF4D00] border-t-transparent rounded-full animate-spin mx-auto mt-4" />
          </div>
        )}

        {!loading && success && (
          <div className="p-8 border border-[#2A2A2A] bg-[#0F0F0F] space-y-6">
            <FormNotice tone="success" title="You’re off the list">
              Done. We won’t email you about that piece again. If you change your mind, the waitlist form on the piece is right there.
            </FormNotice>
            <div className="pt-2">
              <Link
                href="/shop"
                className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#F5F3EF] text-[#080808] hover:text-white transition-colors"
              >
                Back to the Shop
              </Link>
            </div>
          </div>
        )}

        {!loading && !success && (
          <div className="p-8 border border-[#2A2A2A] bg-[#0F0F0F] space-y-6">
            <FormNotice tone="error" title="That link didn’t work">
              {message || "This unsubscribe link is invalid or expired. Email us and we’ll take care of it."}
            </FormNotice>
            <div className="pt-2">
              <Link
                href="/"
                className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#1A1A1A] text-[#F5F3EF] border border-[#2A2A2A]"
              >
                Back to the Shop
              </Link>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

export default function WaitlistUnsubscribePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#080808] flex items-center justify-center font-mono text-[12px] text-[#F5F3EF]/40 tracking-widest uppercase">
          One sec, updating your preferences…
        </div>
      }
    >
      <WaitlistUnsubscribeContent />
    </Suspense>
  );
}
