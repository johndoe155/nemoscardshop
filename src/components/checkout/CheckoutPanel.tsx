"use client";

import { ArrowIcon } from "@/components/ui/ArrowIcon";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { MagneticButton } from "@/components/ui/MagneticButton";
import { CheckboxField, FieldError, FormNotice, Honeypot, SelectField, TextField, labelClass } from "@/components/forms/Field";
import { Turnstile } from "@/components/forms/Turnstile";
import { usePublicConfig } from "@/lib/usePublicConfig";
import { clientValidate } from "@/lib/useJsonSubmit";
import { checkoutSchema } from "@/lib/validators";
import { countryOptions } from "@/lib/countries";
import { FINISH_LABELS, SLAB_SPECS, formatCents, perCardCents, type BaseSubFinishId, type FinishId, type SlabId } from "@/lib/pricing/catalog";
import type { Quote } from "@/lib/pricing/quote";

/** Alpha-2 rides along as the row's hint, so "US" or "DE" can be typed into the search. */
const COUNTRIES = countryOptions().map((c) => ({ value: c.code, label: c.name, hint: c.code }));

export interface CheckoutSelection {
  finish: FinishId;
  subFinish: BaseSubFinishId;
  slab: SlabId;
  quantity: number;
}

export interface CheckoutArtwork {
  id: string;
  name: string;
  collection: string;
  tokenId: string | null;
  contract: string | null;
  sourceKind: "upload" | "nft";
}

type PayStatus = "idle" | "submitting" | "redirecting" | "error";

const LEGAL_LINK = "underline decoration-[#FF4D00]/60 underline-offset-2 hover:text-[#F5F3EF] transition-colors";

/**
 * Forge step 4 — the real checkout panel.
 *
 * Collects contact + full shipping address, shows the server-computed breakdown (cards, shipping,
 * and the "no sales tax at checkout" note) plus the three required consents, then creates a Stripe
 * Checkout Session. The price
 * shown is whatever /api/quote returned for this selection + country — never a client constant.
 * Button is locked while submitting; errors render inline per field plus one summary notice.
 */
export function CheckoutPanel({
  selection,
  artwork,
  inventoryItemId,
  onBack,
}: {
  selection: CheckoutSelection;
  artwork: CheckoutArtwork | null;
  /** Shop stock this slab is being built from (see /shop). Sent per line so the server reserves it. */
  inventoryItemId?: string | null;
  onBack: () => void;
}) {
  const config = usePublicConfig();
  const turnstileSiteKey = config?.turnstileEnabled && config.turnstileSiteKey ? config.turnstileSiteKey : null;
  const checkoutAvailable = config ? config.checkoutEnabled : true;

  const [form, setForm] = useState({
    email: "",
    name: "",
    phone: "",
    line1: "",
    line2: "",
    city: "",
    state: "",
    postal: "",
    country: "US",
  });
  const [consent, setConsent] = useState({ terms: false, ip: false, refundPolicy: false });
  const [website, setWebsite] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [errors, setErrors] = useState<Record<string, string> | null>(null);
  const [status, setStatus] = useState<PayStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [idempotencyKey] = useState(() => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`));
  const lock = useRef(false);

  const [quoteRetry, setQuoteRetry] = useState(0);
  /**
   * Everything the quote depends on, as one string. The stored answer is tagged with the key it was
   * fetched for, so "which state are we in" is decided during render: an answer for an OLD key is
   * never shown next to a NEW selection, and the panel does not have to reset state inside the
   * effect (a synchronous setState there cascades renders).
   */
  const quoteKey = [selection.finish, selection.subFinish, selection.slab, selection.quantity, form.country, inventoryItemId ?? "", quoteRetry].join("|");
  const [quoteState, setQuoteState] = useState<{ key: string; status: "loading" | "ready" | "error"; quote: Quote | null }>({ key: "", status: "loading", quote: null });
  const quoteStatus = quoteState.key === quoteKey ? quoteState.status : "loading";

  // Server-computed price for the current selection + destination (debounced).
  //
  // Each request is aborted when the selection changes, so an older answer can never land on top of
  // a newer one, and the panel always knows whether the figure on screen is the CONFIRMED price for
  // this selection. A failed quote used to leave an estimate on screen with the Pay button live:
  // the customer only found out the real price (or a 409) after submitting.
  useEffect(() => {
    const controller = new AbortController();
    const t = setTimeout(() => {
      fetch("/api/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          finish: selection.finish,
          subFinish: selection.subFinish,
          slab: selection.slab,
          quantity: selection.quantity,
          country: form.country,
          // Ready-made stock is priced from the item (the figure on the shop card), not the forge
          // table — without this the panel quoted one number and Stripe charged another.
          ...(inventoryItemId ? { inventoryItemId } : {}),
        }),
      })
        .then(async (r) => {
          if (!r.ok) throw new Error("quote failed");
          return (await r.json()) as { quote: Quote };
        })
        .then((d) => {
          if (!controller.signal.aborted) setQuoteState({ key: quoteKey, status: "ready", quote: d.quote });
        })
        .catch(() => {
          if (!controller.signal.aborted) setQuoteState({ key: quoteKey, status: "error", quote: null });
        });
    }, 200);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [quoteKey, selection.finish, selection.subFinish, selection.slab, selection.quantity, form.country, inventoryItemId, quoteRetry]);

  const quote = quoteStatus === "ready" ? quoteState.quote : null;
  const quoteReady = quoteStatus === "ready";

  // Catalog estimate keeps the layout stable before the first quote lands. A ready-made piece has its
  // own price, so the forge table would be the wrong number: show "—" until the quote arrives.
  const estimateCents = useMemo(
    () => (inventoryItemId ? null : perCardCents(selection.finish, selection.slab, selection.quantity) * selection.quantity),
    [inventoryItemId, selection.finish, selection.slab, selection.quantity]
  );
  const cardsCents = quote?.cardsCents ?? estimateCents;
  const shippingCents = quote?.shippingCents ?? (form.country === "US" ? 0 : null);
  const totalCents = quote?.totalCents ?? (cardsCents === null ? null : shippingCents === null ? cardsCents : cardsCents + shippingCents);
  const unitCents = quote?.perCardCents ?? (estimateCents === null ? null : Math.round(estimateCents / selection.quantity));
  const money = (cents: number | null) => (cents === null ? "—" : formatCents(cents, { withCents: true }));

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    if (errors?.[key]) setErrors((prev) => (prev ? { ...prev, [key]: "" } : prev));
  };
  const setValue = (key: keyof typeof form) => (value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors?.[key]) setErrors((prev) => (prev ? { ...prev, [key]: "" } : prev));
  };

  const finishName = selection.finish === "base" && selection.subFinish !== "plain" ? `Base • ${selection.subFinish}` : FINISH_LABELS[selection.finish];
  const slabName = SLAB_SPECS[selection.slab].label;

  /**
   * What the summary calls the line.
   *
   * When a stock item is attached, the quote's first line IS the item (`<title> • ready to ship`),
   * so prefer it over the forge finish/slab label — otherwise a buyer who clicked "Buy now" on a
   * specific piece saw "Holo • Standard" above a total that was the piece's price.
   */
  const lineLabel = inventoryItemId && quote ? (quote.lines[0]?.label?.replace(/\s*•\s*ready to ship$/, "") ?? finishName) : finishName;
  const unitLabel = inventoryItemId ? "per piece" : "per card";

  const handlePay = async (e: FormEvent) => {
    e.preventDefault();
    if (lock.current) return;
    // A ready-made piece is already finished: there is nothing to upload, so only a FORGED line
    // needs artwork. This guard is what used to turn every /shop "Buy now" into a dead end.
    if (!artwork && !inventoryItemId) {
      setErrorMessage("We still need your artwork. Grab it in step 1 and come back.");
      setStatus("error");
      return;
    }
    // Never start a session from an estimate: the buyer has to see the price they will be charged.
    if (!quoteReady) {
      setErrorMessage(quoteStatus === "error" ? "We couldn’t confirm the price, so checkout is paused. Retry the price and then pay." : "We’re still confirming the price for this selection. One moment.");
      setStatus("error");
      return;
    }

    const payload = {
      ...selection,
      ...(artwork ? { artworkId: artwork.id } : {}),
      ...(inventoryItemId ? { inventoryItemId } : {}),
      ...form,
      line2: form.line2 || undefined,
      state: form.state || undefined,
      phone: form.phone || undefined,
      consent,
      idempotencyKey,
      turnstileToken: turnstileToken || undefined,
      website,
    };

    const clientErrors = clientValidate(checkoutSchema, payload);
    if (clientErrors) {
      setErrors(clientErrors);
      setStatus("error");
      setErrorMessage(null);
      setTurnstileToken("");
      setTurnstileReset((k) => k + 1);
      return;
    }

    lock.current = true;
    setStatus("submitting");
    setErrors(null);
    setErrorMessage(null);
    let redirecting = false;
    try {
      const res = await fetch("/api/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const data = (await res.json().catch(() => null)) as { url?: string; error?: { message?: string; fields?: Record<string, string> | null; details?: Record<string, string> | null } } | null;
      if (!res.ok || !data?.url) {
        const fields = data?.error?.fields ?? data?.error?.details ?? null;
        setErrors(fields);
        setErrorMessage(data?.error?.message ?? "We couldn’t start checkout. Give it another try.");
        setStatus("error");
        setTurnstileToken("");
        setTurnstileReset((k) => k + 1);
        return;
      }
      redirecting = true;
      setStatus("redirecting");
      window.location.assign(data.url);
    } catch {
      setErrorMessage("Connection blip, but nothing was charged. Check your signal and try again.");
      setStatus("error");
      setTurnstileToken("");
      setTurnstileReset((k) => k + 1);
    } finally {
      if (!redirecting) lock.current = false;
    }
  };

  const busy = status === "submitting" || status === "redirecting";
  const err = (k: string) => errors?.[k] || null;

  return (
    <form onSubmit={handlePay} noValidate className="relative">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-6">
        <h3 className="font-display font-bold text-[20px] tracking-tight uppercase">04. Almost Yours</h3>
        <span className="font-mono text-[10px] text-[#F5F3EF]/30 flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-[#FF4D00] animate-pulse" aria-hidden="true" />
          SECURE CHECKOUT • STRIPE{config?.stripeMode ? ` • ${config.stripeMode.toUpperCase()}` : ""}
        </span>
      </div>

      {inventoryItemId && (
        // The stock hold is invisible otherwise: if the item sold out between /shop and this panel,
        // the server answers 409 and the buyer would not know why. Say it up front.
        <div className="mb-6 border border-[#00E5FF]/30 bg-[#00E5FF]/5 px-4 py-3 font-mono text-[10px] uppercase tracking-widest text-[#00E5FF]">
          ● Building from shop stock: these units are held while you check out
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[1.15fr_0.85fr] gap-8">
        {/* ── Details ─────────────────────────────────────────────────────── */}
        <div className="space-y-4">
          <div className="grid grid-cols-1 min-[520px]:grid-cols-2 gap-4">
            <TextField label="Email" type="email" autoComplete="email" inputMode="email" placeholder="you@wallet.com" value={form.email} onChange={set("email")} error={err("email")} required />
            <TextField label="Full name" autoComplete="name" placeholder="Nemo Holder" value={form.name} onChange={set("name")} error={err("name")} required />
          </div>
          <TextField label="Phone" hint="for the carrier" type="tel" autoComplete="tel" placeholder="+1 555 010 2030" value={form.phone} onChange={set("phone")} error={err("phone")} />

          <div className="pt-2 border-t border-[#1A1A1A]" />
          <TextField label="Address line 1" autoComplete="address-line1" placeholder="Street address" value={form.line1} onChange={set("line1")} error={err("line1")} required />
          <TextField label="Address line 2" hint="optional" autoComplete="address-line2" placeholder="Apt, suite, unit" value={form.line2} onChange={set("line2")} error={err("line2")} />
          <div className="grid grid-cols-1 min-[520px]:grid-cols-2 gap-4">
            <TextField label="City" autoComplete="address-level2" value={form.city} onChange={set("city")} error={err("city")} required />
            <TextField label="State / Region" hint="optional" autoComplete="address-level1" value={form.state} onChange={set("state")} error={err("state")} />
          </div>
          <div className="grid grid-cols-1 min-[520px]:grid-cols-2 gap-4">
            <TextField label="Postal code" autoComplete="postal-code" value={form.postal} onChange={set("postal")} error={err("postal")} required />
            <SelectField label="Country" options={COUNTRIES} value={form.country} onValueChange={setValue("country")} error={err("country")} required />
          </div>

          {/* ── Consents (all required, all unticked by default) ───────────── */}
          <div className="pt-4 mt-2 border-t border-[#1A1A1A] space-y-3">
            <div className={labelClass}>Required before payment</div>
            <CheckboxField
              label={
                <>
                  I agree to the <a href="/terms" target="_blank" rel="noopener noreferrer" className={LEGAL_LINK} onClick={(e) => e.stopPropagation()}>Terms of Service</a>.
                </>
              }
              checked={consent.terms}
              onCheckedChange={(checked) => {
                setConsent((c) => ({ ...c, terms: checked }));
                if (errors?.["consent.terms"]) setErrors((p) => (p ? { ...p, "consent.terms": "" } : p));
              }}
              error={err("consent.terms")}
            />
            <CheckboxField
              label={
                <>
                  I confirm I own this NFT or hold the right (under the collection&apos;s license) to reproduce the artwork physically, per the <a href="/ip-policy" target="_blank" rel="noopener noreferrer" className={LEGAL_LINK} onClick={(e) => e.stopPropagation()}>IP / Rights Policy</a>.
                </>
              }
              checked={consent.ip}
              onCheckedChange={(checked) => {
                setConsent((c) => ({ ...c, ip: checked }));
                if (errors?.["consent.ip"]) setErrors((p) => (p ? { ...p, "consent.ip": "" } : p));
              }}
              error={err("consent.ip")}
            />
            <CheckboxField
              label={
                <>
                  I understand slabs are made to order: once production starts the order is generally non-refundable. See <a href="/shipping-returns#refunds" target="_blank" rel="noopener noreferrer" className={LEGAL_LINK} onClick={(e) => e.stopPropagation()}>Shipping &amp; Returns</a>.
                </>
              }
              checked={consent.refundPolicy}
              onCheckedChange={(checked) => {
                setConsent((c) => ({ ...c, refundPolicy: checked }));
                if (errors?.["consent.refundPolicy"]) setErrors((p) => (p ? { ...p, "consent.refundPolicy": "" } : p));
              }}
              error={err("consent.refundPolicy")}
            />
          </div>

          {turnstileSiteKey ? (
            <div className="pt-2">
              <Turnstile siteKey={turnstileSiteKey} onToken={setTurnstileToken} onExpire={() => setTurnstileToken("")} onError={() => setTurnstileToken("")} resetKey={turnstileReset} />
              <FieldError id="turnstile-error">{err("turnstile") ?? (turnstileSiteKey && !turnstileToken && status === "error" && errors?.turnstile ? errors.turnstile : null)}</FieldError>
            </div>
          ) : null}

          <Honeypot value={website} onChange={setWebsite} />

          {errorMessage ? (
            <FormNotice tone="error" title="Couldn’t get you to checkout">
              {errorMessage}
            </FormNotice>
          ) : null}
          {!checkoutAvailable ? (
            <FormNotice tone="info" title="Checkout is taking a nap">Payments aren’t wired up here just yet. Try again shortly.</FormNotice>
          ) : null}
          {quoteStatus === "error" ? (
            <FormNotice tone="error" title="We couldn’t confirm the price">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>Checkout is paused until we can price this selection, so you never pay a number you haven’t seen.</span>
                <button
                  type="button"
                  onClick={() => setQuoteRetry((n) => n + 1)}
                  className="px-3 py-1.5 bg-[#141414] border border-[#2A2A2A] font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF] hover:border-[#FF4D00]/50 transition-colors"
                >
                  Retry price
                </button>
              </div>
            </FormNotice>
          ) : null}

          <div className="flex gap-2 pt-2">
            <MagneticButton type="button" variant="dark" size="md" cursorLabel="BACK" onClick={onBack} disabled={busy}>
              <ArrowIcon direction="left" />Back
            </MagneticButton>
            <MagneticButton
              type="submit"
              variant="light"
              size="md"
              cursorLabel="PAY"
              className="flex-1 tabular"
              // A ready-made piece has no artwork to upload, and the button is only live once the
              // server has confirmed the price for exactly this selection.
              disabled={busy || !checkoutAvailable || (!artwork && !inventoryItemId) || !quoteReady}
            >
              {status === "submitting" ? "Opening secure checkout…" : status === "redirecting" ? "Redirecting to Stripe…" : `Pay Now — ${money(totalCents)}`}
            </MagneticButton>
          </div>
          <p className="font-mono text-[9px] leading-relaxed text-center text-[#F5F3EF]/30 tabular">
            You’ll type your card into Stripe’s own page, never here. {quote ? (quote.shippingKind === "free" ? "Free US shipping" : "Flat international shipping") : "Shipping"} • no sales tax is added at checkout.
          </p>
        </div>

        {/* ── Summary ─────────────────────────────────────────────────────── */}
        <aside className="lg:sticky lg:top-24 h-fit space-y-4">
          <div className="border border-[#1A1A1A] bg-[#0a0a0a]">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#1A1A1A]">
              <span className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/50">ORDER SUMMARY</span>
              {quoteReady ? (
                <span className="font-mono text-[9px] tracking-widest text-[#FF4D00]">● CONFIRMED PRICE</span>
              ) : (
                <span className="font-mono text-[9px] tracking-widest text-[#F5F3EF]/30">{quoteStatus === "error" ? "PRICE UNAVAILABLE" : "PRICING…"}</span>
              )}
            </div>

            {artwork ? (
              <div className="flex items-center gap-3 px-4 py-3 border-b border-[#1A1A1A]">
                <div className="w-10 h-10 shrink-0 border border-[#2A2A2A] bg-[#111] grid place-items-center font-mono text-[9px] text-[#F5F3EF]/40">
                  {artwork.sourceKind === "nft" ? "NFT" : "IMG"}
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-[13px] truncate">{artwork.name}</div>
                  <div className="font-mono text-[10px] text-[#F5F3EF]/50 truncate">
                    {artwork.collection}
                    {artwork.tokenId && artwork.tokenId !== "CUSTOM" ? ` • #${artwork.tokenId}` : ""}
                  </div>
                </div>
                <span className="ml-auto font-mono text-[9px] px-1.5 py-0.5 bg-[#1A1A1A] text-[#F5F3EF]/50 shrink-0">ARTWORK LOCKED IN</span>
              </div>
            ) : inventoryItemId ? (
              <div className="px-4 py-3 border-b border-[#1A1A1A] font-mono text-[10px] text-[#00E5FF]">
                READY-MADE PIECE: NOTHING TO UPLOAD
              </div>
            ) : (
              <div className="px-4 py-3 border-b border-[#1A1A1A] font-mono text-[10px] text-[#FF4D00]">NO ARTWORK YET. HOP BACK TO STEP 1</div>
            )}

            <dl className="px-4 py-3 space-y-2 font-mono text-[11px] tabular">
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-[#F5F3EF]/60 min-w-0">
                  <span className="block truncate">{lineLabel}{inventoryItemId ? "" : ` • ${slabName}`}</span>
                  <span className="block text-[9px] text-[#F5F3EF]/30">× {selection.quantity} @ {money(unitCents)} {unitLabel}</span>
                </dt>
                <dd className="shrink-0">{money(cardsCents)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-[#F5F3EF]/60">
                  <span className="block">Shipping</span>
                  <span className="block text-[9px] text-[#F5F3EF]/30">{quote ? (quote.shippingKind === "free" ? "United States • free" : `${form.country} • flat rate per order`) : `${form.country}`}</span>
                </dt>
                <dd className="shrink-0">{quote ? (shippingCents === 0 ? "Free" : money(shippingCents)) : "—"}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-[#F5F3EF]/60">
                  <span className="block">Tax</span>
                  <span className="block text-[9px] text-[#F5F3EF]/30">{quote?.taxLabel ?? "Not collected at checkout"}</span>
                </dt>
                <dd className="shrink-0 text-[#F5F3EF]/50">—</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 pt-2 mt-1 border-t border-[#1A1A1A]">
                <dt className="font-bold text-[#F5F3EF] tracking-widest">TOTAL</dt>
                <dd className="font-bold text-[14px] text-[#F5F3EF]">{money(totalCents)}</dd>
              </div>
            </dl>
            {quoteStatus === "error" ? <div className="px-4 pb-3 font-mono text-[9px] text-[#FF4D00]">Price unavailable. Retry to continue.</div> : null}
          </div>

          <div className="p-4 bg-[#FF4D00]/10 border border-[#FF4D00]/20">
            <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] mb-1">MADE TO ORDER</div>
            <div className="font-body text-[12px] leading-snug text-[#F5F3EF]/70">
              We start building once your design is locked. After that the order is yours for good, though defects always get a free reprint.
            </div>
          </div>
        </aside>
      </div>
    </form>
  );
}
