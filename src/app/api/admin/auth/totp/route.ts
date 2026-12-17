import { z } from "zod";
import { claimAdminTotpStep, toAdminSummary, updateAdmin } from "@/lib/db/admins";
import { writeAudit } from "@/lib/db/audit";
import { decryptTotpSecret, encryptTotpSecret, generateTotpSecret, needsReencryption, totpUri, verifyTotpCode, TOTP_KEY_VERSION } from "@/lib/auth/totp";
import { adminRoute } from "@/lib/api/admin";
import { badRequest, conflict, ok, parse, readJson } from "@/lib/api/http";
import { mfaCodeSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("enable"), code: mfaCodeSchema.shape.code }),
  z.object({ action: z.literal("disable"), code: mfaCodeSchema.shape.code }),
]);

/**
 * POST /api/admin/auth/totp — enrol / enable / disable two-factor for the signed-in admin.
 *   start   → generates a secret, stores it encrypted (not yet enabled), returns base32 + otpauth URI
 *   enable  → verifies a live code against the pending secret, then switches 2FA on
 *   disable → verifies a live code, then clears the secret
 */
export const POST = adminRoute(async (req, _ctx, authed, ipHash) => {
  const body = parse(schema, await readJson(req));
  const admin = authed.admin;

  if (body.action === "start") {
    if (admin.totp_enabled) throw conflict("Two-factor is already enabled");
    const { base32 } = generateTotpSecret();
    await updateAdmin(admin.id, { totp_secret_enc: await encryptTotpSecret(base32), totp_enabled: false, totp_key_version: TOTP_KEY_VERSION });
    return ok({ ok: true, secret: base32, uri: totpUri(admin.email, base32) });
  }

  if (!admin.totp_secret_enc) throw badRequest("Start two-factor enrolment first");
  const secret = await decryptTotpSecret(admin.totp_secret_enc);
  if (!secret) throw badRequest("Stored two-factor secret could not be decrypted. Ask the owner to reset it");
  const verification = verifyTotpCode(secret, body.code);
  if (!verification.valid || verification.timeStep === null) {
    throw badRequest("That code didn't match. Make sure your authenticator is set to TOTP / 6 digits / 30 seconds", { code: "Invalid code" });
  }
  // The code used to enrol must not double as the code that signs in a moment later.
  if (!(await claimAdminTotpStep(admin.id, verification.timeStep))) {
    throw badRequest("That code has already been used. Wait for the next one.", { code: "Code already used" });
  }

  if (body.action === "enable") {
    // Completing enrolment is also the natural moment to migrate a secret written under the old
    // key (or the old SESSION_SECRET-derived key) onto the current one.
    const secretPatch = needsReencryption(admin.totp_secret_enc)
      ? { totp_secret_enc: await encryptTotpSecret(secret), totp_key_version: TOTP_KEY_VERSION }
      : {};
    const updated = await updateAdmin(admin.id, { ...secretPatch, totp_enabled: true });
    await writeAudit({ actor: admin, action: "admin.totp.enable", entityType: "admin", entityId: admin.id, entityLabel: admin.email, ipHash });
    // NOTE: `AdminSummary`, never the raw row — the raw row carries `totp_secret_enc`.
    return ok({ ok: true, admin: toAdminSummary(updated) });
  }

  const updated = await updateAdmin(admin.id, { totp_enabled: false, totp_secret_enc: null, totp_key_version: null });
  await writeAudit({ actor: admin, action: "admin.totp.disable", entityType: "admin", entityId: admin.id, entityLabel: admin.email, ipHash });
  return ok({ ok: true, admin: toAdminSummary(updated) });
});
