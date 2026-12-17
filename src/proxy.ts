import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { verifyAdminSessionToken } from "@/lib/auth/sessionToken";

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/admin") && !pathname.startsWith("/admin/login")) {
    const sessionCookie = request.cookies.get("nmo_admin_session")?.value;
    if (!sessionCookie) {
      const loginUrl = new URL("/admin/login", request.url);
      loginUrl.searchParams.set("from", pathname);
      return NextResponse.redirect(loginUrl);
    }

    // Signature-only check: the proxy has no database, so it cannot see revocations. It exists to
    // bounce obviously dead cookies; the authoritative check (cookie + server-side session row +
    // live admin) is `requireAdminPage` / `requireAdminApi`, which run on every admin request.
    const session = await verifyAdminSessionToken(sessionCookie);
    if (!session) {
      const loginUrl = new URL("/admin/login", request.url);
      loginUrl.searchParams.set("from", pathname);
      const res = NextResponse.redirect(loginUrl);
      res.cookies.delete("nmo_admin_session");
      return res;
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*"],
};
