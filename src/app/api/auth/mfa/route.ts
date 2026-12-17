import { cookies } from "next/headers";
import { claimAdminTotpStep, getAdmin, updateAdmin as updateAdminRow } from "@/lib/db/admins";
import { getPreAuthSession, setSessionCookie, PREAUTH_COOKIE } from "@/lib/auth/session";
import { decryptTotpSecret, encryptTotpSecret, needsReencryption, verifyTotpCode, TOTP_KEY_VERSION } from "@/lib/auth/totp";
import { assertRateLimit } from "@/lib/rateLimit";
import { ApiError, badRequest, getClientIp, ok, parse, readJson, route, unauthorized } from "@/lib/api/http";
import { mfaCodeSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/mfa — second factor. Requires the pre-auth cookie issued after a valid magic
 * link; verifies the 6-digit TOTP against the admin's encrypted secret and upgrades to a full
 * session. Heavily rate limited per IP and per admin.
 */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  const pre = await getPreAuthSession();
  if (!pre) throw unauthorized("Your sign-in link has expired. Request a new one");

  await assertRateLimit("auth", ip, pre.sub);
  const { code } = parse(mfaCodeSchema, await readJson(req));

  const admin = await getAdmin(pre.sub);
  if (!admin || !admin.is_active || !admin.totp_secret_enc) throw unauthorized("Your sign-in link has expired. Request a new one");

  const secret = await decryptTotpSecret(admin.totp_secret_enc);
  if (!secret) {
    console.error("[auth] could not decrypt TOTP secret — SESSION_SECRET changed?");
    throw new ApiError(500, "Two-factor secrets can't be decrypted. Ask the shop owner to reset 2FA.", "totp_decrypt_failed");
  }

  const verification = verifyTotpCode(secret, code);
  if (!verification.valid || verification.timeStep === null) {
    throw badRequest("That code isn't right. Codes rotate every 30 seconds, so try the current one.", { code: "Invalid code" });
  }

  // Spend the time step. A code is valid for its own 30 seconds plus the ±1 window, so without this
  // the same six digits could be replayed to open any number of sessions.
  const fresh = await claimAdminTotpStep(admin.id, verification.timeStep);
  if (!fresh) {
    throw badRequest("That code has already been used. Wait for the next one.", { code: "Code already used" });
  }

  // Rotation path: if this secret was written under a previous key/version, re-encrypt it now that
  // the code has proved the admin is who they say they are. This is what makes a key rotation
  // self-completing instead of a lockout.
  if (needsReencryption(admin.totp_secret_enc)) {
    await updateAdminRow(admin.id, { totp_secret_enc: await encryptTotpSecret(secret), totp_key_version: TOTP_KEY_VERSION }).catch((err) =>
      console.error("[auth] TOTP re-encryption failed (sign-in continues):", err)
    );
  }

  await setSessionCookie(
    { sub: admin.id, email: admin.email, name: admin.display_name || admin.email, role: admin.role, via: "magic-link+totp" },
    { ip, userAgent: req.headers.get("user-agent") }
  );
  const store = await cookies();
  store.delete(PREAUTH_COOKIE);
  return ok({ ok: true, redirectTo: "/admin" });
});
