import { assertCronAuthorised } from "@/lib/cron";
import { ok, route } from "@/lib/api/http";
import { runReconcileJob } from "@/lib/jobs/reconcile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/cron/reconcile — the Stripe payment reconciliation sweep.
 *
 * Finds Checkout Sessions that Stripe says are PAID but that never became an order (a webhook that
 * never landed, or one that failed after Stripe's retries) and creates them through the same
 * idempotent path the webhook uses. Anything it still cannot settle is paged to the owner with the
 * session ids, so a payment is never silently stranded.
 *
 * Runs as part of `/api/cron/daily`; this endpoint is for running it on its own (`curl` with the
 * cron secret), e.g. right after a Stripe outage. See `src/lib/jobs/reconcile.ts`.
 */
export const GET = route(async (req) => {
  assertCronAuthorised(req);
  return ok(await runReconcileJob());
});
