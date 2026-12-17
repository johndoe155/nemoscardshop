import "server-only";
import { sendEmail } from "./client";
import { claimDueEmails, markEmailFailed, markEmailSent, markEmailSkipped, renderOutboxMessage } from "@/lib/db/outbox";
import type { EmailOutboxRow } from "@/lib/db/database.types";
import { isProduction } from "@/lib/env";
import { reportAlert } from "@/lib/observability";

/**
 * Outbox delivery.
 *
 * `flushEmailOutbox()` is called at the end of every flow that enqueued mail (webhook, status poll,
 * admin action, cron). It delivers everything that is due right now and reschedules anything that
 * fails, so the caller never has to think about email semantics:
 *
 *   • delivery success  → status = sent
 *   • no provider (dev) → status = skipped (terminal, reason kept)
 *   • transient failure → backoff, retried by /api/cron/email
 *   • exhausted retries → status = failed + a critical alert
 *
 * It never throws: an email problem must not roll back an order.
 *
 * Concurrency: rows are CLAIMED with a lease in the database (`claim_due_emails`), not merely read,
 * so two flushes in different processes never deliver the same message. The `inflight` promise below
 * is only an optimisation for concurrent callers inside one process.
 */

export interface FlushResult {
  attempted: number;
  sent: number;
  failed: number;
  skipped: number;
}

let inflight: Promise<FlushResult> | null = null;

/**
 * Delivers due emails. Concurrent calls in the same process share one flush (the webhook, the status
 * poll and the cron firing together shouldn't triple-deliver the same rows); calls in different
 * processes are kept apart by the claim lease.
 */
export async function flushEmailOutbox(options: { limit?: number } = {}): Promise<FlushResult> {
  if (inflight) return inflight;
  inflight = run(options.limit ?? 25).finally(() => {
    inflight = null;
  });
  return inflight;
}

async function run(limit: number): Promise<FlushResult> {
  const result: FlushResult = { attempted: 0, sent: 0, failed: 0, skipped: 0 };
  let rows: EmailOutboxRow[];
  try {
    rows = await claimDueEmails(limit);
  } catch (err) {
    await reportAlert({ level: "error", title: "email outbox read failed", error: err });
    return result;
  }

  for (const row of rows) {
    result.attempted += 1;
    const delivery = await deliverOne(row);
    if (delivery === "sent") result.sent += 1;
    else if (delivery === "skipped") result.skipped += 1;
    else result.failed += 1;
  }
  return result;
}

async function deliverOne(row: EmailOutboxRow): Promise<"sent" | "failed" | "skipped"> {
  let message: Awaited<ReturnType<typeof renderOutboxMessage>>;
  try {
    // Substitutes the sealed secret (a live sign-in link, an unsubscribe token) for its placeholder.
    message = await renderOutboxMessage(row);
  } catch (err) {
    // Never deliver a body that still says `{{secret}}`: the recipient would get a broken link and
    // the send would look successful.
    await safeFail(row, (err as Error).message);
    return "failed";
  }

  let outcome: Awaited<ReturnType<typeof sendEmail>>;
  try {
    outcome = await sendEmail({
      to: row.to_email,
      subject: row.subject,
      html: message.html,
      text: message.text,
      replyTo: row.reply_to ?? undefined,
      headers: message.headers,
      // One key per logical message, so a retry after a lost response (or a worker that died
      // between "sent" and "marked sent") returns the original send instead of a second email.
      idempotencyKey: row.dedupe_key,
    });
  } catch (err) {
    // sendEmail is supposed to swallow, but never trust that in an outbox loop.
    await safeFail(row, (err as Error).message);
    return "failed";
  }

  if (outcome.ok && outcome.skipped) {
    /*
     * No RESEND_API_KEY. In development that is expected and the row is parked as `skipped` so the
     * local outbox does not fill with retries. In production it means the deployment is missing a
     * secret: marking the row terminal would throw the customer's receipt (or an admin's sign-in
     * link) away for ever, and nothing would alert. It is recorded as a FAILURE instead, so it is
     * retried with backoff, surfaces in the outbox alert, and goes out the moment the key is set.
     */
    if (isProduction()) {
      await safeFail(row, "RESEND_API_KEY is not configured — no email can be delivered from this deployment");
      return "failed";
    }
    await markEmailSkipped(row.id, "RESEND_API_KEY not configured").catch(() => undefined);
    return "skipped";
  }
  if (outcome.ok) {
    await markEmailSent(row.id, outcome.id ?? null).catch(async (err) => {
      await reportAlert({ level: "error", title: "email outbox mark-sent failed", detail: row.dedupe_key, error: err });
    });
    return "sent";
  }

  await safeFail(row, outcome.error ?? "unknown send failure");
  return "failed";
}

async function safeFail(row: EmailOutboxRow, message: string): Promise<void> {
  try {
    const { exhausted, nextAttemptAt } = await markEmailFailed(row, message);
    if (exhausted) {
      await reportAlert({
        level: "critical",
        title: "email delivery exhausted its retries",
        detail: `${row.dedupe_key} → ${row.to_email}: ${message}`,
        context: { outboxId: row.id, orderId: row.order_id, attempts: row.attempts + 1 },
      });
    } else {
      await reportAlert({
        level: "warning",
        title: "email delivery failed — retrying",
        detail: `${row.dedupe_key} → ${row.to_email}: ${message}`,
        context: { outboxId: row.id, orderId: row.order_id, nextAttemptAt },
      });
    }
  } catch (err) {
    await reportAlert({ level: "error", title: "email outbox mark-failed failed", detail: row.dedupe_key, error: err });
  }
}
