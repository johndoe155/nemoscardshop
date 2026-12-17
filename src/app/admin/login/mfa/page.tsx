"use client";

import { ArrowIcon } from "@/components/ui/ArrowIcon";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { FormNotice } from "@/components/forms/Field";

export default function MfaPage() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/mfa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || "That code didn’t match — try the latest one.");
      }
      router.replace("/admin");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#080808] flex items-center justify-center px-6">
      <div className="w-full max-w-[440px] p-8 md:p-10 bg-[#0F0F0F] border border-[#2A2A2A] space-y-6">
        <div className="flex items-center gap-3">
          <span className="font-mono text-[10px] tracking-[0.3em] text-[#FF4D00]">SECURITY</span>
          <div className="w-8 h-[1px] bg-[#FF4D00]" />
          <span className="font-mono text-[10px] text-[#F5F3EF]/30">TWO-FACTOR AUTH</span>
        </div>

        <h1 className="font-display font-black text-[24px] uppercase tracking-tight">
          Enter 6-Digit Code
        </h1>

        <p className="font-body text-[13px] text-[#F5F3EF]/60 leading-relaxed">
          Open your authenticator app (Google Authenticator, 1Password, or Authy) and provide the current 6-digit TOTP code.
        </p>

        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          {error && <FormNotice tone="error" title="That didn’t work">{error}</FormNotice>}

          <div className="space-y-2">
            <label htmlFor="mfa-code" className="block font-mono text-[10px] tracking-widest uppercase text-[#F5F3EF]/60">
              Authenticator Code
            </label>
            <input
              id="mfa-code"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              autoFocus
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              placeholder="123456"
              className="w-full h-12 px-4 bg-[#141414] border border-[#2A2A2A] font-mono text-[18px] tracking-[0.3em] text-center text-[#F5F3EF] focus:border-[#FF4D00]/70 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={loading || code.length < 6}
            className="w-full h-12 flex items-center justify-center font-bold tracking-widest uppercase text-[12px] bg-[#FF4D00] text-white hover:bg-[#FF4D00]/80 disabled:opacity-50 transition-colors"
          >
            {loading ? "Verifying..." : <>Verify Code<ArrowIcon direction="right" className="ml-2" /></>}
          </button>
        </form>
      </div>
    </main>
  );
}
