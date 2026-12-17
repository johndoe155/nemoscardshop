import { z } from "zod";
import { revalidateTag } from "next/cache";
import { CONTENT_TAG, resetClaimToDefault, setClaimValue } from "@/lib/db/siteContent";
import { writeAudit } from "@/lib/db/audit";
import { SITE_CLAIM_MAP } from "@/lib/site/registry";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { badRequest, ok, parse, readJson } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const putSchema = z.object({
  key: z.string().min(1).max(120),
  // Generous ceiling; the registry enforces each claim's real maxLength server-side.
  value: z.string().min(1, "Give it a value").max(500),
});

const deleteSchema = z.object({
  key: z.string().min(1).max(120),
});

/** PUT /api/admin/site-content/claims — set a claim to a new value. */
export const PUT = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const body = parse(putSchema, await readJson(req));
  const def = SITE_CLAIM_MAP[body.key];
  if (!def) throw badRequest("That claim doesn't exist", { key: "Unknown claim" });
  if (body.value.trim().length > def.maxLength) {
    throw badRequest(`Keep it under ${def.maxLength} characters`, { value: `Max ${def.maxLength} characters` });
  }
  const row = await setClaimValue(body.key, body.value, authed.admin.id);
  // The public site reads claims through a tagged cache; without this the edit would not appear
  // for up to 5 minutes (and the share-card metadata would keep the old copy).
  revalidateTag(CONTENT_TAG, "max");
  await writeAudit({ actor: authed.admin, action: "site_claim.update", entityType: "site_claim", entityId: row.key, entityLabel: def.label, after: { value: row.value }, ipHash });
  return ok({ claim: row });
});

/** DELETE /api/admin/site-content/claims?key= — reset a claim to the value currently live at launch. */
export const DELETE = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const key = new URL(req.url).searchParams.get("key") ?? "";
  const body = parse(deleteSchema, { key });
  const def = SITE_CLAIM_MAP[body.key];
  if (!def) throw badRequest("That claim doesn't exist", { key: "Unknown claim" });
  const row = await resetClaimToDefault(body.key, authed.admin.id);
  await writeAudit({ actor: authed.admin, action: "site_claim.reset", entityType: "site_claim", entityId: row.key, entityLabel: def.label, after: { value: row.value }, ipHash });
  return ok({ claim: row });
});
