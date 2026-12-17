import { getInquiry, updateInquiry } from "@/lib/db/inquiries";
import { writeAudit } from "@/lib/db/audit";
import { adminRoute } from "@/lib/api/admin";
import { notFound, ok, parse, readJson } from "@/lib/api/http";
import { inquiryUpdateSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/admin/inquiries/:id — move a partnership inquiry through new → contacted → quoted → won/lost. */
export const PATCH = adminRoute<Ctx>(async (req, ctx, authed, ipHash) => {
  const { id } = await ctx.params;
  const body = parse(inquiryUpdateSchema, await readJson(req));
  const before = await getInquiry(id);
  if (!before) throw notFound("Inquiry not found");

  const updated = await updateInquiry(id, { status: body.status, notes: body.notes ?? undefined });
  await writeAudit({
    actor: authed.admin,
    action: `inquiry.status.${body.status}`,
    entityType: "inquiry",
    entityId: id,
    entityLabel: updated.project_name,
    before: { status: before.status, notes: before.notes },
    after: { status: updated.status, notes: updated.notes },
    ipHash,
  });
  return ok({ ok: true, inquiry: updated });
});
