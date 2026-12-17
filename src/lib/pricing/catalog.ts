/**
 * Price table — the ONE source of truth for what a slab costs.
 *
 * This module is imported by the server (`computeQuote`, Stripe Checkout) and, for display
 * labels only, by the browser. The browser never sends a price anywhere: the checkout endpoint
 * recomputes the quote from the chosen finish / slab / quantity / country and creates the Stripe
 * Session from that server-side figure, so editing these constants in dev tools changes nothing.
 *
 * All amounts are integer cents (USD). The pricing model is unchanged from the client-approved
 * anchors that were previously hard-coded in Forge.tsx:
 *   • singles:      Base $25 • Holo $25 • Sparkle $25 • Cracked Ice $30 • Star $40
 *   • bulk (10/25/50/100+) applies per card
 *   • slab upgrades (+$15 Premium, +$40 Vault) add to the per-card rate at any quantity
 *   • shipping:    free within the US, flat $15 per ORDER internationally
 *   • tax:         computed by Stripe Tax at checkout (never estimated here)
 */

export const FINISH_IDS = ["base", "holo", "sparkle", "cracked-ice", "star"] as const;
export type FinishId = (typeof FINISH_IDS)[number];

export const BASE_SUB_FINISH_IDS = ["plain", "silver", "gold"] as const;
export type BaseSubFinishId = (typeof BASE_SUB_FINISH_IDS)[number];

export const SLAB_IDS = ["standard", "premium", "vault"] as const;
export type SlabId = (typeof SLAB_IDS)[number];

/** Hard cap enforced by the API schema (and mirrored in the UI stepper). */
export const MAX_QUANTITY = 500;
export const MIN_QUANTITY = 1;

export const CURRENCY = "usd";

export const SINGLE_PRICE_CENTS: Record<FinishId, number> = {
  base: 2500,
  holo: 2500,
  sparkle: 2500,
  "cracked-ice": 3000,
  star: 4000,
};

/** Ordered by `min` descending; the first tier whose `min` is satisfied wins. */
export const BULK_TIERS: ReadonlyArray<{ min: number; price: Record<FinishId, number> }> = [
  { min: 100, price: { base: 1100, holo: 1500, sparkle: 1500, "cracked-ice": 1800, star: 2400 } },
  { min: 50, price: { base: 1300, holo: 1700, sparkle: 1700, "cracked-ice": 2000, star: 2700 } },
  { min: 25, price: { base: 1500, holo: 1900, sparkle: 1900, "cracked-ice": 2300, star: 3000 } },
  { min: 10, price: { base: 1700, holo: 2100, sparkle: 2100, "cracked-ice": 2500, star: 3400 } },
];

export const SLAB_ADDON_CENTS: Record<SlabId, number> = {
  standard: 0,
  premium: 1500,
  vault: 4000,
};

export const FINISH_LABELS: Record<FinishId, string> = {
  base: "Base",
  holo: "Holo",
  sparkle: "Sparkle",
  "cracked-ice": "Cracked Ice",
  star: "Star",
};

export const FINISH_DESCRIPTIONS: Record<FinishId, string> = {
  base: "Matte, clean, grail-ready",
  holo: "Rainbow foil, light-reactive",
  sparkle: "Glitter dots, tilt-twinkle",
  "cracked-ice": "Fractured, icy, 1/1 energy",
  star: "Angular foil flakes, vault tier",
};

export const FINISH_SHADERS: Record<FinishId, string> = {
  base: "Matte • No foil",
  holo: "Liquid ripple + rainbow",
  sparkle: "Dot matrix + glints",
  "cracked-ice": "Voronoi + prism flakes",
  star: "Shards + hot flash",
};

export const BASE_SUB_FINISH_LABELS: Record<BaseSubFinishId, string> = {
  plain: "Plain",
  silver: "Silver",
  gold: "Gold",
};

export const SLAB_SPECS: Record<SlabId, { label: string; spec: string }> = {
  standard: { label: "Standard", spec: "6.2mm • 120g" },
  premium: { label: "Premium • Thick", spec: "8.5mm • 180g • Bevel" },
  vault: { label: "Vault • Museum", spec: "10mm • 250g • UV" },
};

/** Per-card price for a finish at a given quantity (bulk tier applied). */
export function unitPriceCents(finish: FinishId, quantity: number): number {
  const tier = BULK_TIERS.find((t) => quantity >= t.min);
  return tier ? tier.price[finish] : SINGLE_PRICE_CENTS[finish];
}

/** Smallest quantity that unlocks a bulk rate, or null when `quantity` is below every tier. */
export function bulkTierMin(quantity: number): number | null {
  const tier = BULK_TIERS.find((t) => quantity >= t.min);
  return tier ? tier.min : null;
}

/** Per-card price including the slab upgrade (the figure the customer sees as "$X / card"). */
export function perCardCents(finish: FinishId, slab: SlabId, quantity: number): number {
  return unitPriceCents(finish, quantity) + SLAB_ADDON_CENTS[slab];
}

/** Money formatting shared by server-rendered pages, emails and the browser. */
export function formatCents(cents: number, opts: { withCents?: boolean } = {}): string {
  const dollars = cents / 100;
  const showCents = opts.withCents ?? !Number.isInteger(dollars);
  return `$${dollars.toLocaleString("en-US", {
    minimumFractionDigits: showCents ? 2 : 0,
    maximumFractionDigits: showCents ? 2 : 0,
  })}`;
}

export function isFinishId(value: unknown): value is FinishId {
  return typeof value === "string" && (FINISH_IDS as readonly string[]).includes(value);
}

export function isSlabId(value: unknown): value is SlabId {
  return typeof value === "string" && (SLAB_IDS as readonly string[]).includes(value);
}

export function isBaseSubFinishId(value: unknown): value is BaseSubFinishId {
  return typeof value === "string" && (BASE_SUB_FINISH_IDS as readonly string[]).includes(value);
}
