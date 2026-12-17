import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { stripeKeyMode } from "@/lib/payments/mode";
import { SHIPPING_COUNTRY_CODES, isShippingCountry, isStripeShippingCountry } from "@/lib/countries";

/**
 * Regression guards for the pre-launch Stripe blockers.
 *
 * These are the invariants that were silently wrong, so each one is pinned twice where it matters:
 * behaviour for the pure helpers, and a source guard for the Checkout Session parameters (whose
 * effect can only be observed against a live Stripe account).
 */

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const checkoutSource = read("../src/lib/payments/checkout.ts");
const webhookSource = read("../src/lib/payments/webhook.ts");
const statusRouteSource = read("../src/app/api/checkout/status/route.ts");
const envSource = read("../src/lib/env.ts");

describe("Stripe mode detection (restricted keys included)", () => {
  it("reports a live RESTRICTED key as live — it charges real money", () => {
    expect(stripeKeyMode("rk_live_51ABCdef")).toBe("live");
  });

  it("reports a live secret key as live", () => {
    expect(stripeKeyMode("sk_live_51ABCdef")).toBe("live");
  });

  it("reports both test key shapes as test", () => {
    expect(stripeKeyMode("sk_test_51ABCdef")).toBe("test");
    expect(stripeKeyMode("rk_test_51ABCdef")).toBe("test");
  });

  it("never claims live without the marker, and tolerates a missing key", () => {
    expect(stripeKeyMode("")).toBe("test");
    expect(stripeKeyMode(undefined)).toBe("test");
    expect(stripeKeyMode("pk_live_51ABCdef")).toBe("test");
  });

  it("is the single source both the config endpoint and the checkout diagnostics use", () => {
    expect(read("../src/app/api/config/route.ts")).toContain("stripeKeyMode(env().STRIPE_SECRET_KEY)");
    // Neither place may go back to a bare `sk_live` prefix test.
    expect(checkoutSource).toContain("return stripeKeyMode(env().STRIPE_SECRET_KEY);");
    expect(read("../src/app/api/config/route.ts")).not.toContain('startsWith("sk_live")');
    expect(checkoutSource).not.toContain('startsWith("sk_live")');
  });
});

describe("shipping destinations", () => {
  it("lets Stripe collect an address for the destinations the storefront sells to", () => {
    // NG / JP / AU were missing from the old hard-coded 106-country list even though the shop ships
    // to all three: their checkouts failed at Stripe with an opaque 502.
    for (const code of ["US", "GB", "NG", "JP", "AU", "CA", "DE"]) {
      expect(isShippingCountry(code), code).toBe(true);
      expect(isStripeShippingCountry(code), code).toBe(true);
    }
  });

  it("refuses a destination Stripe cannot collect, instead of failing at sessions.create", () => {
    for (const code of ["AS", "CC", "CX", "FM", "HM", "MH", "MP", "NF", "PW", "UM", "VI"]) {
      expect(isShippingCountry(code), code).toBe(true); // still offered by the storefront…
      expect(isStripeShippingCountry(code), code).toBe(false); // …but Stripe cannot collect it
    }
  });

  it("never allows a destination the storefront excludes for sanctions / no carrier service", () => {
    for (const code of ["RU", "BY", "SD", "SS", "CU", "IR", "KP", "SY"]) {
      expect(SHIPPING_COUNTRY_CODES).not.toContain(code);
      expect(isStripeShippingCountry(code), code).toBe(false);
    }
  });

  it("is case-insensitive and rejects nonsense", () => {
    expect(isStripeShippingCountry("ng")).toBe(true);
    expect(isStripeShippingCountry("zz")).toBe(false);
    expect(isStripeShippingCountry("")).toBe(false);
    expect(isStripeShippingCountry(null)).toBe(false);
  });

  it("pins Checkout to the ONE quoted country, so the fixed rate cannot be dodged", () => {
    expect(checkoutSource).toContain("shipping_address_collection: { allowed_countries: [shippingCountry] }");
    // The 106-country literal must not come back.
    expect(checkoutSource).not.toMatch(/allowed_countries: \[\s*\n\s*"CA",/);
  });

  it("holds an order whose collected country differs from the quote, even when the money adds up", () => {
    expect(webhookSource).toContain("const countryMismatch =");
    expect(webhookSource).toContain("const mismatch = amountMismatch || lineCountMismatch || countryMismatch;");
    expect(webhookSource).toContain("Shipping country changed after the quote: on hold");
  });
});

describe("tax is off by explicit configuration", () => {
  it("drives the session from the environment flag instead of a hard-coded literal", () => {
    expect(checkoutSource).toContain("automatic_tax: { enabled: automaticTaxEnabled() }");
    expect(checkoutSource).not.toContain("automatic_tax: { enabled: false }");
  });

  it("defaults to off, so a deployment that forgets the variable does not invent tax", () => {
    expect(envSource).toContain("STRIPE_AUTOMATIC_TAX: boolish.catch(false)");
  });

  it("ships the variable explicitly as false in .env.example", () => {
    expect(read("../.env.example")).toContain("STRIPE_AUTOMATIC_TAX=false");
  });

  it("does not promise tax on the storefront", () => {
    const panel = read("../src/components/checkout/CheckoutPanel.tsx");
    expect(panel).toContain("no sales tax is added at checkout");
    expect(panel).not.toContain("tax calculated from your address at checkout");
    expect(panel).not.toContain("TOTAL BEFORE TAX");
    expect(read("../src/lib/pricing/quote.ts")).toContain('taxLabel: "Not collected at checkout"');
    expect(read("../src/app/terms/page.tsx")).toContain("No sales tax or VAT is added at checkout");
    expect(read("../src/components/Forge.tsx")).not.toContain("SHIP + TAX AT CHECKOUT");
  });
});

describe("the phone and the address reach the order", () => {
  it("lets Stripe collect the phone number", () => {
    expect(checkoutSource).toContain("phone_number_collection: { enabled: true }");
    expect(checkoutSource).not.toContain("phone_number_collection: { enabled: false }");
  });

  it("persists the form phone on the cart as well", () => {
    expect(checkoutSource).toContain("phone: customer.phone,");
  });

  it("resolves the order phone from the session, then the cart, then the Stripe customer", () => {
    expect(webhookSource).toContain("resolveOrderPhone");
    expect(webhookSource).toContain("const phone = await resolveOrderPhone(");
    // The order record and the shipping address must carry that same value.
    expect(webhookSource).toMatch(/phone,\s*\n\s*\};\s*\n\s*\n\s*\/\*\s*\n\s*\* Shipping-country integrity/);
  });
});

describe("paid sessions with no order are reconciled for real", () => {
  it("no longer claims a retention cron reconciles payments", () => {
    expect(statusRouteSource).not.toContain("retention cron");
    expect(statusRouteSource).toContain("/api/cron/reconcile");
  });

  it("runs the sweep from the daily cron with an idempotent, Stripe-sourced path", () => {
    const daily = read("../src/app/api/cron/daily/route.ts");
    expect(daily).toContain('{ name: "reconcile"');
    const job = read("../src/lib/jobs/reconcile.ts");
    expect(job).toContain("processPaidSession");
    expect(job).toContain("listCartsAwaitingReconciliation");
  });
});
