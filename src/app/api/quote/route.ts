import { assertRateLimit } from "@/lib/rateLimit";
import { computeQuote, computeStockItemQuote } from "@/lib/pricing/quote";
import { getSettings } from "@/lib/db/settings";
import type { ShippingPolicy } from "@/lib/pricing/quote";
import { getClientIp, ok, parse, readJson, route } from "@/lib/api/http";
import { quoteSchema } from "@/lib/validators";
import { getInventoryItem } from "@/lib/db/inventory";
import { env } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/quote — the server-computed price for a selection. The browser displays this; it never
 * sends a price anywhere. Shipping policy comes from shop_settings (free US / flat international).
 */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  await assertRateLimit("quote", ip);

  const input = parse(quoteSchema, await readJson(req));
  const settings = await getSettings();
  const policy: ShippingPolicy = {
    freeCountries: settings.freeShippingCountries,
    internationalCents: settings.internationalShippingCents,
  };
  // A ready-made piece quotes its own price; everything else quotes the forge table. An unknown /
  // unpublished id falls back to the forge quote rather than erroring — this endpoint only draws a
  // number on screen, and `/api/checkout` re-resolves and re-prices (and rejects) authoritatively.
  const stock = input.inventoryItemId
    ? await getInventoryItem(input.inventoryItemId).catch(() => null)
    : null;
  const quote = stock && stock.published
    ? computeStockItemQuote(
        { id: stock.id, title: stock.title, sku: stock.sku, priceCents: stock.price_cents },
        { quantity: input.quantity, country: input.country },
        policy
      )
    : computeQuote(input, policy);
  return ok({ quote, currency: env().STRIPE_CURRENCY });
});
