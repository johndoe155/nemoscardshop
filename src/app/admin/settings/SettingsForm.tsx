"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FormNotice } from "@/components/forms/Field";
import { NumberStepper } from "@/components/picker/NumberStepper";
import { isShippingCountry } from "@/lib/countries";
import type { ShopSettings } from "@/lib/db/settings";

const MAX_INTERNATIONAL_CENTS = 100_000;

function centsToDollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function SettingsForm({ initialSettings, loadError = null }: { initialSettings?: ShopSettings; loadError?: string | null }) {
  const router = useRouter();

  const [productionDaysMin, setProductionDaysMin] = useState(initialSettings?.productionDaysMin ?? 7);
  const [productionDaysMax, setProductionDaysMax] = useState(initialSettings?.productionDaysMax ?? 12);
  const [partnershipHours, setPartnershipHours] = useState(initialSettings?.partnershipResponseHours ?? 48);
  const [supportEmail, setSupportEmail] = useState(initialSettings?.supportEmail ?? "support@nemoscardshop.us");
  const [freeShippingCountries, setFreeShippingCountries] = useState((initialSettings?.freeShippingCountries ?? ["US"]).join(", "));
  const [internationalDollars, setInternationalDollars] = useState(centsToDollars(initialSettings?.internationalShippingCents ?? 4500));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!/^\S+@\S+\.\S+$/.test(supportEmail.trim())) {
      setMessage({ tone: "error", text: "That support email doesn’t look right." });
      return;
    }
    if (productionDaysMin > productionDaysMax) {
      setMessage({ tone: "error", text: "The minimum can’t be higher than the maximum." });
      return;
    }

    // The server takes ISO codes as one comma-separated string and upper-cases them; checking here
    // means a typo is reported on this screen instead of as a generic "check the highlighted fields".
    const countries = freeShippingCountries
      .split(/[,\s]+/)
      .map((code) => code.trim().toUpperCase())
      .filter(Boolean);
    if (countries.length === 0) {
      setMessage({ tone: "error", text: "List at least one country that ships free (for example US)." });
      return;
    }
    const invalid = countries.filter((code) => !isShippingCountry(code));
    if (invalid.length > 0) {
      setMessage({ tone: "error", text: `${invalid.join(", ")} ${invalid.length === 1 ? "is not a country" : "are not countries"} this shop ships to. Use ISO codes, e.g. US, CA.` });
      return;
    }

    const dollars = Number(internationalDollars);
    const internationalShippingCents = Math.round(dollars * 100);
    if (!Number.isFinite(dollars) || !Number.isInteger(internationalShippingCents) || internationalShippingCents < 0 || internationalShippingCents > MAX_INTERNATIONAL_CENTS) {
      setMessage({ tone: "error", text: `International shipping must be between $0.00 and $${(MAX_INTERNATIONAL_CENTS / 100).toFixed(2)}.` });
      return;
    }

    setBusy(true);

    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // Every field `settingsSchema` requires. The form used to send four of the six, so Zod
        // rejected every save with a 400 and the shipping policy had no editor at all.
        body: JSON.stringify({
          productionDaysMin,
          productionDaysMax,
          partnershipResponseHours: partnershipHours,
          supportEmail: supportEmail.trim(),
          freeShippingCountries: countries.join(","),
          internationalShippingCents,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message || "Couldn’t save those settings — try again.");
      setFreeShippingCountries((data?.settings?.freeShippingCountries ?? countries).join(", "));
      if (typeof data?.settings?.internationalShippingCents === "number") {
        setInternationalDollars(centsToDollars(data.settings.internationalShippingCents));
      }
      setMessage({ tone: "success", text: "Store settings saved and live across customer checkout." });
      router.refresh();
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  // A failed read must not turn into a form pre-filled with guesses: saving that would overwrite the
  // real production window, support address and shipping policy with defaults.
  if (loadError || !initialSettings) {
    return (
      <div className="p-6 md:p-8 bg-[#0F0F0F] border border-[#FF4D00]/40 space-y-3 font-mono text-[12px]">
        <h2 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans">Store settings</h2>
        <FormNotice tone="error" title="Settings unavailable">
          {loadError ?? "The current settings could not be read, so they can’t be edited safely."}
        </FormNotice>
        <p className="text-[11px] text-[#F5F3EF]/40">Reload once the database is reachable. Nothing has been changed.</p>
      </div>
    );
  }

  return (
    <div className="p-6 md:p-8 bg-[#0F0F0F] border border-[#1A1A1A] space-y-6 font-mono text-[12px]">
      {message && <FormNotice tone={message.tone} title={message.tone === "error" ? "That didn’t work" : "All done"}>{message.text}</FormNotice>}

      <form onSubmit={handleSave} noValidate className="space-y-6">
        <div className="space-y-4">
          <h2 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans">
            Production &amp; Timeline Estimates
          </h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="set-min-days" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
                Min Production (Days)
              </label>
              <NumberStepper id="set-min-days" value={productionDaysMin} onValueChange={setProductionDaysMin} min={0} max={120} unit="days" />
            </div>
            <div>
              <label htmlFor="set-max-days" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
                Max Production (Days)
              </label>
              <NumberStepper id="set-max-days" value={productionDaysMax} onValueChange={setProductionDaysMax} min={1} max={180} unit="days" />
            </div>
          </div>
          <p className="text-[11px] text-[#F5F3EF]/40">
            Displayed on Forge and Order Timeline as the estimated fabrication window before dispatch.
          </p>
        </div>

        <div className="space-y-4 pt-4 border-t border-[#1F1F1F]">
          <h2 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans">
            Shipping Policy
          </h2>

          <div>
            <label htmlFor="set-free-shipping" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
              Free-shipping countries (ISO codes)
            </label>
            <input
              id="set-free-shipping"
              type="text"
              required
              value={freeShippingCountries}
              onChange={(e) => setFreeShippingCountries(e.target.value)}
              placeholder="US, CA"
              aria-describedby="set-free-shipping-hint"
              className="w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] uppercase placeholder:normal-case placeholder:text-[#F5F3EF]/25"
            />
            <p id="set-free-shipping-hint" className="text-[11px] text-[#F5F3EF]/40 mt-1">
              Orders shipping to these countries are charged no shipping. Comma-separated, e.g. US, CA.
            </p>
          </div>

          <div className="max-w-[260px]">
            <label htmlFor="set-international-shipping" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
              International shipping (USD, per order)
            </label>
            <input
              id="set-international-shipping"
              type="number"
              inputMode="decimal"
              required
              min={0}
              max={MAX_INTERNATIONAL_CENTS / 100}
              step="0.01"
              value={internationalDollars}
              onChange={(e) => setInternationalDollars(e.target.value)}
              aria-describedby="set-international-shipping-hint"
              className="w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] tabular"
            />
            <p id="set-international-shipping-hint" className="text-[11px] text-[#F5F3EF]/40 mt-1">
              Flat rate charged to every other country. Quoted live in checkout and charged by Stripe.
            </p>
          </div>
        </div>

        <div className="space-y-4 pt-4 border-t border-[#1F1F1F]">
          <h2 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans">
            Support &amp; Inquiries
          </h2>

          <div>
            <label htmlFor="set-sla-hours" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
              Partnership SLA Response Time (Hours)
            </label>
            <NumberStepper id="set-sla-hours" value={partnershipHours} onValueChange={setPartnershipHours} min={1} max={720} unit="hrs" />
          </div>

          <div>
            <label htmlFor="set-support-email" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
              Store Support Email
            </label>
            <input
              id="set-support-email"
              type="email"
              required
              value={supportEmail}
              onChange={(e) => setSupportEmail(e.target.value)}
              className="w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF]"
            />
          </div>
        </div>

        <div className="pt-4 border-t border-[#1F1F1F]">
          <button
            type="submit"
            disabled={busy}
            className="h-11 px-8 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors"
          >
            {busy ? "Saving…" : "Save Store Settings"}
          </button>
        </div>
      </form>
    </div>
  );
}
