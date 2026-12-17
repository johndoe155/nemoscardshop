import {
  FINISH_IDS,
  FINISH_LABELS,
  SINGLE_PRICE_CENTS,
  formatCents,
  isFinishId,
  type FinishId,
} from "@/lib/pricing/catalog";

/**
 * Foil type ⇄ price tag rules for gallery images.
 *
 * "Foil type" is the storefront's `finish` (base / holo / sparkle / cracked-ice / star). The ONE
 * source of truth for what each foil costs is `SINGLE_PRICE_CENTS` in `lib/pricing/catalog.ts`;
 * nothing here hard-codes a price. Everything in this file is pure (no React, no server-only
 * imports) so the admin screens, the bulk API route and the tests all apply the same rules.
 *
 * The rule an admin has to be able to predict:
 *
 *   • A price tag "follows" its foil: when it is empty, or still equals the OLD foil's default,
 *     changing the foil moves the price to the NEW foil's default.
 *   • A price the admin typed themselves (anything else) is a CUSTOM price. It is never
 *     overwritten silently: the screens keep it and offer a one-click "use default" instead.
 *     Bulk actions let the admin opt in to overwriting custom prices explicitly.
 */

export { FINISH_IDS, FINISH_LABELS, isFinishId, type FinishId };

/** Longest price label the API accepts (`galleryItemSchema.priceLabel`). */
export const PRICE_LABEL_MAX = 20;

export const FOIL_OPTIONS: ReadonlyArray<{ value: FinishId; label: string }> = FINISH_IDS.map((id) => ({
  value: id,
  label: FINISH_LABELS[id],
}));

/** The established price tag for a foil, e.g. `holo` → `$25`, `star` → `$40`. */
export function defaultPriceLabel(finish: FinishId): string {
  return formatCents(SINGLE_PRICE_CENTS[finish]);
}

/** Display name for any stored foil value; anything unrecognised reads as "Unset". */
export function foilLabel(finish: string | null | undefined): string {
  return isFinishId(finish) ? FINISH_LABELS[finish] : "Unset";
}

/**
 * Canonical form of a price label for comparison: `"$25"`, `"$25.00"`, `" 25 "` and `"$ 25"` are all
 * the same price. Returns `null` for an empty label and the trimmed, lower-cased text for labels
 * that are not a plain amount (e.g. `"From $25"`), which therefore only equal themselves.
 */
export function canonicalPrice(label: string | null | undefined): string | null {
  const text = (label ?? "").trim();
  if (!text) return null;
  const amount = text.replace(/^\$\s*/, "").replace(/,/g, "");
  if (/^\d+(\.\d{1,2})?$/.test(amount)) {
    const cents = Math.round(Number(amount) * 100);
    return `usd:${cents}`;
  }
  return `text:${text.replace(/\s+/g, " ").toLowerCase()}`;
}

export function pricesEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = canonicalPrice(a);
  const right = canonicalPrice(b);
  return left !== null && left === right;
}

/**
 * Turns what an admin typed into the label that is stored. A bare amount (`40`, `1,200`, `12.5`)
 * gets its `$`; anything else is kept as written (trimmed, single-spaced). Empty → `null`.
 */
export function normalizePriceInput(raw: string): string | null {
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text) return null;
  if (/^\d[\d,]*(\.\d{1,2})?$/.test(text)) return `$${text}`;
  return text;
}

export type PriceState =
  /** No price label at all. */
  | "empty"
  /** The label equals the foil's default price. */
  | "default"
  /** The label differs from the foil's default price (an override). */
  | "custom"
  /** The foil is unset or unrecognised, so there is nothing to compare against. */
  | "no-foil";

export function priceState(finish: string | null | undefined, priceLabel: string | null | undefined): PriceState {
  if (!isFinishId(finish)) return "no-foil";
  if (canonicalPrice(priceLabel) === null) return "empty";
  return pricesEqual(priceLabel, defaultPriceLabel(finish)) ? "default" : "custom";
}

export type PriceChangeMode =
  /** Change the foil only. */
  | "keep"
  /** Move the price to the new foil's default, but never replace a custom price. (Default.) */
  | "sync"
  /** Always set the price to the new foil's default, custom prices included. */
  | "sync-all";

export interface PriceDecision {
  /** The price label to store after the change (may equal the current one). */
  price: string | null;
  /** True when `price` differs from what the item has now. */
  changed: boolean;
  /** True when a custom price was deliberately left alone. */
  keptCustom: boolean;
}

/**
 * What should happen to the price tag when an item's foil goes from `from` to `to`?
 *
 * Pure and total: used by the inline list controls, the edit form and the upload queue (to preview
 * the result before it is sent) and by the bulk route (to decide per item on the server).
 */
export function priceAfterFoilChange(
  from: string | null | undefined,
  to: FinishId,
  current: string | null | undefined,
  mode: PriceChangeMode = "sync",
): PriceDecision {
  const next = defaultPriceLabel(to);
  const currentNormalized = normalizePriceInput(current ?? "");
  if (mode === "keep") return { price: currentNormalized, changed: false, keptCustom: false };

  const before = priceState(from, current);
  // "empty" and "default" follow the foil; "no-foil" has no reference price, so a typed price is
  // treated as custom (we cannot prove the admin did not choose it) and an empty one follows.
  const follows = before === "empty" || before === "default" || (before === "no-foil" && canonicalPrice(current) === null);
  if (mode === "sync-all" || follows) {
    return { price: next, changed: !pricesEqual(current, next), keptCustom: false };
  }
  return { price: currentNormalized, changed: false, keptCustom: true };
}

/** `"Star default $40"` — the hint shown next to a price field. */
export function defaultHint(finish: string | null | undefined): string | null {
  return isFinishId(finish) ? `${FINISH_LABELS[finish]} default ${defaultPriceLabel(finish)}` : null;
}

/** A launch-set card (`src/data/gallery.ts`) as the marquee admin needs to see it. */
export interface MarqueeFoilEntry {
  id: string;
  name: string;
  collection: string;
  image: string;
  /** The foil baked into the launch data. */
  defaultFinish: FinishId;
  /** The foil the marquee shows now (the admin's override, or the launch foil). */
  finish: FinishId;
  overridden: boolean;
}
