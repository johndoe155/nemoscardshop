import "server-only";
import { db, DbError, fetchAllRows, unwrap } from "./client";
import type { ArtworkAssetRow, OrderRow } from "./database.types";
import { deleteCartsForEmail, listCartsForEmail } from "./checkoutCarts";
import { secretKey } from "@/lib/env";
import { hmacHex } from "@/lib/tokens";

/**
 * Data-lifecycle primitives (P1-15).
 *
 * The shop stores (a) original artwork uploads in a PRIVATE bucket and (b) customer PII in
 * `orders`. Both had no lifecycle at all: nothing ever deleted an original, nothing cleaned up
 * uploads that were never paid for, and there was no way to answer a subject access / erasure
 * request. These are the queries the cron jobs and the admin data tooling are built on. They are
 * deliberately narrow and paginated so a large table can't OOM a lambda.
 *
 * All deletions go through `storage_deletions`, which is retried until the object is really gone —
 * deleting the row first and hoping the object delete worked is how orphaned customer artwork
 * survives in a bucket forever.
 */

export interface PurgeCandidate {
  assetId: string;
  orderId: string | null;
  bucket: string;
  path: string;
}

/** Artwork attached to an order whose retention window has elapsed. */
export async function findArtworkDueForPurge(limit = 200): Promise<PurgeCandidate[]> {
  // The deadline lives on the ORDER (`orders.artwork_purge_after`, stamped by trigger when the order
  // becomes terminal) — the asset row only records that the purge happened. Driving the query from
  // orders is also what makes the retention promise auditable: the clock starts at delivery.
  const { data, error } = await db()
    .from("artwork_assets")
    .select("id, order_id, storage_bucket, storage_path, orders!inner(artwork_purge_after, artwork_purged_at)")
    .not("order_id", "is", null)
    .is("artwork_purged_at", null)
    .lte("orders.artwork_purge_after", new Date().toISOString())
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) throw new DbError(error.message, error.code, error.hint);
  return (data ?? []).map((row) => ({
    assetId: row.id as string,
    orderId: (row.order_id as string | null) ?? null,
    bucket: row.storage_bucket as string,
    path: row.storage_path as string,
  }));
}

/**
 * Uploads that were registered but never reached a paid order.
 *
 * An `artwork_assets` row is created the moment someone uploads, before they pay — so anyone can
 * create storage objects for free. Anything still unreferenced after `olderThanHours` is garbage:
 * abandon it, queue the object for deletion, and drop the row.
 */
export async function findOrphanedArtwork(olderThanHours: number, limit = 200): Promise<PurgeCandidate[]> {
  const cutoff = new Date(Date.now() - olderThanHours * 3_600_000).toISOString();
  const { data, error } = await db()
    .from("artwork_assets")
    .select("id, order_id, storage_bucket, storage_path, created_at")
    .is("order_id", null)
    .lt("created_at", cutoff)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) throw new DbError(error.message, error.code, error.hint);
  return (data ?? []).map((row) => ({
    assetId: row.id as string,
    orderId: null,
    bucket: row.storage_bucket as string,
    path: row.storage_path as string,
  }));
}

/**
 * Queues an object for deletion (one row per bucket+path).
 *
 * A conflict RE-QUEUES rather than being ignored. `ignoreDuplicates` meant a row that had already
 * been processed could never be queued again: once an object had been deleted (or its deletion had
 * been wrongly marked done by the old non-throwing `removeObject`), a later retention pass, orphan
 * sweep or erasure silently did nothing for that path.
 */
export async function queueStorageDeletion(input: { bucket: string; path: string; reason: string; orderId?: string | null }): Promise<void> {
  const { error } = await db()
    .from("storage_deletions")
    .upsert(
      {
        bucket: input.bucket,
        path: input.path,
        reason: input.reason,
        order_id: input.orderId ?? null,
        attempts: 0,
        last_error: null,
        deleted_at: null,
        next_attempt_at: new Date().toISOString(),
      },
      { onConflict: "bucket,path" }
    );
  if (error) throw new DbError(error.message, error.code, error.hint);
}

export interface PendingDeletion {
  id: string;
  bucket: string;
  path: string;
  attempts: number;
}

export async function claimPendingDeletions(limit = 100): Promise<PendingDeletion[]> {
  const { data, error } = await db()
    .from("storage_deletions")
    .select("id, bucket, path, attempts")
    .is("deleted_at", null)
    .lte("next_attempt_at", new Date().toISOString())
    .order("next_attempt_at", { ascending: true })
    .limit(limit);
  if (error) throw new DbError(error.message, error.code, error.hint);
  return (data ?? []).map((row) => ({ id: row.id as string, bucket: row.bucket as string, path: row.path as string, attempts: row.attempts as number }));
}

export async function markDeletionDone(id: string): Promise<void> {
  const { error } = await db().from("storage_deletions").update({ deleted_at: new Date().toISOString(), last_error: null }).eq("id", id);
  if (error) throw new DbError(error.message, error.code, error.hint);
}

export async function markDeletionFailed(id: string, attempts: number, message: string): Promise<void> {
  // Exponential backoff capped at 6 h — a transient Storage outage must not turn into a hot loop.
  const delayMs = Math.min(6 * 3_600_000, 60_000 * 2 ** Math.min(attempts, 8));
  const { error } = await db()
    .from("storage_deletions")
    .update({ attempts: attempts + 1, last_error: message.slice(0, 500), next_attempt_at: new Date(Date.now() + delayMs).toISOString() })
    .eq("id", id);
  if (error) throw new DbError(error.message, error.code, error.hint);
}

/** Marks an asset purged. The row is KEPT (and flagged) so the order's provenance stays auditable. */
export async function markArtworkPurged(assetId: string): Promise<void> {
  const { error } = await db().from("artwork_assets").update({ artwork_purged_at: new Date().toISOString(), storage_path: "" }).eq("id", assetId);
  if (error) throw new DbError(error.message, error.code, error.hint);
}

export async function deleteArtworkAssetRow(assetId: string): Promise<void> {
  const { error } = await db().from("artwork_assets").delete().eq("id", assetId);
  if (error) throw new DbError(error.message, error.code, error.hint);
}

/** Stamps the retention deadline on orders that just became terminal without one. */
export async function stampMissingPurgeDeadlines(retentionDays: number): Promise<number> {
  const due = new Date(Date.now() + retentionDays * 86_400_000).toISOString();
  const { data, error } = await db()
    .from("orders")
    .update({ artwork_purge_after: due })
    .in("status", ["delivered", "cancelled"])
    .is("artwork_purge_after", null)
    .select("id");
  if (error) throw new DbError(error.message, error.code, error.hint);
  return (data ?? []).length;
}

/* ── The rest of the retention table on /privacy ───────────────────────────── */

const DAY_MS = 86_400_000;

/**
 * Deletes contact messages and partnership inquiries older than `months`.
 *
 * /privacy states "Partnership inquiries and contact messages: 24 months". Nothing enforced it: both
 * tables only ever grew, so every support email and every partnership pitch — name, address, the
 * message text, the IP hash and the user agent — was kept for ever.
 */
export async function purgeOldMessages(months: number): Promise<{ contactMessages: number; inquiries: number }> {
  const cutoff = new Date(Date.now() - months * 30.4375 * DAY_MS).toISOString();
  const [messages, inquiries] = await Promise.all([
    db().from("contact_messages").delete().lt("created_at", cutoff).select("id"),
    db().from("partnership_inquiries").delete().lt("created_at", cutoff).select("id"),
  ]);
  if (messages.error) throw new DbError(`purgeOldMessages.contact: ${messages.error.message}`, messages.error.code, messages.error.hint);
  if (inquiries.error) throw new DbError(`purgeOldMessages.inquiries: ${inquiries.error.message}`, inquiries.error.code, inquiries.error.hint);
  return { contactMessages: (messages.data ?? []).length, inquiries: (inquiries.data ?? []).length };
}

/**
 * Deletes delivered/cancelled orders older than `years` — the shop's copy of the invoice and the
 * customer's name, address, phone and email with it. /privacy states 7 years (tax and accounting);
 * Stripe keeps the authoritative payment record.
 *
 * Only terminal orders qualify, so an order that is somehow still open is never swept. Artwork rows
 * outlive their order (the foreign key is `on delete set null`), so they are removed first — any
 * object that is somehow still in storage goes through the deletion queue rather than being
 * orphaned.
 */
export async function purgeOldOrders(years: number): Promise<number> {
  const cutoff = new Date(Date.now() - years * 365.25 * DAY_MS).toISOString();
  const { data, error } = await db()
    .from("orders")
    .select("id")
    .in("status", ["delivered", "cancelled"])
    .lt("created_at", cutoff)
    .order("created_at", { ascending: true })
    .limit(500);
  if (error) throw new DbError(`purgeOldOrders.find: ${error.message}`, error.code, error.hint);
  const ids = (data ?? []).map((row) => row.id as string);
  if (ids.length === 0) return 0;

  const assets = await db().from("artwork_assets").select("id, storage_bucket, storage_path").in("order_id", ids);
  if (assets.error) throw new DbError(`purgeOldOrders.artwork: ${assets.error.message}`, assets.error.code, assets.error.hint);
  for (const asset of (assets.data ?? []) as Pick<ArtworkAssetRow, "id" | "storage_bucket" | "storage_path">[]) {
    if (asset.storage_path) {
      await queueStorageDeletion({ bucket: asset.storage_bucket, path: asset.storage_path, reason: "order_retention" });
    }
  }
  if ((assets.data ?? []).length > 0) {
    const removed = await db().from("artwork_assets").delete().in("order_id", ids).select("id");
    if (removed.error) throw new DbError(`purgeOldOrders.artworkDelete: ${removed.error.message}`, removed.error.code, removed.error.hint);
  }

  const deleted = await db().from("orders").delete().in("id", ids).select("id");
  if (deleted.error) throw new DbError(`purgeOldOrders.delete: ${deleted.error.message}`, deleted.error.code, deleted.error.hint);
  return (deleted.data ?? []).length;
}

/**
 * Deletes newsletter signups that were never confirmed. A `pending` row is someone who typed an
 * address into the footer and never clicked the link — not a subscriber, and the confirmation token
 * expired days ago. The suppression entry for an unsubscribed address is a different status and is
 * never touched.
 */
export async function purgeStalePendingSubscribers(days: number): Promise<number> {
  const cutoff = new Date(Date.now() - days * DAY_MS).toISOString();
  const { data, error } = await db().from("email_subscribers").delete().eq("status", "pending").lt("created_at", cutoff).select("id");
  if (error) throw new DbError(`purgeStalePendingSubscribers: ${error.message}`, error.code, error.hint);
  return (data ?? []).length;
}

/* ── Data-subject requests ──────────────────────────────────────────────────── */

export interface DataSubjectExport {
  generatedAt: string;
  email: string;
  orders: OrderRow[];
  subscriber: Record<string, unknown> | null;
  messages: Record<string, unknown>[];
  inquiries: Record<string, unknown>[];
  /** Waitlist signups for ready-made pieces. */
  waitlist: Record<string, unknown>[];
  /** Checkouts this address started (the cart itself is included; the return token never is). */
  checkoutCarts: Record<string, unknown>[];
  /** What we have sent them: kind, subject and when — not the bodies. */
  emails: Record<string, unknown>[];
}

/**
 * Everything we hold about one email address.
 *
 * Deliberately excludes internal security material: `lookup_token` (a bearer credential for the
 * order page), `stripe_session_id`, audit rows and IP hashes. A DSAR must return the subject's
 * data, not a set of keys to other systems.
 *
 * It used to select `source` from `email_subscribers` — a column that does not exist (it is
 * `consent_source`) — which made the whole export fail with a database error for every request, and
 * it returned no waitlist signups, no carts and no record of what had been emailed. A subject access
 * request that quietly omits three categories of data is not an answer.
 */
export async function exportDataSubject(email: string): Promise<DataSubjectExport> {
  const normalised = email.trim().toLowerCase();

  const orders = await fetchAllRows<OrderRow>(
    "exportDataSubject.orders",
    500,
    (from, to) => db().from("orders").select("*").eq("email", normalised).order("created_at", { ascending: false }).range(from, to)
  );

  const [subscriber, messages, inquiries, waitlist, emails] = await Promise.all([
    db().from("email_subscribers").select("email, status, consent_source, confirmed_at, unsubscribed_at, created_at").eq("email", normalised).maybeSingle(),
    db().from("contact_messages").select("name, email, order_number, subject, message, status, created_at").eq("email", normalised).order("created_at", { ascending: false }),
    db().from("partnership_inquiries").select("project_name, collection_size, intended_use, budget_range, timeline, email, created_at").eq("email", normalised).order("created_at", { ascending: false }),
    db().from("inventory_waitlist").select("item_id, email, notified_at, created_at").eq("email", normalised).order("created_at", { ascending: false }),
    db().from("email_outbox").select("kind, subject, status, sent_at, created_at").eq("to_email", normalised).order("created_at", { ascending: false }).limit(1000),
  ]);
  const checkoutCarts = await listCartsForEmail(normalised);

  for (const [label, result] of [["subscriber", subscriber], ["messages", messages], ["inquiries", inquiries], ["waitlist", waitlist], ["emails", emails]] as const) {
    if (result.error) throw new DbError(`${label}: ${result.error.message}`, result.error.code, result.error.hint);
  }

  return {
    generatedAt: new Date().toISOString(),
    email: normalised,
    orders: orders.map((order) => ({ ...order, lookup_token: "", stripe_session_id: null, stripe_payment_intent_id: null, stripe_charge_id: null })),
    subscriber: (subscriber.data as Record<string, unknown> | null) ?? null,
    messages: (messages.data ?? []) as Record<string, unknown>[],
    inquiries: (inquiries.data ?? []) as Record<string, unknown>[],
    waitlist: (waitlist.data ?? []) as Record<string, unknown>[],
    checkoutCarts,
    emails: (emails.data ?? []) as Record<string, unknown>[],
  };
}

/**
 * Stable pseudonym for an erased address, for the audit trail.
 *
 * The erasure audit row has to say "an erasure happened" without saying WHO: storing the address in
 * `entity_id`/`entity_label` (as the route used to) meant the erasure itself left the identifier
 * behind. A keyed hash still lets the shop recognise a repeat request.
 */
export async function pseudonymForEmail(email: string): Promise<string> {
  const digest = await hmacHex(secretKey("Erasure pseudonyms", "nemoscardshop-dev-erasure-key"), email.trim().toLowerCase());
  return `erased:${digest.slice(0, 16)}`;
}

/**
 * Erasure.
 *
 * Financial records are NOT deleted: an invoice with a name and address is a legal/tax record
 * (and Stripe holds the authoritative copy anyway). What we do is remove the direct identifiers we
 * are not required to keep, drop the marketing/subscriber rows outright, delete the private artwork
 * (it exists only to print the order, and the order has shipped), and stop sending anything.
 */
export interface ErasureResult {
  ordersAnonymised: number;
  subscriberDeleted: boolean;
  messagesAnonymised: number;
  inquiriesAnonymised: number;
  artworkQueued: number;
  waitlistDeleted: number;
  checkoutCartsDeleted: number;
  emailsDeleted: number;
  auditRowsRedacted: number;
}

export async function eraseDataSubject(email: string): Promise<ErasureResult> {
  const normalised = email.trim().toLowerCase();
  const placeholder = `redacted+${crypto.randomUUID().slice(0, 8)}@deleted.invalid`;

  const orders = await fetchAllRows<Pick<OrderRow, "id" | "email">>(
    "eraseDataSubject.orders",
    500,
    (from, to) => db().from("orders").select("id, email").eq("email", normalised).range(from, to)
  );

  for (const order of orders) {
    await unwrap(
      await db()
        .from("orders")
        .update({
          email: placeholder,
          customer_name: "Redacted",
          phone: null,
          ship_to: { redacted: true },
          notes: null,
          consent: { erasedAt: new Date().toISOString() },
          lookup_token: crypto.randomUUID(),
        })
        .eq("id", order.id)
        .select("id"),
      "eraseDataSubject.order"
    );
  }

  const assets = await db().from("artwork_assets").select("id, storage_bucket, storage_path").in("order_id", orders.map((o) => o.id));
  if (assets.error) throw new DbError(assets.error.message, assets.error.code, assets.error.hint);
  for (const asset of (assets.data ?? []) as Pick<ArtworkAssetRow, "id" | "storage_bucket" | "storage_path">[]) {
    if (!asset.storage_path) continue;
    await queueStorageDeletion({ bucket: asset.storage_bucket, path: asset.storage_path, reason: "dsar_erasure" });
    await markArtworkPurged(asset.id);
  }

  const subscriber = await db().from("email_subscribers").delete().eq("email", normalised).select("email");
  if (subscriber.error) throw new DbError(subscriber.error.message, subscriber.error.code, subscriber.error.hint);

  const messages = await unwrap(
    await db()
      .from("contact_messages")
      .update({ email: placeholder, name: "Redacted", message: "[erased at the customer's request]", notes: null })
      .eq("email", normalised)
      .select("id"),
    "eraseDataSubject.messages"
  );

  const inquiries = await unwrap(
    await db()
      .from("partnership_inquiries")
      .update({ email: placeholder, collection_link: "", project_name: "Redacted" })
      .eq("email", normalised)
      .select("id"),
    "eraseDataSubject.inquiries"
  );

  // Everything else that still carries the address.
  const waitlist = await db().from("inventory_waitlist").delete().eq("email", normalised).select("id");
  if (waitlist.error) throw new DbError(waitlist.error.message, waitlist.error.code, waitlist.error.hint);

  // The outbox holds the fullest copy of what we know about someone (full message bodies, order
  // summaries, sign-in links). Nothing may be sent to an erased address, so it goes too.
  const outbox = await db().from("email_outbox").delete().eq("to_email", normalised).select("id");
  if (outbox.error) throw new DbError(outbox.error.message, outbox.error.code, outbox.error.hint);

  const checkoutCartsDeleted = await deleteCartsForEmail(normalised);

  // The audit trail keeps WHO acted and WHAT they did, but not the address itself.
  const pseudonym = await pseudonymForEmail(normalised);
  const safe = normalised.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const audit = await db()
    .from("audit_logs")
    .update({ entity_id: pseudonym, entity_label: pseudonym, before: null, after: null })
    .or(`entity_id.eq."${safe}",entity_label.eq."${safe}"`)
    .select("id");
  if (audit.error) throw new DbError(`eraseDataSubject.audit: ${audit.error.message}`, audit.error.code, audit.error.hint);

  // Best effort: addresses embedded in the before/after JSON of some other action.
  const embedded = await db()
    .from("audit_logs")
    .update({ before: null, after: null })
    .or(`before->>email.eq."${safe}",after->>email.eq."${safe}"`)
    .select("id");
  if (embedded.error) console.warn("[erasure] could not scan audit JSON for the address", embedded.error.message);

  return {
    ordersAnonymised: orders.length,
    subscriberDeleted: (subscriber.data ?? []).length > 0,
    messagesAnonymised: (messages ?? []).length,
    inquiriesAnonymised: (inquiries ?? []).length,
    artworkQueued: (assets.data ?? []).length,
    waitlistDeleted: (waitlist.data ?? []).length,
    checkoutCartsDeleted,
    emailsDeleted: (outbox.data ?? []).length,
    auditRowsRedacted: (audit.data ?? []).length,
  };
}
