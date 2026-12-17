import { getSettings, updateSettings } from "@/lib/db/settings";
import { listAdminDirectory } from "@/lib/db/admins";
import { writeAudit } from "@/lib/db/audit";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { ok, parse, readJson } from "@/lib/api/http";
import { settingsSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/settings — shop settings + the admin allowlist.
 *
 * Two fixes here:
 *   • the allowlist is `listAdminDirectory()`, which selects explicit columns. It used to be
 *     `listAdmins()` → `select("*")`, which shipped `totp_secret_enc` (the encrypted TOTP secret of
 *     every admin) to ANY signed-in staff member's browser;
 *   • the response advertises whether the viewer may change settings, so the UI stops offering
 *     controls the API will refuse.
 */
export const GET = adminRoute(async (_req, _ctx, authed) =>
  ok({
    settings: await getSettings(),
    admins: await listAdminDirectory(),
    viewer: { id: authed.admin.id, role: authed.admin.role },
    canManage: authed.admin.role === "owner",
  })
);

/**
 * PATCH /api/admin/settings — production-time ranges, support address, shipping policy, response
 * promise. OWNER ONLY: shipping rates and production promises are money and customer-facing
 * contracts; staff could previously rewrite them (and the free-shipping country list, which changes
 * what every future order is charged).
 */
export const PATCH = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const body = parse(settingsSchema, await readJson(req));
  const before = await getSettings();
  const settings = await updateSettings(body);
  await writeAudit({
    actor: authed.admin,
    action: "settings.update",
    entityType: "settings",
    entityId: "shop",
    entityLabel: "Shop settings",
    before: before as unknown as Record<string, unknown>,
    after: settings as unknown as Record<string, unknown>,
    ipHash,
  });
  return ok({ ok: true, settings });
});
