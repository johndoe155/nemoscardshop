import "server-only";
import type { AuthedAdmin } from "@/lib/auth/guard";
import { hashIp } from "@/lib/auth/magicLink";
import { requireAdminApi } from "@/lib/auth/guard";
import { getClientIp, route, type ApiError } from "./http";

type AdminHandler<C> = (req: Request, ctx: C, authed: AuthedAdmin, ipHash: string | null) => Promise<Response> | Response;

/**
 * Wraps an admin API handler: verifies the session cookie server-side (every admin route, not just
 * the UI), re-reads the admin row, and hands the handler a keyed IP hash for the audit trail.
 */
export function adminRoute<C = unknown>(handler: AdminHandler<C>) {
  return route<C>(async (req, ctx) => {
    const authed = await requireAdminApi();
    const ip = getClientIp(req);
    const ipHash = await hashIp(ip).catch(() => null);
    return handler(req, ctx, authed, ipHash);
  });
}

export type { ApiError };
