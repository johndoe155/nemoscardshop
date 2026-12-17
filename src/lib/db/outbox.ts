import "server-only";
import { db, unwrap, DbError, fetchAllRows, isUniqueViolation } from "./client";
import { openSecret, sealSecret, SECRET_PLACEHOLDER } from "@/lib/crypto/secretBox";
import type { EmailOutboxRow, EmailOutboxStatus } from "./database.types";

/**
 * Transactional email outbox.
 *
 * Every customer- and admin-facing transactional email is written here first, then delivered by
 * `flushEmailOutbox()`. That closes two holes:
 *
 *   1. A webhook that saw `duplicate` (because the post-checkout poll created the order first) sent
 *      nothing, so a paid customer could go without a confirmation forever.
 *   2. `sendEmail()` swallowed failures, so a Resend hiccup silently dropped the mail.
 *
 * `dedupe_key` is unique, so enqueueing the same logical message twice (webhook replay, a
 * double-clicked admin action, a cron racing the request path) is a no-op rather than a second
 * email. Rows that fail are retried with exponential backoff by /api/cron/email (hourly on
 * GitHub Actions, or every five minutes on a Vercel Pro plan — see README §Scheduling).
 */

export interface EnqueueEmailInput {
  /** Logical identity, e.g. `order_confirmation:NMO-ABC123`. Must be stable per message. */
  dedupeKey: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string | null;
  headers?: Record<string, string> | null;
  kind?: string;
  orderId?: string | null;
  /**
   * A live credential that must not be stored in the clear (a magic-link URL). `html`/`text` must
   * contain `SECRET_PLACEHOLDER` wherever it belongs; the value is sealed before insert and
   * substituted at delivery time. See `src/lib/crypto/secretBox.ts`.
   */
  secret?: string | null;
}

/** Inserts the email unless the same `dedupe_key` already exists. Returns the row, or null if it was already queued. */
export async function enqueueEmail(input: EnqueueEmailInput): Promise<EmailOutboxRow | null> {
  // Fail before the insert if the caller forgot the placeholder: a body that still says
  // "{{secret}}" after delivery is a broken sign-in link that looks fine in the admin UI.
  if (input.secret && !input.html.includes(SECRET_PLACEHOLDER) && !input.text.includes(SECRET_PLACEHOLDER)) {
    throw new Error(`enqueueEmail: a secret was supplied for "${input.dedupeKey}" but the body has no ${SECRET_PLACEHOLDER} placeholder`);
  }
  const row = {
    dedupe_key: input.dedupeKey,
    to_email: input.to.toLowerCase(),
    reply_to: input.replyTo ?? null,
    subject: input.subject,
    html: input.html,
    text_body: input.text,
    headers: (input.headers ?? null) as never,
    kind: input.kind ?? "transactional",
    status: "pending" as const,
    order_id: input.orderId ?? null,
    secret: input.secret ? await sealSecret(input.secret) : null,
    next_attempt_at: new Date().toISOString(),
  };

  const { data, error } = await db().from("email_outbox").insert(row).select("*").maybeSingle();
  if (error) {
    // 23505 → already queued. That is the desired outcome, not an error.
    if (error.code === "23505") return null;
    throw new DbError(`enqueueEmail: ${error.message}`, error.code, error.hint, error.details);
  }
  return data;
}

/**
 * CLAIMS up to `limit` due messages for this worker, oldest first, and returns them.
 *
 * This used to be a plain SELECT. Two flushes that overlapped — a Stripe webhook's `after()` and the
 * daily cron, or two serverless instances of the same function — both read the same pending rows and
 * both sent them, so customers got two order confirmations and the shop paid for both. The in-process
 * `inflight` guard in `flushEmailOutbox()` only covers one Node process; a serverless deployment has
 * many.
 *
 * `claim_due_emails` takes the rows with `FOR UPDATE SKIP LOCKED` and stamps a lease, so a row is
 * handed to exactly one worker. The lease expires, so a worker that dies mid-send does not strand
 * the message: the next flush picks it up, and the Resend idempotency key (see `sendEmail`) keeps
 * that retry from delivering a second copy if the first send had in fact gone out.
 */
export async function claimDueEmails(limit = 25, leaseSeconds = 300): Promise<EmailOutboxRow[]> {
  const { data, error } = await db().rpc("claim_due_emails", {
    p_limit: Math.min(100, Math.max(1, limit)),
    p_lease_seconds: leaseSeconds,
  });
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  return (data ?? []) as EmailOutboxRow[];
}

export async function countPendingEmails(): Promise<number> {
  const { count, error } = await db().from("email_outbox").select("id", { count: "exact", head: true }).eq("status", "pending");
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  return count ?? 0;
}

export async function markEmailSent(id: string, providerId: string | null): Promise<void> {
  const { error } = await db()
    .from("email_outbox")
    .update({
      status: "sent",
      sent_at: new Date().toISOString(),
      provider_id: providerId,
      last_error: null,
      claim_token: null,
      claim_expires_at: null,
      // The message has left; nothing will ever need the sealed secret again.
      secret: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
}

export async function markEmailSkipped(id: string, reason: string): Promise<void> {
  // "Skipped" = no provider configured (local development). Terminal, with the reason kept.
  const { error } = await db()
    .from("email_outbox")
    .update({ status: "skipped", last_error: reason, claim_token: null, claim_expires_at: null, secret: null, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
}

/** Records a failed attempt and schedules the next one (exponential backoff, capped at 6 hours). */
export async function markEmailFailed(row: Pick<EmailOutboxRow, "id" | "attempts" | "max_attempts">, error: string): Promise<{ exhausted: boolean; nextAttemptAt: string | null }> {
  const attempts = row.attempts + 1;
  const exhausted = attempts >= row.max_attempts;
  const backoffMs = Math.min(6 * 3_600_000, 60_000 * 2 ** Math.min(attempts, 8));
  const nextAttemptAt = exhausted ? null : new Date(Date.now() + backoffMs).toISOString();

  const { error: dbError } = await db()
    .from("email_outbox")
    .update({
      attempts,
      last_error: error.slice(0, 1000),
      status: exhausted ? "failed" : "pending",
      next_attempt_at: nextAttemptAt ?? new Date().toISOString(),
      // The lease is released as we reschedule: the next attempt is a new claim, not a stale one.
      claim_token: null,
      claim_expires_at: null,
      // A row that will never be retried must not keep a usable credential (e.g. a sign-in link)
      // around for the retention window.
      ...(exhausted ? { secret: null } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", row.id);
  if (dbError) throw new DbError(dbError.message, dbError.code, dbError.hint, dbError.details);
  return { exhausted, nextAttemptAt };
}

export interface OutboxListFilters {
  status?: EmailOutboxStatus | "all";
  orderId?: string;
  page?: number;
  pageSize?: number;
}

/**
 * What the admin outbox screen needs about a message. The rendered bodies (`html`, `text_body`,
 * `headers`) and the sealed secret are deliberately absent: the list is a delivery-status view, and
 * a sign-in link is a live credential that has no business travelling to a browser in a table.
 */
export type OutboxSummary = Omit<EmailOutboxRow, "html" | "text_body" | "headers" | "secret">;

const OUTBOX_SUMMARY_COLUMNS =
  "id, dedupe_key, to_email, reply_to, subject, kind, status, attempts, max_attempts, last_error, provider_id, next_attempt_at, claim_expires_at, sent_at, order_id, created_at, updated_at";

export interface OutboxPage {
  rows: OutboxSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/** Bounded, paginated read for /admin/outbox — never loads the whole table, never loads a body. */
export async function listOutbox(filters: OutboxListFilters = {}): Promise<OutboxPage> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 25));
  const from = (page - 1) * pageSize;
  let query = db().from("email_outbox").select(OUTBOX_SUMMARY_COLUMNS, { count: "exact" });
  if (filters.status && filters.status !== "all") query = query.eq("status", filters.status);
  if (filters.orderId) query = query.eq("order_id", filters.orderId);
  const { data, error, count } = await query.order("created_at", { ascending: false }).range(from, from + pageSize - 1);
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  const rows = (data ?? []) as OutboxSummary[];
  return { rows, total: count ?? rows.length, page, pageSize };
}

/** Statuses a manual retry may start from. A message that was already delivered is never resent. */
export const REQUEUEABLE_STATUSES: readonly EmailOutboxStatus[] = ["failed", "pending", "skipped"];

/**
 * Force a manual retry from the admin UI.
 *
 * Returns null when the row does not exist or is not in a retryable state — a `sent` row must not be
 * turned back into a pending one, because the next flush would deliver the customer a second copy.
 */
export async function requeueEmail(id: string): Promise<OutboxSummary | null> {
  const { data, error } = await db()
    .from("email_outbox")
    .update({
      status: "pending",
      attempts: 0,
      last_error: null,
      next_attempt_at: new Date().toISOString(),
      claim_token: null,
      claim_expires_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .in("status", [...REQUEUEABLE_STATUSES])
    .select(OUTBOX_SUMMARY_COLUMNS)
    .maybeSingle();
  const row = unwrap({ data, error }, "requeueEmail") as OutboxSummary | null;
  return row;
}

/** Rows that gave up — surfaced as an alert count on the dashboard. */
export async function countFailedEmails(): Promise<number> {
  const { count, error } = await db().from("email_outbox").select("id", { count: "exact", head: true }).eq("status", "failed");
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  return count ?? 0;
}

/** Every failed message (all rows, not a truncated page) — used by the email-retry cron digest. */
export async function listExhaustedEmails(): Promise<EmailOutboxRow[]> {
  return fetchAllRows("listExhaustedEmails", 500, (from, to) =>
    db().from("email_outbox").select("*").eq("status", "failed").order("created_at", { ascending: true }).range(from, to)
  );
}

export { isUniqueViolation };

/**
 * The message to actually send for an outbox row: the stored body (and headers) with the sealed
 * secret substituted for its placeholder.
 *
 * Throws when the secret cannot be opened. Sending a sign-in email whose link is the literal text
 * `{{secret}}` is worse than not sending it: the recipient gets a broken link, clicks it, and the
 * delivery looks successful. The caller treats this as a failed attempt.
 */
export async function renderOutboxMessage(
  row: Pick<EmailOutboxRow, "html" | "text_body" | "headers" | "secret">
): Promise<{ html: string; text: string; headers: Record<string, string> | undefined }> {
  const headers = (row.headers ?? undefined) as Record<string, string> | undefined;
  if (!row.secret) return { html: row.html, text: row.text_body, headers };

  const secret = await openSecret(row.secret);
  if (secret === null) throw new Error("the sealed secret could not be opened (wrong SESSION_SECRET?)");

  // The body is HTML: a URL in an href or in text has to be entity-escaped, exactly as the template
  // would have escaped it. The plain-text part and the headers get the raw value.
  const htmlSecret = secret.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const swap = (value: string, replacement: string) => value.split(SECRET_PLACEHOLDER).join(replacement);

  return {
    html: swap(row.html, htmlSecret),
    text: swap(row.text_body, secret),
    headers: headers ? Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, swap(value, secret)])) : undefined,
  };
}
