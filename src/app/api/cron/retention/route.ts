import { assertCronAuthorised } from "@/lib/cron";
import { ok, route } from "@/lib/api/http";
import { runRetentionJob } from "@/lib/jobs/retention";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/cron/retention — data-lifecycle job (artwork purge, orphan sweep, deletion queue).
 *
 * Runs as part of `/api/cron/daily`; this endpoint is for running it on its own (`curl` with the
 * cron secret). See `src/lib/jobs/retention.ts`.
 */
export const GET = route(async (req) => {
  assertCronAuthorised(req);
  return ok(await runRetentionJob());
});
