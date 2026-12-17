import { assertCronAuthorised } from "@/lib/cron";
import { ok, route } from "@/lib/api/http";
import { runEmailJob } from "@/lib/jobs/email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/cron/email — email outbox delivery + marketing-provider sync retry.
 *
 * No longer scheduled by `vercel.json` (Hobby cron is once-a-day only; the daily run goes through
 * `/api/cron/daily`). Kept as its own endpoint so the hourly GitHub Actions workflow — and the owner,
 * with `curl` — can drain the outbox without running the purge. See `src/lib/jobs/email.ts`.
 */
export const GET = route(async (req) => {
  assertCronAuthorised(req);
  return ok(await runEmailJob());
});
