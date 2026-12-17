import { z } from "zod";
import { suppressSubscriber } from "@/lib/newsletter";
import { writeAudit } from "@/lib/db/audit";
import { adminRoute } from "@/lib/api/admin";
import { notFound, ok, parse, readJson } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ email: z.string().email().max(320) });

/**
 * POST /api/admin/subscribers — suppress one address.
 *
 * The unsubscribe link in an email is the only way a subscriber could ever leave the list, so an
 * address that keeps signing up (or a complaint that arrives by email) had no remedy short of SQL.
 * This is that remedy: it performs the same suppression the link does, pushes it to the marketing
 * provider, and records who did it. Any signed-in admin may use it — stopping mail is the safe
 * direction — and it is idempotent.
 */
export const POST = adminRoute(async (req, _ctx, authed, ipHash) => {
  const { email } = parse(schema, await readJson(req));
  const result = await suppressSubscriber(email);
  if (!result.ok) throw notFound("No subscriber has that address.");

  await writeAudit({
    actor: authed.admin,
    action: "subscriber.suppress",
    entityType: "subscriber",
    entityId: result.email ?? email,
    entityLabel: result.email ?? email,
    after: { status: "unsubscribed", already: result.already, provider_sync_failed: result.providerSyncFailed },
    ipHash,
  });
  return ok({ ok: true, email: result.email, already: result.already, providerSyncFailed: result.providerSyncFailed });
});
