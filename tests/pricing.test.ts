import { describe, expect, it } from "vitest";
import { computeQuote, computeStockItemQuote, DEFAULT_SHIPPING_POLICY, shippingForCountry } from "@/lib/pricing/quote";
import { MAX_QUANTITY, SINGLE_PRICE_CENTS, SLAB_ADDON_CENTS, bulkTierMin, unitPriceCents } from "@/lib/pricing/catalog";

/**
 * Pricing is the highest-consequence pure logic in the codebase: the server recomputes every figure
 * from these functions and creates the Stripe Session from the result. A silent regression here
 * either under-charges (the shop eats it) or over-charges (the customer disputes it), and neither
 * shows up in a type check.
 */

describe("per-card pricing", () => {
  it("uses the single price below the first bulk tier", () => {
    expect(unitPriceCents("holo", 1)).toBe(SINGLE_PRICE_CENTS.holo);
    expect(unitPriceCents("holo", 9)).toBe(SINGLE_PRICE_CENTS.holo);
  });

  it("applies the bulk tier at its threshold and never goes back up", () => {
    const atTier = unitPriceCents("holo", 10);
    expect(atTier).toBeLessThan(SINGLE_PRICE_CENTS.holo);
    expect(unitPriceCents("holo", 11)).toBe(atTier);
    expect(unitPriceCents("holo", 25)).toBeLessThanOrEqual(atTier);
    expect(unitPriceCents("holo", MAX_QUANTITY)).toBeLessThanOrEqual(unitPriceCents("holo", 25));
  });

  it("is monotonic in quantity for every finish", () => {
    for (const finish of ["base", "holo", "sparkle", "cracked-ice", "star"] as const) {
      let previous = Number.POSITIVE_INFINITY;
      for (const qty of [1, 5, 10, 25, 50, 100, 250, 500]) {
        const unit = unitPriceCents(finish, qty);
        expect(unit).toBeLessThanOrEqual(previous);
        previous = unit;
      }
    }
  });

  it("reports the tier that applies", () => {
    expect(bulkTierMin(1)).toBeNull();
    expect(bulkTierMin(10)).toBe(10);
    expect(bulkTierMin(49)).toBe(25);
  });
});

describe("shipping", () => {
  it("is free in the configured free country", () => {
    expect(shippingForCountry("US", DEFAULT_SHIPPING_POLICY).cents).toBe(0);
    expect(shippingForCountry("us", DEFAULT_SHIPPING_POLICY).cents).toBe(0);
  });

  it("charges the flat international rate per order, not per card", () => {
    const quote = computeQuote({ finish: "holo", slab: "standard", quantity: 40, country: "GB" }, DEFAULT_SHIPPING_POLICY);
    expect(quote.shippingCents).toBe(DEFAULT_SHIPPING_POLICY.internationalCents);
    // 40 cards but ONE shipping charge.
    expect(quote.totalCents).toBe(quote.cardsCents + DEFAULT_SHIPPING_POLICY.internationalCents);
  });

  it("honours a custom policy (owner-edited settings)", () => {
    const policy = { freeCountries: ["US", "CA"], internationalCents: 2500 };
    expect(shippingForCountry("CA", policy).cents).toBe(0);
    expect(shippingForCountry("JP", policy).cents).toBe(2500);
  });
});

describe("quote totals", () => {
  it("adds the slab upgrade on top of the per-card rate", () => {
    const quote = computeQuote({ finish: "holo", slab: "vault", quantity: 3, country: "US" }, DEFAULT_SHIPPING_POLICY);
    expect(quote.perCardCents).toBe(SINGLE_PRICE_CENTS.holo + SLAB_ADDON_CENTS.vault);
    expect(quote.cardsCents).toBe(quote.perCardCents * 3);
    expect(quote.totalCents).toBe(quote.cardsCents);
  });

  it("never estimates tax — Stripe Tax does", () => {
    const quote = computeQuote({ finish: "base", slab: "standard", quantity: 1, country: "US" }, DEFAULT_SHIPPING_POLICY);
    expect(quote.taxCents).toBeNull();
    expect(quote.totalCents).toBe(quote.cardsCents + quote.shippingCents);
  });

  it("clamps out-of-range quantities instead of producing a negative total", () => {
    expect(computeQuote({ finish: "base", slab: "standard", quantity: 0, country: "US" }, DEFAULT_SHIPPING_POLICY).input.quantity).toBe(1);
    expect(computeQuote({ finish: "base", slab: "standard", quantity: 10_000, country: "US" }, DEFAULT_SHIPPING_POLICY).input.quantity).toBe(MAX_QUANTITY);
  });

  it("treats the base sub-finish as price-neutral but keeps it for the label", () => {
    const plain = computeQuote({ finish: "base", subFinish: "plain", slab: "standard", quantity: 2, country: "US" }, DEFAULT_SHIPPING_POLICY);
    const gold = computeQuote({ finish: "base", subFinish: "gold", slab: "standard", quantity: 2, country: "US" }, DEFAULT_SHIPPING_POLICY);
    expect(gold.cardsCents).toBe(plain.cardsCents);
    expect(gold.input.subFinish).toBe("gold");
  });

  it("reports the savings versus the single price", () => {
    const bulk = computeQuote({ finish: "holo", slab: "standard", quantity: 25, country: "US" }, DEFAULT_SHIPPING_POLICY);
    expect(bulk.savingsCents).toBeGreaterThan(0);
    expect(bulk.savingsCents).toBe((SINGLE_PRICE_CENTS.holo - bulk.perCardCents) * 25);
  });

  it("keeps integer cents everywhere", () => {
    const quote = computeQuote({ finish: "sparkle", slab: "premium", quantity: 7, country: "DE" }, DEFAULT_SHIPPING_POLICY);
    for (const value of [quote.cardsCents, quote.shippingCents, quote.totalCents, quote.perCardCents]) {
      expect(Number.isInteger(value)).toBe(true);
    }
  });
});

/**
 * Ready-made pieces are priced from the ITEM, not the forge table.
 *
 * The shop card shows `item.priceCents`; checkout used to recompute the forge rate for the same
 * selection, so a $120 piece was charged $25 (or a cheap one over-charged). These cases pin the
 * rule at the boundary between the two price models.
 */
describe("stock item quotes", () => {
  const item = { id: "11111111-1111-4111-8111-111111111111", title: "Grail #1", sku: "NMO-AAAAAA", priceCents: 12_000 };

  it("charges the item's own price per unit, with no forge finish or slab add-ons", () => {
    const quote = computeStockItemQuote(item, { quantity: 2, country: "US" }, DEFAULT_SHIPPING_POLICY);
    expect(quote.perCardCents).toBe(12_000);
    expect(quote.cardsCents).toBe(24_000);
    // A vault slab is +$40 in the forge table; it must not touch a piece that already exists.
    expect(quote.cardsCents).toBeLessThan(2 * (12_000 + SLAB_ADDON_CENTS.vault));
    expect(quote.totalCents).toBe(24_000);
  });

  it("never applies a bulk discount to stock — there is no bulk to forge", () => {
    const single = computeStockItemQuote(item, { quantity: 1, country: "US" }, DEFAULT_SHIPPING_POLICY);
    const many = computeStockItemQuote(item, { quantity: 100, country: "US" }, DEFAULT_SHIPPING_POLICY);
    expect(many.perCardCents).toBe(single.perCardCents);
    expect(many.bulkTierMin).toBeNull();
  });

  it("charges shipping once per order, exactly like a forged cart", () => {
    const quote = computeStockItemQuote(item, { quantity: 3, country: "GB" }, DEFAULT_SHIPPING_POLICY);
    expect(quote.shippingCents).toBe(DEFAULT_SHIPPING_POLICY.internationalCents);
    expect(quote.totalCents).toBe(quote.cardsCents + quote.shippingCents);
  });

  it("clamps quantity into the same bounds the forge enforces", () => {
    expect(computeStockItemQuote(item, { quantity: 0, country: "US" }, DEFAULT_SHIPPING_POLICY).input.quantity).toBe(1);
    expect(computeStockItemQuote(item, { quantity: 10_000, country: "US" }, DEFAULT_SHIPPING_POLICY).input.quantity).toBe(MAX_QUANTITY);
  });

  it("leaves tax to Stripe, like every other quote", () => {
    expect(computeStockItemQuote(item, { quantity: 1, country: "US" }, DEFAULT_SHIPPING_POLICY).taxCents).toBeNull();
  });
});
