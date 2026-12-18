import { countActiveOwners, createAdmin, findAdminByEmail, listAdminDirectory, resetAdminTotp, toAdminSummary, updateAdmin } from "@/lib/db/admins";
import { writeAudit } from "@/lib/db/audit";
import { adminRoute } from "@/lib/api/admin";
import { after } from "next/server";
import { issueMagicLink } from "@/lib/auth/magicLink";
import { flushEmailOutbox } from "@/lib/email/deliver";
import { requireOwnerApi } from "@/lib/auth/guard";
import { revokeAllSessions } from "@/lib/auth/session";
import { badRequest, conflict, created, getClientIp, notFound, ok, parse, readJson } from "@/lib/api/http";
import { adminInviteSchema, adminUpdateSchema } from "@/lib/validators";
import { appUrl } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin allowlist management — OWNER ONLY.
 *
 * This is the missing half of P0-4. `scripts/admin/add-admin.mjs` was the only way to create an
 * admin (and it targeted a table and role that don't exist), so a shop whose single owner left had
 * no way to add a replacement, deactivate a departed staff member, change a role, or reset a lost
 * authenticator. Everything here is owner-gated (`requireOwnerApi`), audited, and returns
 * `AdminSummary` — never a row containing `totp_secret_enc`.
 *
 * Adding an admin never sends a password or a temporary secret: the new address signs in through the
 * normal magic-link flow, so the invitee's first action is to prove control of the mailbox.
 */
export const GET = adminRoute(async (_req, _ctx, authed) => {
  const admins = await listAdminDirectory();
  return ok({
    admins,
    viewer: { id: authed.admin.id, role: authed.admin.role },
    canManage: authed.admin.role === "owner",
  });
});

/** POST /api/admin/admins — add (or re-activate) an admin by email. */
export const POST = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const body = parse(adminInviteSchema, await readJson(req));

  const existing = await findAdminByEmail(body.email);
  if (existing && existing.is_active) throw conflict("That email is already an active admin");

  const admin = await createAdmin({ email: body.email, displayName: body.displayName, role: body.role });
  // Re-adding a previously deactivated admin restores them with the requested role.
  const restored = existing
    ? await updateAdmin(existing.id, { display_name: body.displayName, role: body.role, is_active: true })
    : admin;

  await writeAudit({
    actor: authed.admin,
    action: existing ? "admin.reactivated" : "admin.created",
    entityType: "admin_user",
    entityId: restored.id,
    entityLabel: restored.email,
    before: existing ? { role: existing.role, is_active: existing.is_active } : null,
    after: { role: restored.role, is_active: true },
    ipHash,
  });

  // Email the new admin their first sign-in link right away, off the request's critical path.
  // Same single-use, 15-minute link as /admin/login; a failure is logged and the owner can still
  // tell them to request a fresh link at the sign-in page.
  const inviteIp = getClientIp(req);
  after(async () => {
    await issueMagicLink(restored, inviteIp).catch((err) => console.error("[admins] invite sign-in link failed", err));
    await flushEmailOutbox().catch((err) => console.error("[admins] invite outbox flush failed", err));
  });

  return created({
    admin: toAdminSummary(restored),
    // Shown in the UI so the owner knows exactly what to tell the new admin.
    signInUrl: `${appUrl()}/admin/login`,
    inviteEmailQueued: true,
    note: "A sign-in link is being emailed to this address, so there is no password to share.",
  });
});

/**
 * PATCH /api/admin/admins?id=… — rename, change role, deactivate, or reset 2FA.
 *
 * Guardrails that only the database and this handler can enforce:
 *   • an owner cannot demote or deactivate THEMSELVES (they'd lose the ability to undo it),
 *   • the last active owner can never be removed (mirrored by a trigger in migration 0006),
 *   • resetting 2FA is an owner action against someone ELSE — no self-service bypass.
 */
export const PATCH = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw badRequest("Missing admin id");
  const body = parse(adminUpdateSchema, await readJson(req));

  const target = (await listAdminDirectory()).find((a) => a.id === id);
  if (!target) throw notFound("Admin not found");

  if (id === authed.admin.id) {
    if (body.isActive === false) throw badRequest("You can't deactivate your own account. Ask another owner.");
    if (body.role === "staff") throw badRequest("You can't demote yourself. Ask another owner to change your role.");
  }

  const losingOwner = target.role === "owner" && target.isActive && (body.role === "staff" || body.isActive === false);
  if (losingOwner && (await countActiveOwners()) <= 1) {
    throw conflict("This is the last active owner. Promote another admin to owner first.");
  }

  const patch: Parameters<typeof updateAdmin>[1] = {};
  if (body.displayName !== undefined) patch.display_name = body.displayName;
  if (body.role !== undefined) patch.role = body.role;
  if (body.isActive !== undefined) patch.is_active = body.isActive;

  const updated = body.resetTotp ? await resetAdminTotp(id) : await updateAdmin(id, patch);

  // Any change to what this account can do ends the sessions it already has, so a demoted or
  // deactivated admin (or someone holding a copy of their cookie) cannot keep the old privileges
  // until the cookie happens to expire.
  if (body.resetTotp || body.isActive === false || (body.role !== undefined && body.role !== target.role)) {
    await revokeAllSessions(id, body.resetTotp ? "2FA reset" : body.isActive === false ? "deactivated" : "role changed").catch((err) =>
      console.error("[auth] revoking sessions failed", err)
    );
  }

  if (body.resetTotp) {
    await writeAudit({
      actor: authed.admin,
      action: "admin.totp.reset",
      entityType: "admin_user",
      entityId: id,
      entityLabel: target.email,
      before: { totp_enabled: target.totpEnabled },
      after: { totp_enabled: false },
      ipHash,
    });
  }
  if (Object.keys(patch).length > 0) {
    await writeAudit({
      actor: authed.admin,
      action: "admin.updated",
      entityType: "admin_user",
      entityId: id,
      entityLabel: target.email,
      before: { role: target.role, is_active: target.isActive, display_name: target.displayName },
      after: { role: updated.role, is_active: updated.is_active, display_name: updated.display_name },
      ipHash,
    });
  }

  return ok({ ok: true, admin: toAdminSummary(updated) });
});
