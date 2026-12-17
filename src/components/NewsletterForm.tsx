"use client";

import { useState, type FormEvent } from "react";
import { FormNotice, Honeypot } from "./forms/Field";
import { Turnstile } from "./forms/Turnstile";
import { usePublicConfig } from "@/lib/usePublicConfig";
import { clientValidate } from "@/lib/useJsonSubmit";
import { newsletterSchema } from "@/lib/validators";

type Status = "idle" | "submitting" | "done" | "error";

/**
 * Footer email capture → double opt-in. The visitor sees the same confirmation whether the address
 * is new or already subscribed, so the form can't be used to enumerate the list.
 */
export function NewsletterForm({ source = "footer" }: { source?: string }) {
  const config = usePublicConfig();
  const turnstileSiteKey = config?.turnstileEnabled && config.turnstileSiteKey ? config.turnstileSiteKey : null;

  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [token, setToken] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [lock, setLock] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (lock) return;
    const payload = { email, source, turnstileToken: token || undefined, website };
    const errs = clientValidate(newsletterSchema, payload);
    if (errs) {
      setFieldError(errs.email ?? "That email doesn’t look quite right");
      setStatus("error");
      return;
    }
    setFieldError(null);
    setLock(true);
    setStatus("submitting");
    try {
      const res = await fetch("/api/newsletter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const data = (await res.json().catch(() => null)) as { error?: { message?: string; fields?: Record<string, string> | null } } | null;
      if (!res.ok) {
        setMessage(data?.error?.fields?.email ?? data?.error?.message ?? "Couldn’t subscribe you just now. Try again in a moment?");
        setStatus("error");
        setToken("");
        setResetKey((k) => k + 1);
        return;
      }
      setEmail("");
      setToken("");
      setResetKey((k) => k + 1);
      setMessage("Check your inbox: tap the confirmation link and you’re in.");
      setStatus("done");
    } catch {
      setMessage("Connection blip. Try that once more?");
      setStatus("error");
    } finally {
      setLock(false);
    }
  };

  if (status === "done") {
    return (
      <div className="space-y-3">
        <FormNotice tone="success" title="One tap to go">{message}</FormNotice>
        <button type="button" onClick={() => setStatus("idle")} className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 hover:text-[#F5F3EF] transition-colors">
          USE A DIFFERENT ADDRESS
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="relative space-y-3">
      <div className="font-mono text-[9px] tracking-[0.2em] text-[#F5F3EF]/40">DROP ALERTS &amp; VAULT NEWS • ZERO SPAM, EVER</div>
      <div className="flex gap-2">
        <label htmlFor="newsletter-email" className="sr-only">
          Email address
        </label>
        <input
          id="newsletter-email"
          type="email"
          inputMode="email"
          autoComplete="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (fieldError) setFieldError(null);
          }}
          placeholder="you@wallet.com"
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? "newsletter-email-error" : undefined}
          className={`flex-1 min-w-0 h-10 px-3 bg-[#111] border font-mono text-[11px] text-[#F5F3EF] placeholder:text-[#F5F3EF]/20 outline-none transition-colors focus:border-[#FF4D00]/60 ${fieldError ? "border-[#FF4D00]" : "border-[#2A2A2A]"}`}
        />
        <button
          type="submit"
          disabled={status === "submitting"}
          className="h-10 px-4 bg-[#F5F3EF] text-[#080808] font-bold tracking-widest uppercase text-[11px] hover:text-white transition-colors disabled:opacity-60 magnetic-btn"
        >
          {status === "submitting" ? "Joining…" : "Join"}
        </button>
      </div>
      {fieldError ? (
        <p id="newsletter-email-error" role="alert" className="font-mono text-[10px] text-[#FF4D00]">
          {fieldError}
        </p>
      ) : null}
      {status === "error" && message ? (
        <p role="alert" className="font-mono text-[10px] text-[#FF4D00]">
          {message}
        </p>
      ) : null}
      {turnstileSiteKey ? <Turnstile siteKey={turnstileSiteKey} onToken={setToken} onExpire={() => setToken("")} onError={() => setToken("")} resetKey={resetKey} className="min-h-[0]" /> : null}
      <Honeypot value={website} onChange={setWebsite} />
    </form>
  );
}
