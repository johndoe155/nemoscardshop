import "server-only";
import { db, DbError, unwrap } from "./client";
import type { ShopSettingsRow } from "./database.types";
import { env } from "@/lib/env";
import { parse } from "@/lib/api/http";
import { reportAlert } from "@/lib/observability";
import { settingsSchema } from "@/lib/validators";

/** Settings as consumed by the rest of the app (camelCase). */
export interface ShopSettings {
  productionDaysMin: number;
  productionDaysMax: number;
  partnershipResponseHours: number;
  supportEmail: string;
  freeShippingCountries: string[];
  internationalShippingCents: number;
  updatedAt: string | null;
}

/** Env-seeded values. Used only when the singleton row does not exist yet (fresh install). */
export function defaultSettings(): ShopSettings {
  const e = env();
  return {
    productionDaysMin: e.PRODUCTION_DAYS_MIN,
    productionDaysMax: e.PRODUCTION_DAYS_MAX,
    partnershipResponseHours: e.PARTNERSHIP_RESPONSE_HOURS,
    supportEmail: e.SUPPORT_EMAIL,
    freeShippingCountries: ["US"],
    internationalShippingCents: e.INTERNATIONAL_SHIPPING_CENTS,
    updatedAt: null,
  };
}

function fromRow(row: ShopSettingsRow): ShopSettings {
  return {
    productionDaysMin: row.production_days_min,
    productionDaysMax: row.production_days_max,
    partnershipResponseHours: row.partnership_response_hours,
    supportEmail: row.support_email,
    freeShippingCountries: row.free_shipping_countries ?? ["US"],
    internationalShippingCents: row.international_shipping_cents,
    updatedAt: row.updated_at,
  };
}

/**
 * The singleton `shop_settings` row — STRICT.
 *
 * A read that fails throws. This used to return the env-seeded defaults for any query error, which
 * meant a transient Supabase outage silently swapped the shipping policy (free-shipping countries,
 * international rate) and the production window for the duration: the quote a customer saw, and the
 * amount Stripe was asked to charge, came from constants instead of the shop's real policy. Every
 * caller whose answer is money or a commitment to a customer (quote, checkout, order creation, the
 * admin editor, the public settings endpoint) must use this and let the request fail.
 *
 * The one fallback left is "no row at all": a database that has never been seeded has no policy to
 * read, and the env-seeded values are what the migration would insert.
 */
export async function getSettings(): Promise<ShopSettings> {
  const { data, error } = await db().from("shop_settings").select("*").eq("id", 1).maybeSingle();
  if (error) throw new DbError(`getSettings: ${error.message}`, error.code, error.hint, error.details);
  return data ? fromRow(data) : defaultSettings();
}

/**
 * Settings for PRESENTATION ONLY (email copy, timeline estimates) — lenient, but never silent.
 *
 * These callers have already done the important thing: the order status has moved, the inquiry is
 * stored, the receipt is being queued. Failing them because a settings row could not be read turns a
 * cosmetic problem into a lost email or a 500 after a successful mutation, so they fall back to the
 * env-seeded values and raise an alert that says so.
 *
 * Never use this for a price, a shipping charge or anything else a customer is charged for.
 */
export async function getSettingsForCopy(): Promise<ShopSettings> {
  try {
    return await getSettings();
  } catch (err) {
    console.warn("[settings] falling back to env defaults for display copy:", (err as Error).message);
    void reportAlert({
      level: "warning",
      title: "shop settings could not be read — display copy is using defaults",
      detail: (err as Error).message,
      error: err,
    });
    return defaultSettings();
  }
}

export async function updateSettings(input: unknown): Promise<ShopSettings> {
  const patch = parse(settingsSchema, input);
  const { data, error } = await db()
    .from("shop_settings")
    .update({
      production_days_min: patch.productionDaysMin,
      production_days_max: patch.productionDaysMax,
      partnership_response_hours: patch.partnershipResponseHours,
      support_email: patch.supportEmail.toLowerCase(),
      free_shipping_countries: patch.freeShippingCountries,
      international_shipping_cents: patch.internationalShippingCents,
      updated_at: new Date().toISOString(),
    })
    .eq("id", 1)
    .select("*")
    .maybeSingle();
  const row = unwrap({ data, error }, "updateSettings") as ShopSettingsRow | null;
  // An update that matched no row used to report success with the submitted values, so a write
  // against a database without the seeded singleton looked saved and was not.
  if (!row) throw new DbError("updateSettings: the shop_settings row is missing — apply the database migrations");
  return fromRow(row);
}
