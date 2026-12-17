"use client";

import { useEffect, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { FormNotice } from "@/components/forms/Field";

function NewsletterConfirmContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");
  // Older emails (and any link a customer forwards) may still carry ?unsubscribe=1 on this address.
  // Honour it: acting on the confirmation page is a CAN-SPAM requirement, silently confirming
  // somebody who asked to be removed is not acceptable.
  const unsubscribe = ["1", "true", "yes"].includes((searchParams.get("unsubscribe") ?? "").toLowerCase());

  const [loading, setLoading] = useState(!token ? false : true);
  const [success, setSuccess] = useState(false);
  const [message, setMessage] = useState<string | null>(!token ? "This link is missing its confirmation code." : null);

  useEffect(() => {
    if (!token) {
      return;
    }

    let isMounted = true;

    fetch(`/api/newsletter/confirm?token=${encodeURIComponent(token)}${unsubscribe ? "&unsubscribe=1" : ""}`)
      .then((res) => res.json())
      .then((json) => {
        if (!isMounted) return;
        setLoading(false);
        if (json.ok) {
          setSuccess(true);
        } else {
          setMessage(json.error?.message || "That confirmation link is past its best-before date.");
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
  }, [token, unsubscribe]);

  return (
    <main className="relative z-10 min-h-screen bg-[#080808] px-6 md:px-12 xl:px-24 pt-32 pb-24">
      <div className="max-w-[600px] mx-auto space-y-6">
        <div className="flex items-center gap-3 mb-6">
          <span className="font-mono text-[10px] tracking-[0.3em] text-[#FF4D00]">NEWSLETTER</span>
          <div className="w-12 h-[1px] bg-[#FF4D00]" />
          <span className="font-mono text-[10px] text-[#F5F3EF]/30">{unsubscribe ? "UNSUBSCRIBE" : "DOUBLE OPT-IN"}</span>
        </div>

        {loading && (
          <div className="p-10 border border-[#2A2A2A] bg-[#111] text-center space-y-4">
            <div className="font-display font-bold text-[20px] uppercase tracking-tight">
              {unsubscribe ? "Taking you off the list…" : "Locking in your subscription…"}
            </div>
            <div className="w-6 h-6 border-2 border-[#FF4D00] border-t-transparent rounded-full animate-spin mx-auto mt-4" />
          </div>
        )}

        {!loading && success && (
          <div className="p-8 border border-[#2A2A2A] bg-[#0F0F0F] space-y-6">
            {unsubscribe ? (
              <FormNotice tone="success" title="You’re off the list">
                Done. No more newsletter emails from us. The vault door stays open if you change your mind.
              </FormNotice>
            ) : (
              <FormNotice tone="success" title="You’re in">
                Subscribed. Expect first looks at drops, finish previews before anyone else, and the occasional heads-up when a batch ships.
              </FormNotice>
            )}
            <div className="pt-2">
              <Link
                href="/"
                className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#F5F3EF] text-[#080808] hover:text-white transition-colors"
              >
                Back to Nemo&apos;s Card Shop
              </Link>
            </div>
          </div>
        )}

        {!loading && !success && (
          <div className="p-8 border border-[#2A2A2A] bg-[#0F0F0F] space-y-6">
            <FormNotice tone="error" title="That link didn’t work">
              {message || "This confirmation link is invalid or already used. Try subscribing again and we’ll send a fresh one."}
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

export default function NewsletterConfirmPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#080808] flex items-center justify-center font-mono text-[12px] text-[#F5F3EF]/40 tracking-widest uppercase">
          One sec, confirming…
        </div>
      }
    >
      <NewsletterConfirmContent />
    </Suspense>
  );
}
