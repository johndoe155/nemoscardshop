import "server-only";
import type { CronResult } from "@/lib/cron";
import { env } from "@/lib/env";
import { removeObject, ARTWORK_BUCKET } from "@/lib/storage";
import {
  claimPendingDeletions,
  deleteArtworkAssetRow,
  findArtworkDueForPurge,
  findOrphanedArtwork,
  markArtworkPurged,
  markDeletionDone,
  markDeletionFailed,
  purgeOldMessages,
  purgeOldOrders,
  purgeStalePendingSubscribers,
  queueStorageDeletion,
  stampMissingPurgeDeadlines,
} from "@/lib/db/maintenance";
import { findStaleSignedUploads, isSignedUploadReferenced, markSignedUploadSwept } from "@/lib/db/signedUploads";
import { reportAlert } from "@/lib/observability";

/**
 * Data-lifecycle job.
 *
 * Runs four passes, in this order:
 *
 *  1. **Retention purge.** Original artwork for orders that became terminal more than
 *     ARTWORK_RETENTION_DAYS (90) ago is deleted from the private bucket. The privacy policy
 *     promises this; before this job nothing ever deleted an upload, so every print file anyone
 *     ever submitted was still sitting in storage indefinitely. The `artwork_assets` row is kept and
 *     flagged (`artwork_purged_at`, `storage_path = ''`) so the order's provenance stays auditable
 *     while the customer's file is gone.
 *  2. **Orphan sweep.** An asset row is created the moment an upload lands, before payment. Rows
 *     that never reached an order after ORPHAN_UPLOAD_TTL_HOURS are abandoned (object queued, row
 *     deleted) — otherwise anyone can fill the bucket for free by starting checkouts they never
 *     finish.
 *  3. **Unregistered signed uploads.** The signed-URL flow can put an object in a bucket without any
 *     row ever existing for it. Those were invisible to passes 1 and 2 and stayed for ever; the
 *     ledger in `signed_uploads` makes them visible.
 *  4. **Deletion queue flush.** Storage deletions are retried with exponential backoff until the
 *     object is really gone, so a transient Storage 5xx cannot leave customer files behind.
 *  5. **The rest of the retention table on /privacy.** Contact messages and partnership inquiries
 *     are deleted at 24 months and delivered/cancelled orders at ORDER_RETENTION_YEARS (7), and
 *     newsletter signups that were never confirmed are dropped after 30 days. Only artwork was ever
 *     purged before; the other promises on the policy page were just words.
 *
 * Passes 1–4 are storage work and are allowed to fail independently. Pass 5 is wrapped as a whole so
 * one bad table cannot stop the others, and every count is reported.
 */

/** /privacy: "Partnership inquiries and contact messages: 24 months". */
const MESSAGE_RETENTION_MONTHS = 24;
/** A never-confirmed signup is not a subscriber; its confirmation token is long dead. */
const PENDING_SUBSCRIBER_DAYS = 30;
export async function runRetentionJob(): Promise<CronResult> {
  const started = Date.now();
  const retentionDays = env().ARTWORK_RETENTION_DAYS;

  const stamped = await stampMissingPurgeDeadlines(retentionDays);

  // 1. Purge expired artwork.
  const due = await findArtworkDueForPurge(200);
  let purged = 0;
  for (const asset of due) {
    if (asset.path) await queueStorageDeletion({ bucket: asset.bucket, path: asset.path, reason: "retention", orderId: asset.orderId });
    await markArtworkPurged(asset.assetId);
    purged += 1;
  }

  // 2. Orphan sweep.
  const orphanHours = env().ORPHAN_UPLOAD_TTL_HOURS;
  const orphans = await findOrphanedArtwork(orphanHours, 200);
  let orphaned = 0;
  for (const asset of orphans) {
    if (asset.path) await queueStorageDeletion({ bucket: asset.bucket, path: asset.path, reason: "orphaned_upload" });
    await deleteArtworkAssetRow(asset.assetId);
    orphaned += 1;
  }

  // 3. Signed uploads that were never registered. The ledger says "this URL was minted"; the
  // reference check says "nothing uses the object" — both are required before anything is deleted.
  const stale = await findStaleSignedUploads(orphanHours, 200);
  let unregistered = 0;
  for (const upload of stale) {
    // If the reference check cannot answer, keep the object: deleting a live image because a query
    // failed would be far worse than leaving one stray file for another day.
    const referenced = await isSignedUploadReferenced(upload.bucket, upload.path).catch((err: unknown) => {
      console.error("[cron] retention: signed upload reference check failed", err);
      return true;
    });
    if (referenced) {
      await markSignedUploadSwept(upload.bucket, upload.path, true).catch(() => undefined);
      continue;
    }
    await queueStorageDeletion({ bucket: upload.bucket, path: upload.path, reason: "unregistered_upload" });
    await markSignedUploadSwept(upload.bucket, upload.path).catch(() => undefined);
    unregistered += 1;
  }

  // 4. Flush the deletion queue.
  const pending = await claimPendingDeletions(200);
  let deleted = 0;
  let failed = 0;
  for (const item of pending) {
    try {
      await removeObject(item.bucket, item.path);
      await markDeletionDone(item.id);
      deleted += 1;
    } catch (err) {
      failed += 1;
      await markDeletionFailed(item.id, item.attempts, (err as Error).message);
    }
  }

  if (failed > 0 && failed === pending.length) {
    await reportAlert({
      level: "error",
      title: "retention job: every storage deletion failed",
      detail: "Storage may be down or the service-role key may be missing/rotated.",
      context: { bucket: ARTWORK_BUCKET(), attempted: pending.length },
    });
  }

  // 5. Database retention promised on /privacy.
  const orderRetentionYears = env().ORDER_RETENTION_YEARS;
  const [messages, orders, pendingSubscribers] = await Promise.all([
    purgeOldMessages(MESSAGE_RETENTION_MONTHS).catch((err: unknown) => {
      console.error("[cron] retention: purging old messages failed", err);
      return null;
    }),
    purgeOldOrders(orderRetentionYears).catch((err: unknown) => {
      console.error("[cron] retention: purging old orders failed", err);
      return null;
    }),
    purgeStalePendingSubscribers(PENDING_SUBSCRIBER_DAYS).catch((err: unknown) => {
      console.error("[cron] retention: purging stale pending subscribers failed", err);
      return null;
    }),
  ]);
  if (!messages || orders === null || pendingSubscribers === null) {
    // A silent failure here means a published retention promise is not being kept, so it is an
    // alert, not a log line.
    await reportAlert({
      level: "warning",
      title: "retention job: a database purge did not run",
      detail: "Check the cron logs: /privacy promises that messages and orders are deleted on a schedule.",
      context: { messages: Boolean(messages), orders: orders !== null, pendingSubscribers: pendingSubscribers !== null },
    });
  }

  const result: CronResult = {
    ok: true,
    job: "retention",
    ranAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    retentionDays,
    deadlinesStamped: stamped,
    artworkQueuedForPurge: purged,
    orphanedUploadsRemoved: orphaned,
    unregisteredUploadsRemoved: unregistered,
    objectsDeleted: deleted,
    objectsPendingRetry: failed,
    contactMessagesDeleted: messages?.contactMessages ?? null,
    inquiriesDeleted: messages?.inquiries ?? null,
    ordersDeleted: orders,
    orderRetentionYears,
    pendingSubscribersDeleted: pendingSubscribers,
  };
  console.info("[cron] retention", result);
  return result;
}
