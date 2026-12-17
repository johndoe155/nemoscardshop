import { assertCronAuthorised, type CronResult } from "@/lib/cron";
import { json, route } from "@/lib/api/http";
import { reportAlert } from "@/lib/observability";
import { runJobsSequentially, type JobOutcome, type RunnableJob } from "@/lib/jobs/runner";
import { runRetentionJob } from "@/lib/jobs/retention";
import { runMaintenanceJob } from "@/lib/jobs/maintenance";
import { runEmailJob } from "@/lib/jobs/email";
import { runReconcileJob } from "@/lib/jobs/reconcile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Leave headroom under `maxDuration` so the response (and any alert) still goes out. */
const BUDGET_MS = 240_000;

/**
 * GET /api/cron/daily — the one scheduled entry in `vercel.json`.
 *
 * Vercel's Hobby plan only runs cron jobs once a day (an expression that fires more often fails the
 * deploy), so every scheduled job is chained off this single daily invocation. Order is by
 * importance: the retention purge is a published privacy promise, so it goes first and cannot be
 * starved by a slow email provider. Each job is isolated — a failure is reported and the rest still
 * run — and the response is a 500 if anything failed so it shows up red in Vercel's cron log.
 *
 * The individual `/api/cron/{retention,maintenance,reconcile,email}` endpoints still exist for manual
 * runs and for the hourly GitHub Actions workflow that gives the email outbox faster retries.
 */
const JOBS: ReadonlyArray<RunnableJob<CronResult>> = [
  { name: "retention", run: runRetentionJob },
  { name: "maintenance", run: runMaintenanceJob },
  // Money before mail: a paid session that never became an order is the only job here whose delay
  // is visible to a customer who has already been charged.
  { name: "reconcile", run: () => runReconcileJob() },
  { name: "email", run: runEmailJob },
];

function describeProblem(outcome: JobOutcome<CronResult>): string | null {
  if (outcome.status === "failed") return `${outcome.name} failed: ${outcome.error}`;
  if (outcome.status === "skipped") return `${outcome.name} skipped: ${outcome.reason}`;
  return null;
}

export const GET = route(async (req) => {
  assertCronAuthorised(req);
  const started = Date.now();

  const outcomes = await runJobsSequentially(JOBS, { budgetMs: BUDGET_MS });
  const problems = outcomes.map(describeProblem).filter((line): line is string => line !== null);

  if (problems.length > 0) {
    await reportAlert({
      level: "error",
      title: "daily cron: some jobs did not complete",
      detail: problems.join("; "),
      context: { jobs: outcomes.map((o) => ({ name: o.name, status: o.status })) },
    });
  }

  const body = {
    ok: problems.length === 0,
    job: "daily",
    ranAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    jobs: outcomes,
  };
  console.info("[cron] daily", { ok: body.ok, jobs: outcomes.map((o) => `${o.name}:${o.status}`) });
  return json(body, { status: body.ok ? 200 : 500 });
});
