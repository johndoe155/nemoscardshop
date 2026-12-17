"use client";
import { useRef, useState, type FormEvent } from "react";
import { MagneticButton } from "./ui/MagneticButton";
import { FormNotice, TextField } from "./forms/Field";
import { OrderTimeline } from "./track/OrderTimeline";
import { useVaultStore } from "@/store/useVaultStore";
import { usePublicSettings } from "@/lib/usePublicConfig";
import { clientValidate } from "@/lib/useJsonSubmit";
import { mediaUrl } from "@/lib/site/media";
import { orderLookupSchema } from "@/lib/validators";
import type { PublicOrder } from "@/lib/orders/view";

type LookupStatus = "idle" | "loading" | "error" | "found";
type LookupError = { kind: "not_found" | "rate_limited" | "network" | "server"; message: string } | null;

/**
 * "Track Your Slab" — real lookup against /api/order-status (order number + email).
 * A miss always renders the same generic message, so the form can't be used to discover orders.
 */
export function OrderStatus() {
  const setCursor = useVaultStore((s) => s.setCursor);
  const settings = usePublicSettings();
  const supportEmail = settings?.supportEmail ?? "support@nemoscardshop.us";

  const [orderId, setOrderId] = useState("");
  const [email, setEmail] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<LookupStatus>("idle");
  const [error, setError] = useState<LookupError>(null);
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const lock = useRef(false);

  const lookup = async (e?: FormEvent) => {
    e?.preventDefault();
    if (lock.current) return;

    const payload = { orderNumber: orderId.trim().toUpperCase(), email: email.trim(), token: "" };
    const errs = clientValidate(orderLookupSchema, payload);
    if (errs) {
      setFieldErrors(errs);
      return;
    }
    setFieldErrors({});

    lock.current = true;
    setStatus("loading");
    setError(null);
    try {
      const res = await fetch("/api/order-status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => null)) as { order?: PublicOrder; error?: { message?: string; code?: string } } | null;
      if (res.status === 404) {
        setError({ kind: "not_found", message: data?.error?.message ?? "No order matches those details" });
        setStatus("error");
        return;
      }
      if (res.status === 429) {
        setError({ kind: "rate_limited", message: data?.error?.message ?? "Easy there. Take a minute, then try again." });
        setStatus("error");
        return;
      }
      if (!res.ok || !data?.order) {
        setError({ kind: res.status >= 500 ? "server" : "server", message: data?.error?.message ?? "That’s on us, not you. Give it another try." });
        setStatus("error");
        return;
      }
      setOrder(data.order);
      setStatus("found");
    } catch {
      setError({ kind: "network", message: "Looks like your connection dropped. Check it and try again." });
      setStatus("error");
    } finally {
      lock.current = false;
    }
  };

  const reset = () => {
    setOrder(null);
    setStatus("idle");
    setError(null);
    setFieldErrors({});
  };

  return (
    <section id="status" className="relative py-24 md:py-32 px-6 md:px-12 xl:px-24 bg-[#0a0a0a] border-y border-[#1A1A1A]">
      <div className="max-w-[1100px] mx-auto">
        <div className="text-center mb-12">
          <div className="flex items-center justify-center gap-2 mb-6">
            <span className="w-1.5 h-1.5 rounded-full bg-[#FF4D00] animate-pulse" aria-hidden="true" />
            <span className="font-mono text-[10px] tracking-[0.3em] text-[#FF4D00]">WHERE&apos;S MY SLAB?</span>
          </div>
          <h2 className="font-display font-black leading-[0.85] tracking-tighter uppercase" style={{ fontSize: 'var(--fs-h2)' }}>
            Track<br/>
            <span className="font-light italic lowercase">Your Slab</span>
          </h2>
        </div>

        <div className="border border-[#1A1A1A] bg-[#080808] p-6 md:p-10">
          {status !== "found" || !order ? (
            <>
              {error ? (
                <div className="mb-8">
                  {error.kind === "not_found" ? (
                    <FormNotice tone="error" title="No match found">
                      {error.message}. Worth double-checking the order number (it looks like <span className="font-mono">NMO-XXXXXX</span>) and using the email from your confirmation. Still stuck?{" "}
                      <a href={`/contact?order=${encodeURIComponent(orderId.trim().toUpperCase())}`} className="text-[#FF4D00] hover:text-white transition-colors">Contact support</a> or email{" "}
                      <a href={`mailto:${supportEmail}`} className="text-[#FF4D00] hover:text-white transition-colors">{supportEmail}</a>.
                    </FormNotice>
                  ) : (
                    <FormNotice tone="error" title={error.kind === "rate_limited" ? "Easy there" : error.kind === "network" ? "Connection hiccup" : "That one’s on us"}>
                      {error.message}
                    </FormNotice>
                  )}
                </div>
              ) : null}

              <form onSubmit={lookup} noValidate>
                <div className="grid md:grid-cols-[1.2fr_0.8fr_0.6fr] gap-8 items-end">
                  <div>
                    <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 mb-6">POP IN YOUR ORDER DETAILS</div>
                    <div className="space-y-4">
                      <TextField
                        label="Order number"
                        value={orderId}
                        onChange={(e) => { setOrderId(e.target.value); if (fieldErrors.orderNumber) setFieldErrors((p) => ({ ...p, orderNumber: "" })); }}
                        placeholder="NMO-XXXXXX"
                        autoComplete="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        error={fieldErrors.orderNumber}
                        className="[&_input]:h-14 [&_input]:text-[14px] [&_input]:tracking-widest"
                      />
                      <TextField
                        label="Email"
                        type="email"
                        inputMode="email"
                        autoComplete="email"
                        value={email}
                        onChange={(e) => { setEmail(e.target.value); if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: "" })); }}
                        placeholder="you@wallet.com"
                        error={fieldErrors.email}
                        className="[&_input]:h-14"
                      />
                    </div>
                  </div>
                  <div>
                    <MagneticButton type="submit" variant="orange" size="lg" cursorLabel="TRACK" className="w-full h-14" disabled={status === "loading"}>
                      {status === "loading" ? "Digging it up…" : "Find My Slab"}
                    </MagneticButton>
                    <div className="mt-3 font-mono text-[9px] text-center text-[#F5F3EF]/30">
                      We need both the order number and the email you used at checkout. Security, not suspicion.
                    </div>
                  </div>
                  <div className="hidden md:block">
                    <img src={mediaUrl('/mascot/side.png')} alt="Nemo side" className="w-full h-auto object-contain opacity-90" />
                    <div className="font-mono text-[9px] text-center text-[#F5F3EF]/30 mt-2">NEMO • ON THE CASE</div>
                  </div>
                </div>
              </form>

              <div className="mt-10 pt-8 border-t border-[#1A1A1A] grid md:grid-cols-3 gap-6 font-mono text-[11px]">
                <div>
                  <span className="text-[#F5F3EF]/30">AVG PRODUCTION:</span>{" "}
                  <span className="text-[#F5F3EF] tabular">{settings ? `${settings.productionDaysMin}–${settings.productionDaysMax} days` : "7–12 days"}</span>
                </div>
                <div>
                  <span className="text-[#F5F3EF]/30">SHIPPING:</span> <span className="text-[#F5F3EF]">USPS • UPS • DHL • Worldwide</span>
                </div>
                <div>
                  <span className="text-[#F5F3EF]/30">SUPPORT:</span>{" "}
                  <a href={`mailto:${supportEmail}`} onMouseEnter={() => setCursor(true, "MAIL")} onMouseLeave={() => setCursor(false)} className="text-[#FF4D00] hover:text-white transition-colors">
                    {supportEmail}
                  </a>
                </div>
              </div>
            </>
          ) : (
            <OrderTimeline order={order} onNewSearch={reset} />
          )}
        </div>
      </div>
    </section>
  );
}
