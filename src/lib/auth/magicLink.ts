import "server-only";
import type { AdminRow } from "@/lib/db/database.types";
import { consumeLoginToken, createLoginToken, touchLogin } from "@/lib/db/admins";
import { appUrl, secretKey } from "@/lib/env";
import { hmacHex, randomToken, sha256Hex } from "@/lib/tokens";
import { sendMagicLink } from "@/lib/email/send";

/**
 * Passwordless admin sign-in. The raw token is only ever in the email link; the database stores
 * its SHA-256. Single use, 15-minute expiry, consumed atomically.
 */

export const MAGIC_LINK_TTL_MINUTES = 15;

/** Keyed hash of a client IP for login/audit rows (never stores the raw IP). */
export async function hashIp(ip: string): Promise<string> {
  // Fixed development key when SESSION_SECRET is absent; production throws instead (see `secretKey`).
  return hmacHex(secretKey("IP pseudonymisation", "nemoscardshop-dev-ip-key"), ip);
}

export async function issueMagicLink(admin: AdminRow, ip: string): Promise<{ url: string }> {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MINUTES * 60_000).toISOString();
  await createLoginToken({ adminId: admin.id, tokenHash, expiresAt, ipHash: await hashIp(ip) });
  const url = `${appUrl()}/admin/login/verify?token=${encodeURIComponent(token)}`;
  await sendMagicLink(admin.email, url, MAGIC_LINK_TTL_MINUTES, tokenHash);
  return { url };
}

/** Returns the admin when the token is valid and unconsumed; null for anything else. */
export async function consumeMagicLink(token: string): Promise<AdminRow | null> {
  const admin = await consumeLoginToken(await sha256Hex(token));
  if (admin) await touchLogin(admin.id).catch((err) => console.warn("[auth] touchLogin failed", err));
  return admin;
}
