import "server-only";
import { env, hasKeys } from "@/lib/env";
import { ApiError } from "@/lib/api/http";

/**
 * Shared guard for every scheduled job.
 *
 * The jobs here destroy customer artwork, anonymise PII and flush email — an unauthenticated
 * endpoint for any of them is a data-loss incident waiting for someone to find the URL. Each cron
 * route requires `Authorization: Bearer $CRON_SECRET`:
 *   • secret missing → 503 (the job refuses to run rather than run open),
 *   • secret wrong   → 401.
 *
 * Vercel Cron sends exactly that header when `CRON_SECRET` is set on the project, so the same code
 * path works for the platform and for a manual `curl` by the owner.
 */
export function assertCronAuthorised(req: Request): void {
  if (!hasKeys("CRON_SECRET")) {
    throw new ApiError(503, "Scheduled jobs are not configured on this deployment (CRON_SECRET missing)", "cron_not_configured");
  }
  const header = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${env().CRON_SECRET}`;
  // Length-safe constant-time-ish comparison; the secret is short and compared once per request.
  if (header.length !== expected.length || !timingSafeEqual(header, expected)) {
    throw new ApiError(401, "Unauthorized", "unauthorized");
  }
}

function timingSafeEqual(a: string, b: string): boolean {
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Job results are always reported, never swallowed — the cron log is the observability. */
export interface CronResult {
  ok: boolean;
  job: string;
  ranAt: string;
  durationMs: number;
  [key: string]: unknown;
}
