/**
 * Sequential job runner for the single daily cron entry.
 *
 * Vercel's Hobby plan only allows cron schedules that fire once a day, so every scheduled job has
 * to hang off one daily invocation instead of its own schedule. This runner is what makes that
 * safe:
 *
 *   • jobs run one after another, in the order given (most important first);
 *   • a job that throws is recorded and the rest still run — a Resend outage must never stop the
 *     90-day artwork purge the privacy policy promises;
 *   • once the shared time budget is spent, the remaining jobs are skipped (and reported as such)
 *     rather than letting the platform kill the function halfway through a purge.
 *
 * Pure on purpose (no env, no database) so the ordering / isolation rules are unit-testable.
 */

export interface RunnableJob<T> {
  name: string;
  run: () => Promise<T>;
}

export type JobOutcome<T> =
  | { name: string; status: "ok"; durationMs: number; result: T }
  | { name: string; status: "failed"; durationMs: number; error: string }
  | { name: string; status: "skipped"; durationMs: 0; reason: string };

export interface RunJobsOptions {
  /** Total wall-clock budget for the whole batch. A job is only *started* while time remains. */
  budgetMs: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

export async function runJobsSequentially<T>(
  jobs: ReadonlyArray<RunnableJob<T>>,
  options: RunJobsOptions
): Promise<JobOutcome<T>[]> {
  const now = options.now ?? Date.now;
  const batchStart = now();
  const outcomes: JobOutcome<T>[] = [];

  for (const job of jobs) {
    if (now() - batchStart >= options.budgetMs) {
      outcomes.push({ name: job.name, status: "skipped", durationMs: 0, reason: "time budget exhausted" });
      continue;
    }
    const jobStart = now();
    try {
      const result = await job.run();
      outcomes.push({ name: job.name, status: "ok", durationMs: now() - jobStart, result });
    } catch (err) {
      outcomes.push({
        name: job.name,
        status: "failed",
        durationMs: now() - jobStart,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return outcomes;
}
