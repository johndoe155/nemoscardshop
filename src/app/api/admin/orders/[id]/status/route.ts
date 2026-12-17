import { getOrderRow } from "@/lib/db/orders";
import { changeOrderStatus, clearOrderReview } from "@/lib/orders/service";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { notFound, ok, parse, readJson } from "@/lib/api/http";
import { statusChangeSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/admin/orders/:id/status — one-click status change: writes the event, sends the email, audits.
 *
 * `{ clearReview: true, note }` lifts a review hold instead of changing status. Clearing is
 * owner-only: it is the decision that an order whose amount or stock did not add up may be made.
 */
export const POST = adminRoute<Ctx>(async (req, ctx, authed, ipHash) => {
  const { id } = await ctx.params;
  const body = parse(statusChangeSchema, await readJson(req));
  const order = await getOrderRow(id);
  if (!order) throw notFound("Order not found");

  if (body.clearReview) {
    await requireOwnerApi();
    const result = await clearOrderReview(order, { admin: authed.admin, ipHash }, body.note ?? null);
    return ok({ ok: true, order: result.order, changed: result.changed });
  }

  const result = await changeOrderStatus(order, body.status!, { admin: authed.admin, ipHash }, body.note ?? null);
  return ok({ ok: true, order: result.order, changed: result.changed });
});
