import "server-only";
import { redirect } from "next/navigation";
import type { AdminRow } from "@/lib/db/database.types";
import { getAdmin } from "@/lib/db/admins";
import { forbidden, unauthorized } from "@/lib/api/http";
import { getSession, type AdminSession } from "./session";

/**
 * Server-side authorization for every admin surface. The session cookie is verified AND the admin
 * row is re-read on every request, so deactivating an admin (or deleting them) ends access
 * immediately even if their cookie has not expired.
 */

export interface AuthedAdmin {
  session: AdminSession;
  admin: AdminRow;
}

async function resolve(): Promise<AuthedAdmin | null> {
  const session = await getSession();
  if (!session) return null;
  const admin = await getAdmin(session.sub);
  if (!admin || !admin.is_active || admin.email !== session.email) return null;
  return { session, admin };
}

/** For route handlers: throws 401 when unauthenticated. */
export async function requireAdminApi(): Promise<AuthedAdmin> {
  const authed = await resolve();
  if (!authed) throw unauthorized();
  return authed;
}

/** For route handlers that change shop-wide configuration: owners only. */
export async function requireOwnerApi(): Promise<AuthedAdmin> {
  const authed = await requireAdminApi();
  if (authed.admin.role !== "owner") throw forbidden("Only the shop owner can do that");
  return authed;
}

/** For server components (admin layout / pages): redirects to the sign-in page. */
export async function requireAdminPage(): Promise<AuthedAdmin> {
  const authed = await resolve();
  if (!authed) redirect("/admin/login");
  return authed;
}
