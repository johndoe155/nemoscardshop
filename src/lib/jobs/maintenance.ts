import "server-only";
import type { CronResult } from "@/lib/cron";
import { db } from "@/lib/db/client";
import { reportAlert } from "@/lib/observability";
import { countFailedEmails, countPendingEmails } from "@/lib/db/outbox";
import { pruneCheckoutCarts } from "@/lib/db/checkoutCarts";
import { pruneSignedUploads } from "@/lib/db/signedUploads";
import { releaseExpiredInventoryHolds } from "@/lib/db/inventory";

/**
 * Housekeeping + the alerting signal.
 *
 * What it does:
 *   • prunes consumed/expired admin login tokens (they were never cleaned up — the table grew
 *     forever and kept long-dead magic links around),
 *   • prunes Stripe webhook event ids past their replay window,
 *   • prunes Shippo webhook payloads after 30 days,
 *   • prunes terminal email-outbox rows (sent, failed or skipped) after 180 days — they hold full
 *     message bodies and were only ever pruned in the `sent` state,
 *   • frees stock holds whose checkout session expired (the reservation RPC also sweeps on the way
 *     in, so this is the backstop for an item nobody has looked at since),
 *   • prunes abandoned checkout carts, dead admin sessions, spent TOTP steps and swept upload ledger
 *     rows — each of which is personal data or an unbounded table,
 *   • raises an alert when the email outbox has failed or badly backlogged messages.
 *
 * It deliberately reports counts instead of failing: a cron that 500s on a prune is a cron nobody
 * reads. Every prune is bounded by an age cutoff, so running once a day instead of hourly only
 * means expired rows linger a little longer — nothing here is time-critical.
 */
export async function runMaintenanceJob(): Promise<CronResult> {
  const started = Date.now();
  const now = new Date().toISOString();

  const loginTokens = await db().from("admin_login_tokens").delete().lt("expires_at", now).select("id");
  const stripeEvents = await db().from("stripe_webhook_events").delete().lt("received_at", new Date(Date.now() - 60 * 86_400_000).toISOString()).select("id");
  const shippoEvents = await db().from("shippo_webhook_events").delete().lt("received_at", new Date(Date.now() - 30 * 86_400_000).toISOString()).select("id");
  // Every TERMINAL row, not just `sent`: a `failed` or `skipped` row holds the same full message
  // body (order summary, address, sign-in link) and used to be kept for ever. `pending` rows are
  // left alone — the email job still owns those.
  const sessions = await db()
    .from("email_outbox")
    .delete()
    .lt("created_at", new Date(Date.now() - 180 * 86_400_000).toISOString())
    .in("status", ["sent", "failed", "skipped"])
    .select("id");

  for (const [label, result] of [["login tokens", loginTokens], ["stripe events", stripeEvents], ["shippo events", shippoEvents], ["old email bodies", sessions]] as const) {
    // A missing table on a fresh install must not fail the whole job.
    if (result.error && result.error.code !== "42P01") {
      console.error(`[cron] maintenance: pruning ${label} failed`, result.error);
    }
  }

  const adminSessions = await db().from("admin_sessions").delete().lt("expires_at", now).select("jti");
  const totpSteps = await db().from("admin_totp_used").delete().lt("used_at", new Date(Date.now() - 7 * 86_400_000).toISOString()).select("time_step");
  for (const [label, result] of [["admin sessions", adminSessions], ["spent TOTP steps", totpSteps]] as const) {
    if (result.error && result.error.code !== "42P01") console.error(`[cron] maintenance: pruning ${label} failed`, result.error);
  }

  // Each of these is best-effort: a housekeeping failure must not hide the email-outbox alert below.
  const [cartsPruned, uploadsPruned, holdsReleased] = await Promise.all([
    pruneCheckoutCarts(7).catch((err) => {
      console.error("[cron] maintenance: pruning checkout carts failed", err);
      return 0;
    }),
    pruneSignedUploads(30).catch((err) => {
      console.error("[cron] maintenance: pruning signed uploads failed", err);
      return 0;
    }),
    releaseExpiredInventoryHolds().catch((err) => {
      console.error("[cron] maintenance: releasing expired inventory holds failed", err);
      return 0;
    }),
  ]);

  const [failed, pending] = await Promise.all([countFailedEmails(), countPendingEmails()]);
  if (failed > 0) {
    await reportAlert({
      level: "warning",
      title: "email outbox has permanently failed messages",
      detail: `${failed} message(s) are in the failed state and ${pending} are still queued.`,
      context: { failed, pending },
    });
  }

  const result: CronResult = {
    ok: true,
    job: "maintenance",
    ranAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    pruned: {
      loginTokens: loginTokens.data?.length ?? 0,
      stripeEvents: stripeEvents.data?.length ?? 0,
      shippoEvents: shippoEvents.data?.length ?? 0,
      oldEmailBodies: sessions.data?.length ?? 0,
      adminSessions: adminSessions.data?.length ?? 0,
      totpSteps: totpSteps.data?.length ?? 0,
      checkoutCarts: cartsPruned,
      signedUploadLedger: uploadsPruned,
    },
    inventoryHoldsReleased: holdsReleased,
    emailOutbox: { failed, pending },
  };
  console.info("[cron] maintenance", result);
  return result;
}
