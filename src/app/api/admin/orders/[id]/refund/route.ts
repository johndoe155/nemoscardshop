import { getOrderRow } from "@/lib/db/orders";
import { refundOrderAndRecord } from "@/lib/orders/service";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { notFound, ok, parse, readJson } from "@/lib/api/http";
import { refundSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/admin/orders/:id/refund — full or partial refund through Stripe (audited). */
export const POST = adminRoute<Ctx>(async (req, ctx, authed, ipHash) => {
  await requireOwnerApi();
  const { id } = await ctx.params;
  const body = parse(refundSchema, await readJson(req));
  const order = await getOrderRow(id);
  if (!order) throw notFound("Order not found");

  const result = await refundOrderAndRecord(order, { amountCents: body.amountCents, reason: body.reason, note: body.note || undefined }, { admin: authed.admin, ipHash });
  return ok({ ok: true, refund: result.refund, order: result.order });
});
