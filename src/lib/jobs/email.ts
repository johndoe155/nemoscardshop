import "server-only";
import type { CronResult } from "@/lib/cron";
import { flushEmailOutbox } from "@/lib/email/deliver";
import { listExhaustedEmails, countPendingEmails } from "@/lib/db/outbox";
import { listUnsyncedSubscribers, markSubscriberSynced, markSubscriberUnsynced } from "@/lib/db/subscribers";
import { marketingConfigured, marketingProvider, syncSubscriberToProvider } from "@/lib/marketing";
import { reportAlert } from "@/lib/observability";

/**
 * Delivery + provider-sync retry.
 *
 * Two queues that both used to be fire-and-forget:
 *
 *  1. **Email outbox.** Every transactional email is enqueued (with a dedupe key) before delivery is
 *     attempted, so a Resend outage — or a promise that never resolved inside a serverless function —
 *     no longer loses the message. This job retries with backoff; exhausted messages are counted on
 *     the dashboard and alerted here.
 *  2. **Marketing provider sync.** A confirmed subscriber has to reach Klaviyo/Mailchimp. If that
 *     call fails at confirm time the failure is recorded (`provider_sync_error`) rather than lost;
 *     this job retries every unsynced row until it lands.
 *
 * Triggered by the daily Vercel cron (via `/api/cron/daily`) and, optionally, by the hourly GitHub
 * Actions workflow (`.github/workflows/scheduled-jobs.yml`) for faster retries.
 */
export async function runEmailJob(): Promise<CronResult> {
  const started = Date.now();

  const flush = await flushEmailOutbox({ limit: 50 });
  const pending = await countPendingEmails();
  const exhausted = await listExhaustedEmails();

  if (exhausted.length > 0) {
    await reportAlert({
      level: "warning",
      title: "email outbox: messages permanently failed",
      detail: `${exhausted.length} message(s) exhausted their retries. Requeue them from /admin (Email outbox) once the cause is fixed.`,
      context: { count: exhausted.length, first: exhausted[0]?.subject ?? null, recipient: exhausted[0]?.to_email ?? null },
    });
  }

  let synced = 0;
  let syncFailed = 0;
  let provider = "none";
  if (marketingConfigured()) {
    const unsynced = await listUnsyncedSubscribers();
    provider = marketingProvider() ?? "unknown";
    for (const subscriber of unsynced) {
      // The row's status decides direction: a confirmed row is (re)subscribed at the provider, an
      // unsubscribed one is suppressed there. Both are idempotent provider calls.
      const subscribe = subscriber.status === "confirmed";
      try {
        await syncSubscriberToProvider(subscriber.id, subscriber.email, { subscribe });
        await markSubscriberSynced(subscriber.id, provider);
        synced += 1;
      } catch (err) {
        syncFailed += 1;
        await markSubscriberUnsynced(subscriber.id, (err as Error).message);
      }
    }
  }

  const result: CronResult = {
    ok: true,
    job: "email",
    ranAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    delivered: flush.sent,
    failed: flush.failed,
    attempted: flush.attempted,
    skipped: flush.skipped,
    stillPending: pending,
    permanentlyFailed: exhausted.length,
    marketingProvider: provider,
    subscribersSynced: synced,
    subscriberSyncFailures: syncFailed,
  };
  console.info("[cron] email", result);
  return result;
}
