import { getOrderRow } from "@/lib/db/orders";
import { addNote } from "@/lib/orders/service";
import { adminRoute } from "@/lib/api/admin";
import { notFound, ok, parse, readJson } from "@/lib/api/http";
import { orderNoteSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/admin/orders/:id/note — append an internal note (timeline entry + audit). */
export const POST = adminRoute<Ctx>(async (req, ctx, authed, ipHash) => {
  const { id } = await ctx.params;
  const body = parse(orderNoteSchema, await readJson(req));
  const order = await getOrderRow(id);
  if (!order) throw notFound("Order not found");
  const updated = await addNote(order, authed.admin, body.note, ipHash);
  return ok({ ok: true, order: updated });
});
