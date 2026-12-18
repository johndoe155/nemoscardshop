"use client";

import { useState } from "react";
import { FormNotice } from "@/components/forms/Field";
import { useConfirm } from "@/components/picker/ConfirmProvider";
import { emailSchema } from "@/lib/validators";

interface HeldCounts {
  orders: number;
  messages: number;
  inquiries: number;
  subscriber: number;
}

const apiError = (data: unknown, fallback: string): string =>
  (data as { error?: { message?: string } } | null)?.error?.message ?? fallback;

const ERASURE_LABELS: Record<string, string> = {
  ordersAnonymised: "orders anonymised",
  subscriberDeleted: "subscriber removed",
  messagesAnonymised: "messages anonymised",
  inquiriesAnonymised: "inquiries anonymised",
  artworkQueued: "artwork files queued for deletion",
  waitlistDeleted: "waitlist signups deleted",
  checkoutCartsDeleted: "abandoned carts deleted",
  emailsDeleted: "queued emails deleted",
  auditRowsRedacted: "audit rows redacted",
};

/**
 * Data-subject access and erasure (GDPR/CCPA) for the shop owner.
 *
 * The API existed and had no screen: answering "send me everything you hold about me" meant
 * hand-writing a request. Export downloads a JSON file the owner can send on; erasure anonymises
 * the order ledger (kept for tax), removes the marketing rows and queues the artwork for deletion.
 * Both actions are recorded in the audit trail under a pseudonym, never the address itself.
 */
export function DataRequestsPanel() {
  const confirm = useConfirm();

  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [counts, setCounts] = useState<HeldCounts | null>(null);

  const requireEmail = (): string | null => {
    const trimmed = email.trim();
    if (!emailSchema.safeParse(trimmed).success) {
      setMessage({ tone: "error", text: "Enter the customer’s email address exactly as they gave it." });
      return null;
    }
    return trimmed;
  };

  const handleCheck = async () => {
    const address = requireEmail();
    if (!address) return;
    setBusy("check");
    setMessage(null);
    setCounts(null);
    try {
      const res = await fetch(`/api/admin/data-requests?email=${encodeURIComponent(address)}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "Couldn’t check that address."));
      setCounts(data.counts as HeldCounts);
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const handleExport = async () => {
    const address = requireEmail();
    if (!address) return;
    setBusy("export");
    setMessage(null);
    try {
      const res = await fetch("/api/admin/data-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: address, action: "export" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "The export didn’t run — try again."));
      const blob = new Blob([JSON.stringify(data.data, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `data-export-${address.replace(/[^a-z0-9]+/gi, "_")}-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setMessage({ tone: "success", text: `Export downloaded for ${address}. The download is logged in the audit trail.` });
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const handleErase = async () => {
    const address = requireEmail();
    if (!address) return;
    const ok = await confirm({
      title: `Erase ${address}?`,
      body: "Orders are anonymised but kept for tax records; the subscriber, waitlist, carts and queued emails are deleted and artwork is queued for deletion. This cannot be undone.",
      confirmLabel: "Erase this person’s data",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("erase");
    setMessage(null);
    try {
      const res = await fetch("/api/admin/data-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: address, action: "delete" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "The erasure didn’t run — try again."));
      const result = (data.result ?? {}) as Record<string, number | boolean>;
      const summary = Object.entries(ERASURE_LABELS)
        .map(([key, label]) => {
          const value = result[key];
          if (value === undefined || value === false || value === 0) return null;
          return `${value === true ? "1" : value} ${label}`;
        })
        .filter(Boolean)
        .join(", ");
      setCounts(null);
      setMessage({ tone: "success", text: summary ? `Erased ${address}: ${summary}.` : `Nothing was held for ${address}.` });
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="p-6 md:p-8 bg-[#0F0F0F] border border-[#1A1A1A] space-y-6 font-mono text-[12px]">
      <div>
        <h2 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans">Data-subject requests</h2>
        <p className="text-[11px] text-[#F5F3EF]/40 mt-1">
          Answer a subject access or erasure request without touching the database. Exports omit tracking keys and Stripe identifiers;
          erasure keeps the invoice, not the person.
        </p>
      </div>

      {message && <FormNotice tone={message.tone} title={message.tone === "error" ? "That didn’t work" : "All done"}>{message.text}</FormNotice>}

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[260px]">
          <label htmlFor="dsar-email" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
            Customer email
          </label>
          <input
            id="dsar-email"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="customer@example.com"
            className="w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] placeholder:text-[#F5F3EF]/25"
          />
        </div>
        <button
          type="button"
          onClick={handleCheck}
          disabled={busy !== null}
          className="h-10 px-5 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:text-white hover:border-[#FF4D00]/50 transition-colors disabled:opacity-40"
        >
          {busy === "check" ? "Checking…" : "Check what we hold"}
        </button>
        <button
          type="button"
          onClick={handleExport}
          disabled={busy !== null}
          className="h-10 px-5 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors disabled:opacity-40"
        >
          {busy === "export" ? "Preparing…" : "Export JSON"}
        </button>
        <button
          type="button"
          onClick={handleErase}
          disabled={busy !== null}
          className="h-10 px-5 border border-[#FF4D00]/30 text-[10px] uppercase tracking-widest text-[#FF4D00] hover:bg-[#FF4D00]/10 transition-colors disabled:opacity-40"
        >
          {busy === "erase" ? "Erasing…" : "Erase…"}
        </button>
      </div>

      {counts ? (
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: "Orders", value: counts.orders },
            { label: "Messages", value: counts.messages },
            { label: "Inquiries", value: counts.inquiries },
            { label: "Subscriber", value: counts.subscriber },
          ].map((entry) => (
            <div key={entry.label} className="p-3 bg-[#141414] border border-[#222]">
              <dt className="text-[10px] uppercase tracking-widest text-[#F5F3EF]/40">{entry.label}</dt>
              <dd className="font-display font-black text-[22px] text-[#F5F3EF] mt-1">{entry.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
