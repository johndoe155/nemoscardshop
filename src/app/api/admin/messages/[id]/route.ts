import { getMessage, updateMessage } from "@/lib/db/messages";
import { writeAudit } from "@/lib/db/audit";
import { adminRoute } from "@/lib/api/admin";
import { notFound, ok, parse, readJson } from "@/lib/api/http";
import { messageUpdateSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/admin/messages/:id — mark a support message read / answered / archived, add notes. */
export const PATCH = adminRoute<Ctx>(async (req, ctx, authed, ipHash) => {
  const { id } = await ctx.params;
  const body = parse(messageUpdateSchema, await readJson(req));
  const before = await getMessage(id);
  if (!before) throw notFound("Message not found");

  const updated = await updateMessage(id, { status: body.status, notes: body.notes ?? undefined });
  await writeAudit({
    actor: authed.admin,
    action: `message.status.${body.status}`,
    entityType: "message",
    entityId: id,
    entityLabel: updated.subject ?? updated.email,
    before: { status: before.status, notes: before.notes },
    after: { status: updated.status, notes: updated.notes },
    ipHash,
  });
  return ok({ ok: true, message: updated });
});
