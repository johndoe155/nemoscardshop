import { jwtVerify, SignJWT } from "jose";
import { env, requireKeys } from "@/lib/env";

/**
 * The signed-cookie half of admin sessions — pure, dependency-light, and safe to import from the
 * request proxy (`src/proxy.ts`), which must not pull the database client into its bundle.
 *
 * A valid signature is necessary but NOT sufficient: `src/lib/auth/session.ts` additionally checks
 * that the session's `jti` still exists and has not been revoked. The proxy only uses this to bounce
 * obviously-stale cookies to the sign-in page without a database round trip.
 */

export const SESSION_COOKIE = "nmo_admin_session";
export const PREAUTH_COOKIE = "nmo_admin_preauth";

export type AdminRole = "owner" | "staff";

export interface AdminSession {
  /** admin row id */
  sub: string;
  email: string;
  name: string;
  role: AdminRole;
  /** How the session was established; shown on the settings page. */
  via: "magic-link" | "magic-link+totp";
  /** Server-side session row id. Revoking the row ends the session before the cookie expires. */
  jti: string;
}

export interface PreAuthSession {
  sub: string;
  email: string;
  step: "mfa";
}

function signingKey(): Uint8Array {
  const { SESSION_SECRET } = requireKeys("Admin auth", "SESSION_SECRET");
  return new TextEncoder().encode(SESSION_SECRET);
}

export async function signAdminSession(s: Omit<AdminSession, "jti">, jti: string): Promise<string> {
  return new SignJWT({ email: s.email, name: s.name, role: s.role, via: s.via, jti })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(s.sub)
    .setIssuer("nemoscardshop")
    .setAudience("admin")
    .setIssuedAt()
    .setExpirationTime(`${env().ADMIN_SESSION_TTL_HOURS}h`)
    .sign(signingKey());
}

/** Signature/issuer/audience/expiry check only — the revocation check lives in `session.ts`. */
export async function verifyAdminSessionToken(token: string): Promise<AdminSession | null> {
  try {
    const { payload } = await jwtVerify(token, signingKey(), { issuer: "nemoscardshop", audience: "admin" });
    if (!payload.sub || typeof payload.email !== "string" || typeof payload.jti !== "string") return null;
    const via = payload.via === "magic-link+totp" ? "magic-link+totp" : "magic-link";
    return {
      sub: payload.sub,
      email: payload.email,
      name: typeof payload.name === "string" ? payload.name : payload.email,
      role: payload.role === "owner" ? "owner" : "staff",
      via,
      jti: payload.jti,
    };
  } catch {
    return null;
  }
}

export async function signPreAuthSession(s: PreAuthSession): Promise<string> {
  return new SignJWT({ email: s.email, step: "mfa" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(s.sub)
    .setIssuer("nemoscardshop")
    .setAudience("admin-preauth")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(signingKey());
}

export async function verifyPreAuthSession(token: string): Promise<PreAuthSession | null> {
  try {
    const { payload } = await jwtVerify(token, signingKey(), { issuer: "nemoscardshop", audience: "admin-preauth" });
    if (!payload.sub || typeof payload.email !== "string" || payload.step !== "mfa") return null;
    return { sub: payload.sub, email: payload.email, step: "mfa" };
  } catch {
    return null;
  }
}
