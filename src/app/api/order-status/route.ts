import { assertRateLimit } from "@/lib/rateLimit";
import { lookupOrder } from "@/lib/db/orders";
import { getSettingsForCopy } from "@/lib/db/settings";
import { toPublicOrder } from "@/lib/orders/view";
import { trackUrlFor } from "@/lib/email/send";
import { ApiError, getClientIp, ok, parse, readJson, route } from "@/lib/api/http";
import { orderLookupSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/order-status — customer lookup.
 *
 * Requires order number + (email OR tracking token). A miss — wrong number, wrong email, wrong
 * token — always returns the same generic 404 so the endpoint cannot be used to discover which
 * order numbers or email addresses exist. Rate limited per IP AND per order number.
 */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  const input = parse(orderLookupSchema, await readJson(req));
  await assertRateLimit("orderLookup", ip, input.orderNumber);

  const order = await lookupOrder({ orderNumber: input.orderNumber, email: input.email || null, token: input.token || null });
  if (!order) {
    throw new ApiError(404, "We couldn't find an order matching those details", "not_found");
  }

  const settings = await getSettingsForCopy();
  const view = toPublicOrder(order, order.items, order.events, settings, trackUrlFor(order));
  return ok({ order: view });
});
