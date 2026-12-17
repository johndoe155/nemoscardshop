import "server-only";
import { db, unwrap, DbError, fetchAllRows } from "./client";
import type { SubscriberRow } from "./database.types";
export type { SubscriberRow };

export interface SubscribeInput {
  email: string;
  /** SHA-256 of the raw confirmation token (the raw token only ever lives in the email link). */
  tokenHash: string;
  tokenExpiresAt: string;
  /** SHA-256 of the long-lived unsubscribe token. Kept for the life of the subscriber. */
  unsubscribeTokenHash: string;
  source: string | null;
  ipHash: string | null;
  userAgent: string | null;
}

export type SubscribeResult =
  | { kind: "created" | "updated"; subscriber: SubscriberRow }
  | { kind: "already_confirmed"; subscriber: SubscriberRow };

/**
 * Double opt-in, step 1: upsert a `pending` subscriber with a fresh confirmation token.
 *
 * A confirmed subscriber is left untouched (no second confirmation mail, no status churn) — but the
 * unsubscribe token is never rotated, so every link we have ever sent keeps working.
 */
export async function upsertPendingSubscriber(input: SubscribeInput): Promise<SubscribeResult> {
  const email = input.email.toLowerCase();
  const { data: existing, error: findError } = await db().from("email_subscribers").select("*").eq("email", email).maybeSingle();
  if (findError) throw new DbError(findError.message, findError.code, findError.hint);

  if (existing && existing.status === "confirmed") {
    // Leave the row alone. Rotating the unsubscribe token here would invalidate every link the
    // subscriber already has — and since no email is sent for this case, there would be no new
    // link to replace them with: a confirmed subscriber who re-submitted the form would be left
    // unable to unsubscribe from any email in their inbox.
    return { kind: "already_confirmed", subscriber: existing };
  }

  const now = new Date().toISOString();
  const record = {
    email,
    status: "pending" as const,
    confirm_token_hash: input.tokenHash,
    confirm_token_expires_at: input.tokenExpiresAt,
    unsubscribe_token_hash: input.unsubscribeTokenHash,
    confirmed_at: null,
    unsubscribed_at: null,
    unsubscribe_source: null,
    consent_source: input.source,
    consent_ip_hash: input.ipHash,
    consent_user_agent: input.userAgent,
    updated_at: now,
  };

  if (existing) {
    const { data, error } = await db().from("email_subscribers").update(record).eq("id", existing.id).select("*").single();
    return { kind: "updated", subscriber: unwrap({ data, error }, "upsertPendingSubscriber") as SubscriberRow };
  }

  const { data, error } = await db().from("email_subscribers").insert(record).select("*").single();
  return { kind: "created", subscriber: unwrap({ data, error }, "upsertPendingSubscriber") as SubscriberRow };
}

export type ConfirmResult =
  | { kind: "confirmed"; email: string; subscriber: SubscriberRow }
  | { kind: "already_confirmed"; email: string; subscriber: SubscriberRow }
  | { kind: "invalid" };

/** Double opt-in, step 2: consume the token. Expired / unknown / already unsubscribed → invalid. */
export async function confirmSubscriber(tokenHash: string): Promise<ConfirmResult> {
  const { data, error } = await db()
    .from("email_subscribers")
    .select("*")
    .eq("confirm_token_hash", tokenHash)
    .maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  if (!data) return { kind: "invalid" };
  if (data.status === "confirmed") return { kind: "already_confirmed", email: data.email, subscriber: data };
  // An unsubscribed address stays unsubscribed: clicking an old confirm link must never re-opt in
  // somebody who asked us to stop mailing them.
  if (data.status === "unsubscribed") return { kind: "invalid" };
  if (data.confirm_token_expires_at && new Date(data.confirm_token_expires_at).getTime() < Date.now()) {
    return { kind: "invalid" };
  }

  const now = new Date().toISOString();
  const { data: updated, error: updateError } = await db()
    .from("email_subscribers")
    .update({ status: "confirmed", confirmed_at: now, confirm_token_hash: null, confirm_token_expires_at: null, updated_at: now })
    .eq("id", data.id)
    .eq("status", "pending")
    .select("*")
    .maybeSingle();
  if (updateError) throw new DbError(updateError.message, updateError.code, updateError.hint);
  // Lost the race with a simultaneous click: the subscriber is confirmed either way.
  if (!updated) return { kind: "already_confirmed", email: data.email, subscriber: data };
  return { kind: "confirmed", email: updated.email, subscriber: updated };
}

export type UnsubscribeResult =
  | { kind: "unsubscribed" | "already_unsubscribed"; email: string; subscriber: SubscriberRow }
  | { kind: "invalid" };

/**
 * Unsubscribe by the long-lived token. Idempotent: clicking the link twice says "you're already
 * off", and the suppression row is never deleted (so we can prove we honoured the request).
 */
export async function unsubscribeByToken(tokenHash: string, source = "email_link"): Promise<UnsubscribeResult> {
  const { data, error } = await db()
    .from("email_subscribers")
    .select("*")
    .eq("unsubscribe_token_hash", tokenHash)
    .maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  if (!data) return { kind: "invalid" };
  if (data.status === "unsubscribed") return { kind: "already_unsubscribed", email: data.email, subscriber: data };

  const now = new Date().toISOString();
  const { data: updated, error: updateError } = await db()
    .from("email_subscribers")
    .update({
      status: "unsubscribed",
      unsubscribed_at: now,
      unsubscribe_source: source,
      confirm_token_hash: null,
      confirm_token_expires_at: null,
      updated_at: now,
    })
    .eq("id", data.id)
    .select("*")
    .maybeSingle();
  if (updateError) throw new DbError(updateError.message, updateError.code, updateError.hint);
  return { kind: "unsubscribed", email: (updated ?? data).email, subscriber: (updated ?? data) as SubscriberRow };
}

/** Unsubscribe by email address — used by the admin "suppress this address" action. */
export async function unsubscribeByEmail(email: string, source = "admin"): Promise<UnsubscribeResult> {
  const { data, error } = await db()
    .from("email_subscribers")
    .select("*")
    .eq("email", email.trim().toLowerCase())
    .maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  if (!data) return { kind: "invalid" };
  if (data.status === "unsubscribed") return { kind: "already_unsubscribed", email: data.email, subscriber: data };
  return unsubscribeByToken(data.unsubscribe_token_hash ?? "", source);
}

export async function markSubscriberSynced(id: string, provider: string): Promise<void> {
  const { error } = await db()
    .from("email_subscribers")
    .update({ provider, provider_synced_at: new Date().toISOString(), provider_sync_error: null })
    .eq("id", id);
  if (error) throw new DbError(error.message, error.code, error.hint);
}

export async function markSubscriberUnsynced(id: string, reason: string): Promise<void> {
  const { error } = await db()
    .from("email_subscribers")
    .update({ provider_sync_error: reason.slice(0, 500) })
    .eq("id", id);
  if (error) throw new DbError(error.message, error.code, error.hint);
}

export interface SubscriberListOptions {
  status?: SubscriberRow["status"] | "all";
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface SubscriberPage {
  rows: SubscriberRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: { pending: number; confirmed: number; unsubscribed: number; total: number };
}

/** Paginated read for /admin/subscribers with per-status totals for the filter chips. */
export async function listSubscribersPage(options: SubscriberListOptions = {}): Promise<SubscriberPage> {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 25));
  const from = (page - 1) * pageSize;

  let query = db().from("email_subscribers").select("*", { count: "exact" });
  if (options.status && options.status !== "all") query = query.eq("status", options.status);
  const q = options.q?.trim();
  if (q) {
    const safe = q.replace(/[*%]/g, "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    if (safe) query = query.ilike("email", `%${safe}%`);
  }
  const { data, error, count } = await query.order("created_at", { ascending: false }).range(from, from + pageSize - 1);
  if (error) throw new DbError(error.message, error.code, error.hint);

  const [pending, confirmed, unsubscribed, total] = await Promise.all([
    countByStatus("pending"),
    countByStatus("confirmed"),
    countByStatus("unsubscribed"),
    countByStatus(null),
  ]);

  const rows = data ?? [];
  return {
    rows,
    total: count ?? rows.length,
    page,
    pageSize,
    counts: { pending, confirmed, unsubscribed, total },
  };
}

async function countByStatus(status: SubscriberRow["status"] | null): Promise<number> {
  let query = db().from("email_subscribers").select("id", { count: "exact", head: true });
  if (status) query = query.eq("status", status);
  const { count, error } = await query;
  if (error) throw new DbError(error.message, error.code, error.hint);
  return count ?? 0;
}

/**
 * Subscribers whose provider push failed — the retry job's work list.
 *
 * BOTH directions: a confirmed subscriber who never reached the list, and an unsubscribed one whose
 * suppression never reached it. The query used to ask for `confirmed` only, so a failed unsubscribe
 * was never retried and the person kept receiving campaigns after asking us to stop — the one
 * failure in this table that is a legal problem rather than a missed newsletter.
 */
export async function listUnsyncedSubscribers(): Promise<SubscriberRow[]> {
  return fetchAllRows("listUnsyncedSubscribers", 500, (from, to) =>
    db()
      .from("email_subscribers")
      .select("*")
      .in("status", ["confirmed", "unsubscribed"])
      .not("provider_sync_error", "is", null)
      .order("created_at", { ascending: true })
      .range(from, to)
  );
}
