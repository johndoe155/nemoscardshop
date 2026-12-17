import { describe, expect, it } from "vitest";
import {
  canonicalPrice,
  defaultPriceLabel,
  normalizePriceInput,
  priceAfterFoilChange,
  priceState,
  pricesEqual,
} from "@/lib/gallery/foil";
import { FINISH_IDS, SINGLE_PRICE_CENTS } from "@/lib/pricing/catalog";

/**
 * The foil ⇄ price-tag rules decide what a gallery visitor is shown as the price of a card, and
 * they run in three places (inline edit, bulk route, upload queue). One predictable rule, tested.
 */

describe("default prices come from the catalog", () => {
  it("has a default label for every foil, equal to the catalog single price", () => {
    for (const id of FINISH_IDS) {
      expect(canonicalPrice(defaultPriceLabel(id))).toBe(`usd:${SINGLE_PRICE_CENTS[id]}`);
    }
  });
});

describe("comparing and normalising price labels", () => {
  it("treats $25, 25 and $25.00 as the same price", () => {
    expect(pricesEqual("$25", "25")).toBe(true);
    expect(pricesEqual("$25.00", " $ 25 ")).toBe(true);
    expect(pricesEqual("$25", "$30")).toBe(false);
  });

  it("never treats an empty label as equal to anything", () => {
    expect(pricesEqual("", "")).toBe(false);
    expect(pricesEqual(null, "$25")).toBe(false);
  });

  it("keeps free-form labels as written and adds $ to bare amounts", () => {
    expect(normalizePriceInput("40")).toBe("$40");
    expect(normalizePriceInput(" 1,200 ")).toBe("$1,200");
    expect(normalizePriceInput("12.5")).toBe("$12.5");
    expect(normalizePriceInput("From  $25")).toBe("From $25");
    expect(normalizePriceInput("   ")).toBeNull();
  });
});

describe("price state", () => {
  it("is empty, default or custom against the foil's default", () => {
    const star = defaultPriceLabel("star");
    expect(priceState("star", null)).toBe("empty");
    expect(priceState("star", "")).toBe("empty");
    expect(priceState("star", star)).toBe("default");
    expect(priceState("star", defaultPriceLabel("holo"))).toBe(defaultPriceLabel("holo") === star ? "default" : "custom");
    expect(priceState("star", "$999")).toBe("custom");
  });

  it("has nothing to compare against when the foil is unset or unknown", () => {
    expect(priceState(null, "$25")).toBe("no-foil");
    expect(priceState("rainbow", "$25")).toBe("no-foil");
  });
});

describe("price after a foil change", () => {
  const baseDefault = defaultPriceLabel("base");
  const starDefault = defaultPriceLabel("star");

  it("moves a default price to the new foil's default", () => {
    const decision = priceAfterFoilChange("base", "star", baseDefault, "sync");
    expect(decision).toEqual({ price: starDefault, changed: true, keptCustom: false });
  });

  it("fills an empty price with the new foil's default", () => {
    expect(priceAfterFoilChange("base", "star", null, "sync")).toEqual({ price: starDefault, changed: true, keptCustom: false });
    expect(priceAfterFoilChange("base", "star", "  ", "sync").changed).toBe(true);
  });

  it("never replaces a custom price in sync mode, and says so", () => {
    const decision = priceAfterFoilChange("base", "star", "$999", "sync");
    expect(decision).toEqual({ price: "$999", changed: false, keptCustom: true });
  });

  it("overwrites a custom price only when asked to (sync-all)", () => {
    expect(priceAfterFoilChange("base", "star", "$999", "sync-all")).toEqual({ price: starDefault, changed: true, keptCustom: false });
  });

  it("leaves the price alone in keep mode", () => {
    expect(priceAfterFoilChange("base", "star", baseDefault, "keep")).toEqual({ price: baseDefault, changed: false, keptCustom: false });
    expect(priceAfterFoilChange("base", "star", "$999", "keep").changed).toBe(false);
  });

  it("reports no change when the price already equals the new default", () => {
    // Two foils that share a default price (base and holo are both the entry price).
    const decision = priceAfterFoilChange("base", "holo", baseDefault, "sync");
    expect(decision.price).toBe(defaultPriceLabel("holo"));
    expect(decision.changed).toBe(!pricesEqual(baseDefault, defaultPriceLabel("holo")));
  });

  it("treats a typed price on an unset foil as custom, an empty one as following", () => {
    expect(priceAfterFoilChange(null, "star", "$12", "sync").keptCustom).toBe(true);
    expect(priceAfterFoilChange(null, "star", "", "sync")).toEqual({ price: starDefault, changed: true, keptCustom: false });
  });

  it("sequence: foil, hand-set price, foil again keeps the hand-set price", () => {
    let price: string | null = baseDefault;
    let foil = "base";
    const change = (next: "holo" | "star" | "cracked-ice") => {
      const decision = priceAfterFoilChange(foil, next, price, "sync");
      foil = next;
      price = decision.price;
    };
    change("cracked-ice");
    expect(price).toBe(defaultPriceLabel("cracked-ice"));
    price = "$77"; // the admin overrides it by hand
    change("star");
    expect(price).toBe("$77");
  });
});
