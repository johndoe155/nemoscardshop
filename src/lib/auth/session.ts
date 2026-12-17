import "server-only";
import { cookies } from "next/headers";
import { db, DbError } from "@/lib/db/client";
import { env, isProduction } from "@/lib/env";
import { hashIp } from "@/lib/auth/magicLink";
import {
  PREAUTH_COOKIE,
  SESSION_COOKIE,
  signAdminSession,
  signPreAuthSession,
  verifyAdminSessionToken,
  verifyPreAuthSession as verifyPreAuthToken,
  type AdminRole,
  type AdminSession,
  type PreAuthSession,
} from "./sessionToken";

export { PREAUTH_COOKIE, SESSION_COOKIE };
export type { AdminRole, AdminSession, PreAuthSession };

/**
 * Admin sessions: a signed JWT in an httpOnly cookie PLUS a row in `admin_sessions`.
 *
 * The cookie alone used to be the whole session. That made "sign out" cosmetic — the token stayed
 * valid until its `exp`, so a cookie copied off a shared machine, a browser extension, a proxy log or
 * a stolen laptop unlocked the admin for up to ADMIN_SESSION_TTL_HOURS with no way to stop it.
 * Every session is now recorded server-side with a `jti`; signing out, deactivating an admin or
 * rotating a credential revokes the row, and a cookie whose `jti` is missing, expired or revoked is
 * refused on the very next request even though its signature is still perfect.
 */

const cookieBase = () => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: isProduction(),
  path: "/",
});

/** Issues a session: records it server-side, then sets the cookie. */
export async function setSessionCookie(
  session: Omit<AdminSession, "jti">,
  meta: { ip?: string | null; userAgent?: string | null } = {}
): Promise<void> {
  const jti = crypto.randomUUID();
  const ttlHours = env().ADMIN_SESSION_TTL_HOURS;
  const { error } = await db().from("admin_sessions").insert({
    jti,
    admin_id: session.sub,
    expires_at: new Date(Date.now() + ttlHours * 3_600_000).toISOString(),
    ip_hash: meta.ip ? await hashIp(meta.ip).catch(() => null) : null,
    user_agent: meta.userAgent?.slice(0, 300) ?? null,
  });
  // No row, no cookie: a session we cannot revoke is exactly what this replaces.
  if (error) throw new DbError(`setSessionCookie: ${error.message}`, error.code, error.hint, error.details);

  const token = await signAdminSession(session, jti);
  const store = await cookies();
  store.set(SESSION_COOKIE, token, { ...cookieBase(), maxAge: ttlHours * 3600 });
}

export async function setPreAuthCookie(session: PreAuthSession): Promise<void> {
  const token = await signPreAuthSession(session);
  const store = await cookies();
  store.set(PREAUTH_COOKIE, token, { ...cookieBase(), maxAge: 10 * 60 });
}

export async function clearAuthCookies(): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, "", { ...cookieBase(), maxAge: 0 });
  store.set(PREAUTH_COOKIE, "", { ...cookieBase(), maxAge: 0 });
}

/** Ends one session server-side. Idempotent. */
export async function revokeSession(jti: string, reason: string): Promise<void> {
  const { error } = await db()
    .from("admin_sessions")
    .update({ revoked_at: new Date().toISOString(), revoked_reason: reason.slice(0, 200) })
    .eq("jti", jti)
    .is("revoked_at", null);
  if (error) throw new DbError(`revokeSession: ${error.message}`, error.code, error.hint, error.details);
}

/** Ends every live session for an admin (deactivated, role changed, 2FA reset). */
export async function revokeAllSessions(adminId: string, reason: string): Promise<number> {
  const { data, error } = await db()
    .from("admin_sessions")
    .update({ revoked_at: new Date().toISOString(), revoked_reason: reason.slice(0, 200) })
    .eq("admin_id", adminId)
    .is("revoked_at", null)
    .select("jti");
  if (error) throw new DbError(`revokeAllSessions: ${error.message}`, error.code, error.hint, error.details);
  return (data ?? []).length;
}

/**
 * The session for this request, or null.
 *
 * Verifies the cookie AND the server-side row. A database that is unreachable fails closed: the
 * admin is bounced to sign-in rather than let an unverifiable cookie through.
 */
export async function getSession(): Promise<AdminSession | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const session = await verifyAdminSessionToken(token);
  if (!session) return null;

  const { data, error } = await db()
    .from("admin_sessions")
    .select("jti, admin_id, expires_at, revoked_at")
    .eq("jti", session.jti)
    .maybeSingle();
  if (error) {
    console.error("[auth] session lookup failed — refusing the session", error);
    return null;
  }
  if (!data || data.revoked_at || data.admin_id !== session.sub) return null;
  if (new Date(data.expires_at as string).getTime() <= Date.now()) return null;
  return session;
}

export async function getPreAuthSession(): Promise<PreAuthSession | null> {
  const store = await cookies();
  const token = store.get(PREAUTH_COOKIE)?.value;
  return token ? verifyPreAuthToken(token) : null;
}
