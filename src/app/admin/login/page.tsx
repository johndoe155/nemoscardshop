"use client";

import { ArrowIcon } from "@/components/ui/ArrowIcon";
import { useState } from "react";
import { FormNotice } from "@/components/forms/Field";
import { Turnstile } from "@/components/forms/Turnstile";
import { usePublicConfig } from "@/lib/usePublicConfig";

export default function AdminLoginPage() {
  const config = usePublicConfig();
  // The widget only renders when the deployment has a site key. The server still decides: without
  // a secret key in production it answers 503 rather than accepting an unprotected sign-in request.
  const turnstileSiteKey = config?.turnstileEnabled && config.turnstileSiteKey ? config.turnstileSiteKey : null;

  const [email, setEmail] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError("Enter your staff email address.");
      return;
    }
    if (turnstileSiteKey && !turnstileToken) {
      setError("Complete the spam check, then send the link.");
      return;
    }
    setLoading(true);

    try {
      const res = await fetch("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // `turnstileToken` is what `/api/auth/magic-link` verifies before it will queue a link. The
        // page used to post `{ email }` alone, so every sign-in attempt in production was rejected
        // with "Please complete the spam check" (or a 503 when no secret key was configured).
        body: JSON.stringify({ email: email.trim(), turnstileToken: turnstileToken || undefined }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error?.message || "Couldn’t send the magic link — try again.");
      }
      setSent(true);
    } catch (err) {
      setError((err as Error).message);
      // A Turnstile token is single-use: a rejected attempt needs a fresh challenge before retry.
      setTurnstileToken("");
      setTurnstileReset((k) => k + 1);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#080808] flex items-center justify-center px-6">
      <div className="w-full max-w-[440px] p-8 md:p-10 bg-[#0F0F0F] border border-[#2A2A2A] space-y-6">
        <div className="flex items-center gap-3">
          <span className="font-mono text-[10px] tracking-[0.3em] text-[#FF4D00]">RESTRICTED</span>
          <div className="w-8 h-[1px] bg-[#FF4D00]" />
          <span className="font-mono text-[10px] text-[#F5F3EF]/30">ADMINISTRATIVE ACCESS</span>
        </div>

        <h1 className="font-display font-black text-[28px] uppercase tracking-tight">
          Nemo&apos;s Command
        </h1>

        {sent ? (
          <div className="space-y-4">
            <FormNotice tone="success" title="Check your inbox">
              Magic link sent! Check your email inbox for the single-use sign-in link.
            </FormNotice>
            <p className="font-mono text-[11px] text-[#F5F3EF]/40">
              The link is valid for 15 minutes. You can close this tab or follow the link in your email.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-5">
            {error && <FormNotice tone="error" title="That didn’t work">{error}</FormNotice>}

            <div className="space-y-2">
              <label htmlFor="admin-email" className="block font-mono text-[10px] tracking-widest uppercase text-[#F5F3EF]/60">
                Staff Email Address
              </label>
              <input
                id="admin-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nemo@nemoscardshop.us"
                className="w-full h-12 px-4 bg-[#141414] border border-[#2A2A2A] font-mono text-[13px] text-[#F5F3EF] focus:border-[#FF4D00]/70 focus:outline-none"
              />
            </div>

            {turnstileSiteKey ? (
              <Turnstile
                siteKey={turnstileSiteKey}
                onToken={setTurnstileToken}
                onExpire={() => setTurnstileToken("")}
                onError={() => setTurnstileToken("")}
                resetKey={turnstileReset}
              />
            ) : null}

            <button
              type="submit"
              disabled={loading || Boolean(turnstileSiteKey && !turnstileToken)}
              className="w-full h-12 flex items-center justify-center font-bold tracking-widest uppercase text-[12px] bg-[#FF4D00] text-white hover:bg-[#FF4D00]/80 disabled:opacity-50 transition-colors"
            >
              {loading ? "Sending the link…" : <>Send Magic Link<ArrowIcon direction="right" className="ml-2" /></>}
            </button>

            <div className="pt-2 text-center">
              <span className="font-mono text-[10px] text-[#F5F3EF]/30 tracking-widest uppercase">
                Allowlist enforced • 2FA supported
              </span>
            </div>
          </form>
        )}
      </div>
    </main>
  );
}
