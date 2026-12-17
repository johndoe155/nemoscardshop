import { z } from "zod";
import { requeueEmail } from "@/lib/db/outbox";
import { writeAudit } from "@/lib/db/audit";
import { adminRoute } from "@/lib/api/admin";
import { conflict, ok, parse, readJson } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requeueSchema = z.object({ id: z.string().uuid() });

/**
 * POST /api/admin/outbox — requeue one message for delivery.
 *
 * Only `failed`, `pending` and `skipped` rows can be requeued: a message that has already been
 * delivered is never reset to pending, because the next flush would send the customer a second copy.
 * Any signed-in admin may do this — a stuck receipt is an operational problem, not a money decision.
 */
export const POST = adminRoute(async (req, _ctx, authed, ipHash) => {
  const { id } = parse(requeueSchema, await readJson(req));
  const row = await requeueEmail(id);
  if (!row) throw conflict("That message can’t be requeued: it was already delivered, or it no longer exists.");

  await writeAudit({
    actor: authed.admin,
    action: "email_outbox.requeue",
    entityType: "email_outbox",
    entityId: row.id,
    entityLabel: `${row.kind} → ${row.to_email}`,
    after: { status: row.status, attempts: row.attempts, next_attempt_at: row.next_attempt_at },
    ipHash,
  });
  return ok({ ok: true, row });
});
