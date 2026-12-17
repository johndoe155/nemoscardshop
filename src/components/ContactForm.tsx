"use client";

import { useState, type FormEvent } from "react";
import { MagneticButton } from "./ui/MagneticButton";
import { FormNotice, Honeypot, TextAreaField, TextField } from "./forms/Field";
import { Turnstile } from "./forms/Turnstile";
import { usePublicConfig } from "@/lib/usePublicConfig";
import { clientValidate } from "@/lib/useJsonSubmit";
import { contactSchema } from "@/lib/validators";

type Status = "idle" | "submitting" | "success" | "error";

export function ContactForm({ initialOrderNumber = "", supportEmail }: { initialOrderNumber?: string; supportEmail: string }) {
  const config = usePublicConfig();
  const turnstileSiteKey = config?.turnstileEnabled && config.turnstileSiteKey ? config.turnstileSiteKey : null;

  const [form, setForm] = useState({ name: "", email: "", orderNumber: initialOrderNumber, subject: "", message: "" });
  const [website, setWebsite] = useState("");
  const [token, setToken] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [lock, setLock] = useState(false);

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((p) => ({ ...p, [key]: "" }));
  };
  const err = (k: string) => errors[k] || null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (lock) return;
    const payload = { ...form, turnstileToken: token || undefined, website };
    const clientErrors = clientValidate(contactSchema, payload);
    if (clientErrors) {
      setErrors(clientErrors);
      setStatus("error");
      setMessage(null);
      return;
    }
    setLock(true);
    setStatus("submitting");
    setMessage(null);
    setErrors({});
    try {
      const res = await fetch("/api/contact", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const data = (await res.json().catch(() => null)) as { reference?: string; error?: { message?: string; fields?: Record<string, string> | null; details?: Record<string, string> | null } } | null;
      if (!res.ok) {
        setErrors(data?.error?.fields ?? data?.error?.details ?? {});
        setMessage(data?.error?.message ?? "Your message didn’t send. Give it another try?");
        setStatus("error");
        setToken("");
        setResetKey((k) => k + 1);
        return;
      }
      setReference(data?.reference ?? null);
      setForm({ name: "", email: "", orderNumber: "", subject: "", message: "" });
      setToken("");
      setResetKey((k) => k + 1);
      setStatus("success");
    } catch {
      setMessage("Connection blip, so your message didn’t send. Try again?");
      setStatus("error");
    } finally {
      setLock(false);
    }
  };

  if (status === "success") {
    return (
      <div className="border border-[#1A1A1A] bg-[#080808] p-6 md:p-8 space-y-5">
        <FormNotice tone="success" title="Message sent: it’s with Nemo">
          Thanks, it&apos;s in the inbox{reference ? ` (ref ${reference})` : ""}. Nemo answers every single one, usually within a day.
        </FormNotice>
        <button type="button" onClick={() => setStatus("idle")} className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 hover:text-[#F5F3EF] transition-colors">
          SEND ANOTHER ONE
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="relative border border-[#1A1A1A] bg-[#080808] p-6 md:p-8 space-y-4">
      <div className="grid md:grid-cols-2 gap-4">
        <TextField label="Name" autoComplete="name" value={form.name} onChange={set("name")} error={err("name")} required />
        <TextField label="Email" type="email" inputMode="email" autoComplete="email" value={form.email} onChange={set("email")} placeholder="you@wallet.com" error={err("email")} required />
      </div>
      <div className="grid md:grid-cols-2 gap-4">
        <TextField
          label="Order number"
          hint="if it’s about an order"
          value={form.orderNumber}
          onChange={(e) => {
            setForm((f) => ({ ...f, orderNumber: e.target.value.toUpperCase() }));
            if (errors.orderNumber) setErrors((p) => ({ ...p, orderNumber: "" }));
          }}
          placeholder="NMO-XXXXXX"
          autoCapitalize="characters"
          spellCheck={false}
          error={err("orderNumber")}
        />
        <TextField label="Subject" hint="optional" value={form.subject} onChange={set("subject")} placeholder="A defect, a custom finish, wholesale…" error={err("subject")} />
      </div>
      <TextAreaField label="Message" value={form.message} onChange={set("message")} rows={6} placeholder="Tell us what happened. The more detail, the faster we can sort it." error={err("message")} required />

      <Honeypot value={website} onChange={setWebsite} />
      {turnstileSiteKey ? <Turnstile siteKey={turnstileSiteKey} onToken={setToken} onExpire={() => setToken("")} onError={() => setToken("")} resetKey={resetKey} /> : null}

      {status === "error" && message ? (
        <FormNotice tone="error" title="Didn’t send">
          {message}
        </FormNotice>
      ) : null}

      <MagneticButton type="submit" variant="light" size="lg" cursorLabel="SEND" className="w-full" disabled={status === "submitting"}>
        {status === "submitting" ? "Sending…" : "Send It"}
      </MagneticButton>
      <div className="font-mono text-[9px] text-center text-[#F5F3EF]/30">
        Prefer email? Write to <a href={`mailto:${supportEmail}`} className="text-[#F5F3EF]/60 hover:text-[#F5F3EF] transition-colors">{supportEmail}</a>. It lands in the same inbox.
      </div>
    </form>
  );
}
