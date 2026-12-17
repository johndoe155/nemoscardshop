import { z } from "zod";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { ok, parse, readJson } from "@/lib/api/http";
import { writeAudit } from "@/lib/db/audit";
import { eraseDataSubject, exportDataSubject, pseudonymForEmail } from "@/lib/db/maintenance";
import { dataRequestSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/admin/data-requests — GDPR/CCPA subject access and erasure. OWNER ONLY.
 *
 * There was no tooling at all: answering "send me everything you hold about me" meant hand-written
 * SQL, and "delete me" was impossible without corrupting the order ledger. Both actions are audited
 * with the admin, the address and (for an erasure) the resulting counts, because "we deleted it" is
 * a claim the shop may have to defend.
 *
 * Financial records are anonymised rather than deleted — an invoice with a name and address is a
 * tax record — but every direct identifier we are not obliged to keep is removed, the subscriber is
 * dropped, and the artwork is queued for deletion.
 */
export const POST = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const body = parse(dataRequestSchema, await readJson(req));

  if (body.action === "export") {
    const data = await exportDataSubject(body.email);
    // The audit row records that an export happened, not the address it was for: a subject access
    // request that leaves the identifier in a second table has not answered the request.
    const pseudonym = await pseudonymForEmail(body.email);
    await writeAudit({
      actor: authed.admin,
      action: "data.export",
      entityType: "data_request",
      entityId: pseudonym,
      entityLabel: pseudonym,
      after: { orders: data.orders.length, messages: data.messages.length, inquiries: data.inquiries.length },
      ipHash,
    });
    return ok({ ok: true, action: "export", data });
  }

  const result = await eraseDataSubject(body.email);
  const pseudonym = await pseudonymForEmail(body.email);
  await writeAudit({
    actor: authed.admin,
    action: "data.erase",
    entityType: "data_request",
    entityId: pseudonym,
    entityLabel: pseudonym,
    after: { ...result },
    ipHash,
  });
  return ok({ ok: true, action: "delete", result });
});

/** GET /api/admin/data-requests?email= — quick "how much do we hold for this address?" preview. */
export const GET = adminRoute(async (req) => {
  await requireOwnerApi();
  const email = z.email().safeParse(new URL(req.url).searchParams.get("email") ?? "");
  if (!email.success) return ok({ ok: false, error: "Provide ?email=" });
  const data = await exportDataSubject(email.data);
  return ok({
    ok: true,
    counts: {
      orders: data.orders.length,
      messages: data.messages.length,
      inquiries: data.inquiries.length,
      subscriber: data.subscriber ? 1 : 0,
    },
  });
});
