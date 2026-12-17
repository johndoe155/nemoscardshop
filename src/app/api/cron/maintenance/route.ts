import { assertCronAuthorised } from "@/lib/cron";
import { ok, route } from "@/lib/api/http";
import { runMaintenanceJob } from "@/lib/jobs/maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/cron/maintenance — housekeeping + the failed-outbox alert.
 *
 * Runs as part of `/api/cron/daily`; this endpoint is for running it on its own (`curl` with the
 * cron secret). See `src/lib/jobs/maintenance.ts`.
 */
export const GET = route(async (req) => {
  assertCronAuthorised(req);
  return ok(await runMaintenanceJob());
});
