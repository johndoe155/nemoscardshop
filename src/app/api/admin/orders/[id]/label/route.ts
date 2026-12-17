import { z } from "zod";
import { getOrderRow, listOrderItems } from "@/lib/db/orders";
import { purchaseLabel } from "@/lib/orders/service";
import { createShipment, isShippoConfigured, ShippingError } from "@/lib/shipping/shippo";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { ApiError, notFound, ok, parse, readJson, serviceUnavailable } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

const buySchema = z.object({ carrier: z.string().trim().max(40).optional() });

/**
 * GET /api/admin/orders/:id/label — rate preview for this order's address.
 *
 * A GET must not have side effects: this used to create a NEW Shippo shipment on every render (the
 * order page polls it), littering the account with objects and, on a rate-limited account, failing
 * the preview outright. Now it reuses the shipment already stored on the order and only creates one
 * when explicitly asked (`?create=1`, which the "Refresh rates" button does).
 */
export const GET = adminRoute<Ctx>(async (req, ctx) => {
  const { id } = await ctx.params;
  if (!isShippoConfigured()) throw serviceUnavailable("Shippo is not configured. Enter tracking manually");
  const order = await getOrderRow(id);
  if (!order) throw notFound("Order not found");
  const create = new URL(req.url).searchParams.get("create") === "1";

  try {
    const items = await listOrderItems(order.id);
    const itemCount = items.reduce((sum, item) => sum + (item.quantity ?? 1), 0) || 1;
    const quote = await createShipment(order, {
      itemCount,
      shipmentId: create ? null : order.shippo_shipment_id,
    });
    return ok({
      shipmentId: quote.shipmentId,
      rates: quote.rates,
      // Surfaced to the admin BEFORE they buy: an invalid destination is the #1 cause of a parcel
      // that ships and comes straight back.
      addressWarnings: quote.addressWarnings,
      excludedRates: quote.excludedCount,
      // How the order is packed: weight and box count scale with the quantity, and more than one
      // parcel is a multi-piece shipment (USPS cannot carry it).
      parcelCount: quote.parcelCount,
      unitsPerParcel: quote.unitsPerParcel,
      totalWeightLb: quote.totalWeightLb,
      alreadyLabeled: Boolean(order.label_url || order.shippo_transaction_id),
      labelUrl: order.label_url,
    });
  } catch (err) {
    // An order too large to label automatically is a business answer, not a carrier failure. It has
    // to become an ApiError here: `route()` only understands ApiError, so re-throwing the raw
    // ShippingError would answer 500 "Something went wrong on our end" and hide the instruction.
    if (err instanceof ShippingError && err.status === 409) throw new ApiError(409, err.message, "too_many_parcels");
    throw new ApiError(502, (err as Error).message, "shipping_error");
  }
});

/** POST /api/admin/orders/:id/label — buy the cheapest label (optionally for one carrier) and store tracking. */
export const POST = adminRoute<Ctx>(async (req, ctx, authed, ipHash) => {
  await requireOwnerApi();
  const { id } = await ctx.params;
  if (!isShippoConfigured()) throw serviceUnavailable("Shippo is not configured. Enter tracking manually");
  const body = parse(buySchema, await readJson(req));
  const order = await getOrderRow(id);
  if (!order) throw notFound("Order not found");
  try {
    const result = await purchaseLabel(order, { admin: authed.admin, ipHash }, body.carrier ?? null);
    return ok({ ok: true, order: result.order, label: result.label });
  } catch (err) {
    // The service answers 409 for everything the admin can fix (a label already exists, the order is
    // cancelled or on hold, there is no address, the order needs too many parcels). Wrapping those
    // in a 502 "shipping_error" made a deliberate, actionable answer look like a carrier outage.
    if (err instanceof ApiError) throw err;
    throw new ApiError(502, (err as Error).message, "shipping_error");
  }
});
