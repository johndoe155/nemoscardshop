import { NextResponse } from "next/server";
import { consumeMagicLink } from "@/lib/auth/magicLink";
import { setPreAuthCookie, setSessionCookie } from "@/lib/auth/session";
import { assertRateLimit } from "@/lib/rateLimit";
import { getClientIp, json, route } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/auth/verify?token=… — consumes a magic link.
 *
 * The contract is JSON, because the page that calls it (`/admin/login/verify`) reads a JSON body:
 * `{ ok: true, mfaRequired: boolean }` on success, `{ ok: false, error: { message } }` otherwise.
 *
 * This route used to answer with 303 redirects. `fetch()` follows redirects, so the page received
 * the HTML of `/admin` (or of the login screen), `res.json()` threw, and the admin was shown a
 * parse error with no way forward — the magic link appeared to be broken for every user. The
 * redirect response is only used for the plain browser case where JS is off (`?redirect=1`).
 *
 * It stays side-effecting on GET (it sets the session cookie) but only ever issues a session for a
 * live, active admin; the token itself is single-use (consumed in the database before this returns).
 */
export const GET = route(async (req) => {
  const url = new URL(req.url);
  const token = url.searchParams.get("token") ?? "";
  const wantsRedirect = url.searchParams.get("redirect") === "1";
  const redirectTo = (path: string) => NextResponse.redirect(new URL(path, url.origin), { status: 303 });

  const ip = getClientIp(req);
  // Throttle per IP AND per token: a leaked token can't be brute-forced, and one IP can't spray.
  await assertRateLimit("auth", ip, token.slice(0, 24));

  if (!/^[a-f0-9]{32,128}$/i.test(token)) {
    if (wantsRedirect) return redirectTo("/admin/login?error=invalid");
    return json({ ok: false, error: { message: "This sign-in link is malformed. Request a new one.", code: "invalid_token" } }, { status: 400 });
  }

  const admin = await consumeMagicLink(token);
  if (!admin || !admin.is_active) {
    if (wantsRedirect) return redirectTo("/admin/login?error=expired");
    return json(
      { ok: false, error: { message: "This sign-in link has expired or has already been used. Request a new one.", code: "expired_token" } },
      { status: 401 }
    );
  }

  if (admin.totp_enabled && admin.totp_secret_enc) {
    await setPreAuthCookie({ sub: admin.id, email: admin.email, step: "mfa" });
    if (wantsRedirect) return redirectTo("/admin/login/mfa");
    return json({ ok: true, mfaRequired: true });
  }

  await setSessionCookie(
    { sub: admin.id, email: admin.email, name: admin.display_name || admin.email, role: admin.role, via: "magic-link" },
    { ip, userAgent: req.headers.get("user-agent") }
  );
  if (wantsRedirect) return redirectTo("/admin");
  return json({ ok: true, mfaRequired: false });
});
