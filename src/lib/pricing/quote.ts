import "server-only";
import {
  type BaseSubFinishId,
  type FinishId,
  type SlabId,
  CURRENCY,
  FINISH_LABELS,
  BASE_SUB_FINISH_LABELS,
  SLAB_SPECS,
  MAX_QUANTITY,
  MIN_QUANTITY,
  SINGLE_PRICE_CENTS,
  bulkTierMin,
  perCardCents,
  unitPriceCents,
} from "./catalog";

/**
 * Server-side quote. The checkout endpoint builds the Stripe Session from THIS object — never
 * from anything the browser sent except the four choices below (finish, slab, quantity, country)
 * plus the artwork reference.
 */

export interface QuoteInput {
  finish: FinishId;
  /** Only meaningful for `base`; ignored otherwise (same price as plain). */
  subFinish?: BaseSubFinishId;
  slab: SlabId;
  quantity: number;
  /** ISO 3166-1 alpha-2, upper-case. Drives the shipping rate. */
  country: string;
}

/**
 * A ready-made piece from `/shop` (`inventory_items`).
 *
 * The storefront shows the ITEM's price, so checkout must charge the ITEM's price — the catalog
 * figures describe what it costs to forge a new slab, not what a finished unit on the shelf costs.
 * Only the fields the quote needs are projected here so this module stays free of database imports.
 */
export interface StockItemQuoteInput {
  /** Stable id, recorded on the cart line so the order shows what was bought. */
  id: string;
  title: string;
  sku: string;
  priceCents: number;
}

export interface ShippingPolicy {
  /** Countries with free shipping (default: United States). */
  freeCountries: string[];
  /** Flat per-ORDER rate for every other country, in cents. */
  internationalCents: number;
}

export const DEFAULT_SHIPPING_POLICY: ShippingPolicy = {
  freeCountries: ["US"],
  internationalCents: 1500,
};

export interface QuoteLine {
  key: "cards" | "shipping";
  label: string;
  detail?: string;
  quantity: number;
  unitCents: number;
  amountCents: number;
}

export interface Quote {
  currency: string;
  input: Required<Omit<QuoteInput, "subFinish">> & { subFinish: BaseSubFinishId };
  lines: QuoteLine[];
  cardsCents: number;
  shippingCents: number;
  shippingKind: "free" | "international";
  shippingLabel: string;
  /**
   * Sales tax is not collected at checkout (Stripe Tax is off — see `STRIPE_AUTOMATIC_TAX`), so the
   * server never estimates it and the figure stays `null` rather than a made-up zero-rate quote.
   */
  taxCents: null;
  taxLabel: string;
  /** Cards + shipping. With tax off, this IS the amount the customer pays. */
  totalCents: number;
  unitPriceCents: number;
  perCardCents: number;
  bulkTierMin: number | null;
  savingsCents: number;
  minQuantity: number;
  maxQuantity: number;
}

export function shippingForCountry(country: string, policy: ShippingPolicy = DEFAULT_SHIPPING_POLICY) {
  const c = country.trim().toUpperCase();
  if (policy.freeCountries.includes(c)) {
    return { kind: "free" as const, cents: 0, label: "Free US shipping" };
  }
  return {
    kind: "international" as const,
    cents: policy.internationalCents,
    label: `International shipping • flat rate per order`,
  };
}

export function computeQuote(input: QuoteInput, policy: ShippingPolicy = DEFAULT_SHIPPING_POLICY): Quote {
  const quantity = Math.min(MAX_QUANTITY, Math.max(MIN_QUANTITY, Math.trunc(input.quantity)));
  const finish = input.finish;
  const slab = input.slab;
  const subFinish: BaseSubFinishId = finish === "base" && input.subFinish ? input.subFinish : "plain";
  const country = input.country.trim().toUpperCase();

  const unit = unitPriceCents(finish, quantity);
  const perCard = perCardCents(finish, slab, quantity);
  const cardsCents = perCard * quantity;
  const shipping = shippingForCountry(country, policy);

  const finishName =
    finish === "base" && subFinish !== "plain"
      ? `${FINISH_LABELS.base} • ${BASE_SUB_FINISH_LABELS[subFinish]}`
      : FINISH_LABELS[finish];
  const slabName = SLAB_SPECS[slab].label;

  const lines: QuoteLine[] = [
    {
      key: "cards",
      label: `${finishName} slab${quantity === 1 ? "" : "s"} • ${slabName}`,
      detail: `${quantity} × ${formatCentsForLine(perCard)} per card`,
      quantity,
      unitCents: perCard,
      amountCents: cardsCents,
    },
    {
      key: "shipping",
      label: shipping.kind === "free" ? "Shipping • United States" : `Shipping • ${country}`,
      detail: shipping.kind === "free" ? "Free" : "Flat rate, per order",
      quantity: 1,
      unitCents: shipping.cents,
      amountCents: shipping.cents,
    },
  ];

  const tier = bulkTierMin(quantity);
  const savings = tier ? (SINGLE_PRICE_CENTS[finish] - unit) * quantity : 0;

  return {
    currency: CURRENCY,
    input: { finish, subFinish, slab, quantity, country },
    lines,
    cardsCents,
    shippingCents: shipping.cents,
    shippingKind: shipping.kind,
    shippingLabel: shipping.label,
    taxCents: null,
    taxLabel: "Not collected at checkout",
    totalCents: cardsCents + shipping.cents,
    unitPriceCents: unit,
    perCardCents: perCard,
    bulkTierMin: tier,
    savingsCents: savings,
    minQuantity: MIN_QUANTITY,
    maxQuantity: MAX_QUANTITY,
  };
}

/**
 * The quote for a ready-made piece: the item's own price, per unit, plus the order-level shipping
 * once. Finish / slab are still recorded on the line (they describe the piece as sold) but they do
 * not change its price — a stock item is already finished, so adding the forge's finish and slab
 * add-ons would charge the customer twice.
 *
 * `unitCents` on the returned Quote is the ITEM's unit price; `perCardCents` mirrors it so the
 * checkout path can record one consistent figure per line.
 */
export function computeStockItemQuote(item: StockItemQuoteInput, input: { quantity: number; country: string }, policy: ShippingPolicy = DEFAULT_SHIPPING_POLICY): Quote {
  const quantity = Math.min(MAX_QUANTITY, Math.max(MIN_QUANTITY, Math.trunc(input.quantity)));
  const country = input.country.trim().toUpperCase();
  const unit = Math.max(0, Math.trunc(item.priceCents));
  const cardsCents = unit * quantity;
  const shipping = shippingForCountry(country, policy);

  const lines: QuoteLine[] = [
    {
      key: "cards",
      label: `${item.title} • ready to ship`,
      detail: `${quantity} × ${formatCentsForLine(unit)} per piece`,
      quantity,
      unitCents: unit,
      amountCents: cardsCents,
    },
    {
      key: "shipping",
      label: shipping.kind === "free" ? "Shipping • United States" : `Shipping • ${country}`,
      detail: shipping.kind === "free" ? "Free" : "Flat rate, per order",
      quantity: 1,
      unitCents: shipping.cents,
      amountCents: shipping.cents,
    },
  ];

  return {
    currency: CURRENCY,
    // The finish/slab fields are descriptive only for stock; `finance`/`plain` keep the persisted
    // shape identical to a forged quote so nothing downstream has to special-case it.
    input: { finish: "base", subFinish: "plain", slab: "standard", quantity, country },
    lines,
    cardsCents,
    shippingCents: shipping.cents,
    shippingKind: shipping.kind,
    shippingLabel: shipping.label,
    taxCents: null,
    taxLabel: "Not collected at checkout",
    totalCents: cardsCents + shipping.cents,
    unitPriceCents: unit,
    perCardCents: unit,
    bulkTierMin: null,
    savingsCents: 0,
    minQuantity: MIN_QUANTITY,
    maxQuantity: MAX_QUANTITY,
  };
}

function formatCentsForLine(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}
