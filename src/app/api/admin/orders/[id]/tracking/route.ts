import { getOrderRow } from "@/lib/db/orders";
import { setTracking } from "@/lib/orders/service";
import { adminRoute } from "@/lib/api/admin";
import { notFound, ok, parse, readJson } from "@/lib/api/http";
import { trackingSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/admin/orders/:id/tracking — record a carrier + tracking number entered by hand. */
export const POST = adminRoute<Ctx>(async (req, ctx, authed, ipHash) => {
  const { id } = await ctx.params;
  const body = parse(trackingSchema, await readJson(req));
  const order = await getOrderRow(id);
  if (!order) throw notFound("Order not found");

  const result = await setTracking(order, { carrier: body.carrier, trackingNumber: body.trackingNumber }, { admin: authed.admin, ipHash });
  return ok({ ok: true, order: result.order });
});
