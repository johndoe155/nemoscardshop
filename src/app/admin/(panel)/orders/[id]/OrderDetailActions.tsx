"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FormNotice } from "@/components/forms/Field";
import { Select } from "@/components/picker/Select";
import { useConfirm } from "@/components/picker/ConfirmProvider";
import { formatCents } from "@/lib/pricing/catalog";
import { isTerminal, label as statusLabel, nextStatuses } from "@/lib/orders/machine";
import type { OrderStatus } from "@/lib/db/database.types";
import { REFUND_REASONS, type RefundReason } from "@/lib/validators";
import type { ShippoRate } from "@/lib/shipping/shippo";

interface Props {
  orderId: string;
  currentStatus: OrderStatus;
  paymentStatus: string;
  totalCents: number;
  /** What is still refundable (total minus everything already refunded). */
  refundableCents: number;
  reviewRequired: boolean;
  reviewReason: string | null;
  labelUrl: string | null;
  trackingNumber: string | null;
  trackingCarrier: string | null;
  shippoConfigured: boolean;
  isOwner: boolean;
}

const CARRIERS = [
  { value: "usps", label: "USPS" },
  { value: "ups", label: "UPS" },
  { value: "dhl_express", label: "DHL" },
  { value: "fedex", label: "FedEx" },
];

/**
 * The reasons come from the schema the API validates with (`REFUND_REASONS`), never from a
 * hand-written list: a control that offers a value the endpoint rejects is a button that only
 * produces an error.
 */
const REFUND_REASON_LABELS: Record<RefundReason, string> = {
  requested_by_customer: "Requested by customer",
  duplicate: "Duplicate charge",
  fraudulent: "Fraudulent",
  abandoned: "Abandoned order",
};

interface RatePreview {
  rates: ShippoRate[];
  addressWarnings: string[];
  excludedRates: number;
  parcelCount: number;
  unitsPerParcel: number;
  totalWeightLb: number;
  alreadyLabeled: boolean;
}

const apiError = (data: unknown, fallback: string): string =>
  (data as { error?: { message?: string } } | null)?.error?.message ?? fallback;

const dollarsToCents = (value: string): number | null => {
  const dollars = Number(value);
  if (!Number.isFinite(dollars)) return null;
  const cents = Math.round(dollars * 100);
  return Number.isInteger(cents) ? cents : null;
};

export function OrderDetailActions({
  orderId,
  currentStatus,
  paymentStatus,
  totalCents,
  refundableCents,
  reviewRequired,
  reviewReason,
  labelUrl,
  trackingNumber,
  trackingCarrier,
  shippoConfigured,
  isOwner,
}: Props) {
  const router = useRouter();
  const confirm = useConfirm();

  const [carrier, setCarrier] = useState(trackingCarrier ?? "usps");
  const [trackingDraft, setTrackingDraft] = useState("");
  const [statusNote, setStatusNote] = useState("");
  const [note, setNote] = useState("");
  const [refundDollars, setRefundDollars] = useState((refundableCents / 100).toFixed(2));
  const [refundReason, setRefundReason] = useState<RefundReason>(REFUND_REASONS[0]);
  const [refundNote, setRefundNote] = useState("");
  const [preview, setPreview] = useState<RatePreview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  // The status comes from the server row: every mutation below ends in `router.refresh()`, so the
  // legal-transition list is always derived from what the database (and its trigger) will accept.
  const status = currentStatus;
  const transitions = nextStatuses(status);
  const terminal = isTerminal(status);
  const readyToShip = status === "in_production";
  const alreadyShipped = status === "shipped" || status === "delivered";
  const canRefund = isOwner && refundableCents > 0 && (paymentStatus === "paid" || paymentStatus === "partially_refunded");

  const run = async (key: string, action: () => Promise<string>) => {
    setBusy(key);
    setMessage(null);
    try {
      const text = await action();
      setMessage({ tone: "success", text });
      router.refresh();
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const handleUpdateStatus = async (next: OrderStatus) => {
    if (next === "cancelled") {
      const ok = await confirm({
        title: "Cancel this order?",
        body:
          refundableCents > 0
            ? `Stripe refunds the remaining ${formatCents(refundableCents)} first; if the refund fails the order is NOT cancelled. Any stock it held goes back on the shelf.`
            : "The order is closed and any stock it held goes back on the shelf. There is nothing left to refund.",
        confirmLabel: "Cancel order",
        tone: "danger",
      });
      if (!ok) return;
    }
    const noteText = statusNote.trim();
    await run(`status:${next}`, async () => {
      const res = await fetch(`/api/admin/orders/${orderId}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next, ...(noteText ? { note: noteText } : {}) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "Couldn’t move the order — try again."));
      setStatusNote("");
      return `Status changed to ${statusLabel(next)}.`;
    });
  };

  const handleClearReview = async () => {
    await run("review", async () => {
      const res = await fetch(`/api/admin/orders/${orderId}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clearReview: true, note: "Checked from the order page" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "Couldn’t clear the hold — try again."));
      return "Review hold cleared.";
    });
  };

  const handlePreviewRates = async (refreshRates: boolean) => {
    await run("preview", async () => {
      const res = await fetch(`/api/admin/orders/${orderId}/label${refreshRates ? "?create=1" : ""}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "Could not fetch rates"));
      setPreview({
        rates: data.rates ?? [],
        addressWarnings: data.addressWarnings ?? [],
        excludedRates: data.excludedRates ?? 0,
        parcelCount: data.parcelCount ?? 1,
        unitsPerParcel: data.unitsPerParcel ?? 1,
        totalWeightLb: data.totalWeightLb ?? 0,
        alreadyLabeled: Boolean(data.alreadyLabeled),
      });
      return (data.rates ?? []).length > 0 ? `Showing ${data.rates.length} rate${data.rates.length === 1 ? "" : "s"}.` : "Shippo returned no suitable rate for this address.";
    });
  };

  const handleBuyLabel = async () => {
    const ok = await confirm({
      title: "Purchase shipping label?",
      body: "The cheapest suitable rate is bought through Shippo right now and the order is marked shipped. This cannot be undone from here.",
      confirmLabel: "Purchase label",
    });
    if (!ok) return;
    await run("label", async () => {
      const res = await fetch(`/api/admin/orders/${orderId}/label`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "Couldn’t buy the label — try again."));
      setPreview(null);
      return `Label purchased. Tracking: ${data.label?.trackingNumber ?? data.order?.tracking_number ?? "see the order"}.`;
    });
  };

  const handleSetTracking = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = trackingDraft.trim();
    if (!trimmed) return;
    await run("tracking", async () => {
      const res = await fetch(`/api/admin/orders/${orderId}/tracking`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ carrier, trackingNumber: trimmed }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "Couldn’t save that tracking — try again."));
      setTrackingDraft("");
      return alreadyShipped ? "Tracking updated." : "Tracking saved, order shipped and customer notified.";
    });
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = note.trim();
    if (!trimmed) return;
    await run("note", async () => {
      const res = await fetch(`/api/admin/orders/${orderId}/note`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: trimmed }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "Couldn’t post that note — try again."));
      setNote("");
      return "Staff note added to the internal timeline.";
    });
  };

  const handleRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountCents = dollarsToCents(refundDollars);
    if (amountCents === null || amountCents <= 0 || amountCents > refundableCents) {
      setMessage({ tone: "error", text: `Enter an amount between $0.01 and ${formatCents(refundableCents)}.` });
      return;
    }
    const ok = await confirm({
      title: amountCents === refundableCents ? "Refund the rest of this order?" : "Issue a partial refund?",
      body: `${formatCents(amountCents)} goes back to the customer's card through Stripe and cannot be undone.`,
      confirmLabel: `Refund ${formatCents(amountCents)}`,
      tone: "danger",
    });
    if (!ok) return;
    const noteText = refundNote.trim();
    await run("refund", async () => {
      const res = await fetch(`/api/admin/orders/${orderId}/refund`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountCents, reason: refundReason, ...(noteText ? { note: noteText } : {}) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "The refund didn’t go through — try again."));
      setRefundNote("");
      return `${formatCents(amountCents)} refunded through Stripe.`;
    });
  };

  const shippingLocked = !readyToShip && !alreadyShipped;

  return (
    <div className="space-y-6">
      {message && <FormNotice tone={message.tone} title={message.tone === "error" ? "That didn’t work" : "All done"}>{message.text}</FormNotice>}

      {reviewRequired && (
        <div className="p-6 bg-[#FF4D00]/10 border border-[#FF4D00] space-y-3 font-mono text-[12px]">
          <h3 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans text-[#FF4D00]">
            This order is on hold
          </h3>
          <p className="text-[11px] text-[#F5F3EF]/80">
            {reviewReason || "Flagged for review during payment reconciliation."}
          </p>
          <p className="text-[10px] text-[#F5F3EF]/50">
            Production, shipping and labels are blocked until an owner checks the payment and clears the hold.
          </p>
          {isOwner ? (
            <button
              type="button"
              onClick={handleClearReview}
              disabled={busy !== null}
              className="w-full h-9 bg-[#FF4D00] text-white uppercase text-[10px] tracking-wider font-bold hover:bg-[#FF4D00]/80 disabled:opacity-40"
            >
              {busy === "review" ? "Clearing…" : "I have checked this order — clear the hold"}
            </button>
          ) : (
            <p className="text-[10px] uppercase tracking-wider text-[#F5F3EF]/40">Only an owner can clear this.</p>
          )}
        </div>
      )}

      {/* Change Job Status — only the transitions the state machine (and the DB trigger) allow. */}
      <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-display font-bold text-[16px] uppercase tracking-tight">
            Progress Slab Status
          </h3>
          <span className="px-2 py-0.5 bg-[#FF4D00] text-white font-mono text-[10px] uppercase tracking-wider font-bold">
            {statusLabel(status)}
          </span>
        </div>

        {terminal ? (
          <p className="font-mono text-[11px] text-[#F5F3EF]/40">
            This order is {statusLabel(status).toLowerCase()} and can’t move again. Add a staff note below instead.
          </p>
        ) : (
          <>
            <textarea
              value={statusNote}
              onChange={(e) => setStatusNote(e.target.value)}
              rows={2}
              maxLength={2000}
              placeholder="Optional note for this change (kept on the order timeline)…"
              aria-label="Note for this status change"
              className="w-full p-2 bg-[#141414] border border-[#2A2A2A] font-mono text-[11px] text-[#F5F3EF]"
            />
            <div className="grid grid-cols-2 gap-2">
              {transitions.map((next) => (
                <button
                  key={next}
                  type="button"
                  disabled={busy !== null}
                  onClick={() => handleUpdateStatus(next)}
                  className={`h-9 px-3 font-mono text-[10px] uppercase tracking-wider border transition-colors disabled:opacity-40 ${
                    next === "cancelled"
                      ? "bg-[#141414] border-[#FF4D00]/30 text-[#FF4D00] hover:bg-[#FF4D00]/10"
                      : "bg-[#141414] border-[#2A2A2A] text-[#F5F3EF]/70 hover:border-[#FF4D00]/50"
                  }`}
                >
                  {busy === `status:${next}` ? "Saving…" : next === "cancelled" ? "Cancel order" : `Move to ${statusLabel(next)}`}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Fulfill & Ship */}
      <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] space-y-4 font-mono text-[12px]">
        <h3 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans">
          Fulfill &amp; Ship
        </h3>

        {shippingLocked ? (
          <p className="text-[11px] text-[#F5F3EF]/40">
            Labels and tracking unlock once this order is In production; the timeline only allows shipping from there.
          </p>
        ) : null}

        {trackingNumber ? (
          <div className="text-[11px] text-[#F5F3EF]/60">
            On file: <span className="text-[#F5F3EF] tracking-wider">{trackingNumber}</span>
            {trackingCarrier ? <span className="text-[#F5F3EF]/40"> • {trackingCarrier.toUpperCase()}</span> : null}
          </div>
        ) : null}

        {labelUrl ? (
          <a
            href={labelUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="block text-center text-[11px] text-[#00E5FF] hover:underline"
          >
            Open purchased label (PDF)
          </a>
        ) : null}

        {readyToShip && !labelUrl && shippoConfigured ? (
          <div className="space-y-3">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handlePreviewRates(false)}
                disabled={busy !== null || reviewRequired}
                className="flex-1 h-9 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF]/70 uppercase text-[10px] tracking-wider hover:border-[#00E5FF]/50 disabled:opacity-40"
              >
                {busy === "preview" ? "Checking…" : "Preview rates"}
              </button>
              {preview ? (
                <button
                  type="button"
                  onClick={() => handlePreviewRates(true)}
                  disabled={busy !== null || reviewRequired}
                  className="h-9 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF]/50 uppercase text-[10px] tracking-wider hover:text-white disabled:opacity-40"
                >
                  Refresh
                </button>
              ) : null}
            </div>

            {preview ? (
              <div className="border border-[#1A1A1A] bg-[#141414] divide-y divide-[#1F1F1F]">
                {preview.addressWarnings.length > 0 ? (
                  <div className="p-3 bg-[#FF4D00]/10 text-[11px] text-[#FF4D00] space-y-1">
                    <div className="uppercase tracking-widest text-[10px] font-bold">Address warnings</div>
                    {preview.addressWarnings.map((warning) => (
                      <div key={warning}>{warning}</div>
                    ))}
                  </div>
                ) : null}
                <div className="px-3 py-2 text-[10px] uppercase tracking-wider text-[#F5F3EF]/40">
                  {preview.parcelCount} parcel{preview.parcelCount === 1 ? "" : "s"} • {preview.totalWeightLb} lb
                  {preview.excludedRates > 0 ? ` • ${preview.excludedRates} unsuitable rate${preview.excludedRates === 1 ? "" : "s"} hidden` : ""}
                </div>
                {preview.rates.length === 0 ? (
                  <div className="px-3 py-3 text-[11px] text-[#F5F3EF]/50">No suitable rate. Enter tracking manually.</div>
                ) : (
                  preview.rates.map((rate) => (
                    <div key={rate.id} className="px-3 py-2 flex items-center justify-between gap-3 text-[11px]">
                      <span className="text-[#F5F3EF]/70">
                        {rate.provider} • {rate.service}
                        {rate.estimatedDays ? <span className="text-[#F5F3EF]/40"> • {rate.estimatedDays}d</span> : null}
                      </span>
                      <span className="text-[#F5F3EF] tabular">
                        {formatCents(rate.amountCents)} {rate.currency}
                      </span>
                    </div>
                  ))
                )}
              </div>
            ) : null}

            {isOwner ? (
              <button
                type="button"
                onClick={handleBuyLabel}
                disabled={busy !== null || reviewRequired || Boolean(preview?.alreadyLabeled)}
                className="w-full h-10 bg-[#00E5FF]/20 border border-[#00E5FF]/50 text-[#00E5FF] font-bold uppercase tracking-wider text-[11px] hover:bg-[#00E5FF]/30 transition-colors disabled:opacity-40"
              >
                {busy === "label" ? "Purchasing…" : "⚡ Buy Cheapest Label"}
              </button>
            ) : (
              <p className="text-[10px] uppercase tracking-wider text-[#F5F3EF]/40">Only an owner can purchase a label.</p>
            )}
          </div>
        ) : null}

        {readyToShip && !shippoConfigured ? (
          <p className="text-[11px] text-[#F5F3EF]/40">Shippo isn’t configured here, so enter the carrier’s tracking number below.</p>
        ) : null}

        {!shippingLocked ? (
          <form onSubmit={handleSetTracking} className="space-y-3 pt-2 border-t border-[#1F1F1F]">
            <div className="text-[10px] uppercase text-[#F5F3EF]/40">
              {alreadyShipped ? "Correct the tracking number:" : "Or enter existing tracking:"}
            </div>
            <div className="flex gap-2">
              <Select
                label="Carrier"
                size="compact"
                value={carrier}
                onValueChange={setCarrier}
                options={CARRIERS}
                panelMinWidth={152}
                className="w-[112px] shrink-0"
              />
              <input
                value={trackingDraft}
                onChange={(e) => setTrackingDraft(e.target.value)}
                placeholder="Tracking number…"
                aria-label="Tracking number"
                className="flex-1 h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[11px] text-[#F5F3EF]"
              />
            </div>
            <button
              type="submit"
              disabled={busy !== null || !trackingDraft.trim() || reviewRequired}
              className="w-full h-9 bg-[#1A1A1A] border border-[#2A2A2A] text-[#F5F3EF] uppercase text-[10px] tracking-wider hover:border-[#FF4D00]/50 disabled:opacity-40"
            >
              {busy === "tracking" ? "Saving…" : alreadyShipped ? "Update Tracking" : "Save Tracking & Notify Customer"}
            </button>
          </form>
        ) : null}
      </div>

      {/* Internal Staff Note */}
      <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] space-y-3 font-mono text-[12px]">
        <h3 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans">
          Add Staff Note
        </h3>
        <p className="text-[10px] text-[#F5F3EF]/40">Internal only: customers never see staff notes.</p>

        <form onSubmit={handleAddNote} className="space-y-3">
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder="Production notes, defect check, special requests…"
            className="w-full p-2 bg-[#141414] border border-[#2A2A2A] text-[11px] text-[#F5F3EF]"
          />
          <button
            type="submit"
            disabled={busy !== null || !note.trim()}
            className="w-full h-9 bg-[#1A1A1A] border border-[#2A2A2A] text-[#F5F3EF] uppercase text-[10px] tracking-wider hover:border-[#FF4D00]/50 disabled:opacity-40"
          >
            {busy === "note" ? "Posting…" : "Post Internal Note"}
          </button>
        </form>
      </div>

      {/* Stripe Refund — owner only, full or partial, against what is still refundable. */}
      {canRefund ? (
        <div className="p-6 bg-[#0F0F0F] border border-[#FF4D00]/30 space-y-3 font-mono text-[12px]">
          <h3 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans text-[#FF4D00]">
            Issue Stripe Refund
          </h3>
          <p className="text-[10px] text-[#F5F3EF]/50">
            {formatCents(refundableCents)} of {formatCents(totalCents)} is still refundable. A full refund cancels the order and
            returns its stock; a partial refund leaves it open.
          </p>

          <form onSubmit={handleRefund} className="space-y-3">
            <div>
              <label htmlFor="refund-amount" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
                Amount (USD)
              </label>
              <input
                id="refund-amount"
                type="number"
                inputMode="decimal"
                min="0.01"
                max={(refundableCents / 100).toFixed(2)}
                step="0.01"
                value={refundDollars}
                onChange={(e) => setRefundDollars(e.target.value)}
                className="w-full h-9 px-3 bg-[#141414] border border-[#2A2A2A] text-[11px] text-[#F5F3EF] tabular"
              />
            </div>
            <div>
              <span className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">Reason</span>
              <Select
                label="Refund reason"
                size="compact"
                value={refundReason}
                onValueChange={(value) => setRefundReason(value as RefundReason)}
                options={REFUND_REASONS.map((value) => ({ value, label: REFUND_REASON_LABELS[value] }))}
                panelMinWidth={220}
              />
            </div>
            <div>
              <label htmlFor="refund-note" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
                Note (optional, internal)
              </label>
              <input
                id="refund-note"
                value={refundNote}
                onChange={(e) => setRefundNote(e.target.value)}
                maxLength={1000}
                placeholder="What was agreed with the customer?"
                className="w-full h-9 px-3 bg-[#141414] border border-[#2A2A2A] text-[11px] text-[#F5F3EF]"
              />
            </div>
            <button
              type="submit"
              disabled={busy !== null}
              className="w-full h-9 bg-[#FF4D00]/20 border border-[#FF4D00]/50 text-[#FF4D00] uppercase text-[10px] tracking-wider hover:bg-[#FF4D00]/30 font-bold disabled:opacity-40"
            >
              {busy === "refund" ? "Refunding…" : "Refund through Stripe"}
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
