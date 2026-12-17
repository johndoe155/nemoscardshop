import { NextResponse } from "next/server";
import { clearAuthCookies, getSession, revokeSession } from "@/lib/auth/session";
import { ok, route } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/logout — clears the session and pre-auth cookies.
 *
 * Two callers, two response shapes:
 *   • the header's plain `<form action="/api/auth/logout?redirect=/admin/login">` — a browser
 *     navigation. It used to receive `{"ok":true}` and render it as the page text, so signing out
 *     looked like a bug ("a JSON page");
 *   • `fetch("/api/auth/logout", { method: "POST" })` — expects JSON.
 *
 * The redirect is only honoured for a same-origin RELATIVE path (never `//evil.com`), and only on
 * POST, so the endpoint cannot be used as an open redirect.
 *
 * Signing out also revokes the session row. Clearing the cookie alone left the token valid until its
 * expiry, so a copy taken earlier (shared machine, stolen laptop, proxy log) kept working after the
 * admin had signed out — the exact thing "sign out" is supposed to stop.
 */
export const POST = route(async (req) => {
  const session = await getSession().catch(() => null);
  if (session) await revokeSession(session.jti, "signed out").catch((err) => console.error("[auth] revoke on logout failed", err));
  await clearAuthCookies();

  const redirectTo = new URL(req.url).searchParams.get("redirect");
  if (redirectTo && redirectTo.startsWith("/") && !redirectTo.startsWith("//")) {
    // Relative Location on purpose: resolving against `req.url` produced the process bind address
    // (http://0.0.0.0:3000/admin/login) behind a proxy, i.e. a redirect nobody can follow. A
    // root-relative Location is legal (RFC 9110 §10.2.2) and always lands on the origin the browser
    // actually asked for. `//host` is rejected above so this can't be used as an open redirect.
    return new NextResponse(null, {
      status: 303,
      headers: { Location: redirectTo, "Cache-Control": "no-store" },
    });
  }

  return ok({ ok: true });
});
