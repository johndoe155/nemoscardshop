import "server-only";
import type Stripe from "stripe";
import type { CronResult } from "@/lib/cron";
import type { WebhookOutcome } from "@/lib/payments/webhook";
import { listCartsAwaitingReconciliation, markCartReconciled, type UnreconciledCart } from "@/lib/db/checkoutCarts";
import { findOrderBySessionId } from "@/lib/db/orders";
import { getStripe, isStripeConfigured } from "@/lib/payments/stripe";
import { processPaidSession } from "@/lib/payments/webhook";
import { enqueueOrderNotifications } from "@/lib/orders/notifications";
import { flushEmailOutbox } from "@/lib/email/deliver";
import { reportAlert } from "@/lib/observability";

/**
 * Payment reconciliation sweep — the job the code used to promise without having.
 *
 * `POST /api/webhooks/stripe` is the normal path that turns a paid Checkout Session into an order,
 * and `/api/checkout/status` recovers the same session from Stripe's API if the buyer's browser is
 * still on the return page. Neither covers the case both paths share a blind spot for: Stripe says
 * the session is PAID, the webhook was never delivered (or answered 500 and gave up after its
 * retries), and the buyer closed the tab before the return page polled. The money exists, the order
 * does not, and nobody is told — the customer waits for a slab that will never be produced.
 *
 * This job closes that hole:
 *
 *   1. read the carts that have a Stripe session but were never closed by a completed order
 *      (`stripe_session_id IS NOT NULL AND completed_at IS NULL`, last two weeks, bounded page);
 *   2. ask STRIPE — never the browser — what each session's state is;
 *   3. for a paid session, run the same idempotent `processPaidSession` the webhook and the status
 *      poll use — every insert it makes is keyed on the session / order, so a session that was
 *      already turned into an order is a no-op;
 *   4. enqueue the order's receipt/notifications, so a recovered order reaches the customer the
 *      same way a webhook-created one does (every send is deduped on the order, so a session that
 *      already got its receipt cannot get a second);
 *   5. page the owner when a paid session still has no order after that retry. That is the one
 *      state a machine cannot fix and a human has to reconcile by hand in the Stripe dashboard.
 *
 * Open, unpaid and expired sessions are counted and left alone: an open session is a shopper
 * mid-checkout (so it stays on the work list — its payment could still land), and an expired one is
 * no longer payable, so it is marked resolved and leaves the list. `checkout.session.expired` (plus
 * the maintenance sweep) already releases the holds of an abandoned one.
 */

/** How far back a session can be paid and still be reconcilable. Stripe keeps sessions for ever. */
const LOOKBACK_DAYS = 14;
/** Bounded so a backlog cannot blow the cron's time budget; the next daily run continues. */
const BATCH = 25;

export interface ReconcileSummary {
  /** Sessions whose money was found but whose order did not exist: recovered by this run. */
  recovered: string[];
  /** Paid sessions that an earlier run (or the webhook) had already turned into an order. */
  alreadyOrdered: number;
  /** Sessions Stripe reports as still open / unpaid — a shopper mid-checkout, nothing to do. */
  stillOpen: number;
  /** Sessions that expired without payment; their holds are released by the expiry path. */
  expired: number;
  /** Stripe could not be asked, or the order write failed. Retried on the next run. */
  deferred: number;
  /** Paid, retried, and STILL without an order — a human must reconcile these. */
  unresolved: string[];
}

export async function runReconcileJob(options: { limit?: number; lookbackDays?: number } = {}): Promise<CronResult> {
  const started = Date.now();

  if (!isStripeConfigured()) {
    return {
      ok: true,
      job: "reconcile",
      ranAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      skipped: "Stripe is not configured on this deployment",
    };
  }

  const carts = await listCartsAwaitingReconciliation({
    withinDays: options.lookbackDays ?? LOOKBACK_DAYS,
    limit: options.limit ?? BATCH,
  });

  const summary: ReconcileSummary = { recovered: [], alreadyOrdered: 0, stillOpen: 0, expired: 0, deferred: 0, unresolved: [] };

  for (const cart of carts) {
    await inspectCart(cart, summary);
  }

  if (summary.unresolved.length > 0) {
    await reportAlert({
      level: "critical",
      title: "paid Stripe sessions still have no order",
      detail:
        `${summary.unresolved.length} session(s) were paid but the order could not be created after an automatic retry: ` +
        `${summary.unresolved.join(", ")}. Open them in the Stripe dashboard and create the order by hand — do not refund or re-charge blindly.`,
      context: { sessionIds: summary.unresolved, lookbackDays: options.lookbackDays ?? LOOKBACK_DAYS },
    });
  }
  await flushEmailOutbox({ limit: 50 }).catch((err: unknown) => {
    // Delivery retry is the email job's business; a mail failure must not un-report the money.
    console.error("[cron] reconcile: flushing the email outbox failed", err);
  });

  if (summary.recovered.length > 0) {
    await reportAlert({
      level: "warning",
      title: "recovered paid Stripe sessions that had no order",
      detail: `The reconciliation sweep created ${summary.recovered.length} order(s) from paid sessions whose webhook never landed: ${summary.recovered.join(", ")}.`,
      context: { sessionIds: summary.recovered },
    });
  }

  const result: CronResult = {
    ok: summary.unresolved.length === 0,
    job: "reconcile",
    ranAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    examined: carts.length,
    ...summary,
  };
  console.info("[cron] reconcile", {
    examined: carts.length,
    recovered: summary.recovered.length,
    unresolved: summary.unresolved.length,
    deferred: summary.deferred,
  });
  return result;
}

type Inspection = "settled" | "open" | "expired" | "deferred";

/** Classifies one cart's session against Stripe and settles it when the money is already in. */
async function inspectCart(cart: UnreconciledCart, summary: ReconcileSummary): Promise<Inspection> {
  const sessionId = cart.stripeSessionId;

  let session: Stripe.Checkout.Session;
  try {
    session = await getStripe().checkout.sessions.retrieve(sessionId);
  } catch (err) {
    // A Stripe outage, a revoked key (restricted keys: Checkout Sessions Read), or a session that no
    // longer exists. Nothing to decide here; the next run tries again and the alerting below stays quiet.
    console.warn(`[cron] reconcile: could not read Stripe session ${sessionId}`, err);
    summary.deferred += 1;
    return "deferred";
  }

  if (session.payment_status !== "paid") {
    if (session.status === "expired") {
      summary.expired += 1;
      // Stripe never re-opens an expired session, so this cart can never produce an order: record it
      // as resolved so it stops occupying a slot in every future batch.
      await markCartReconciled(cart.id).catch((err: unknown) => {
        console.warn(`[cron] reconcile: could not mark cart ${cart.id} reconciled`, err);
      });
      return "expired";
    }
    // Still open: a shopper mid-checkout whose payment could land at any moment. Left on the list.
    summary.stillOpen += 1;
    return "open";
  }

  /*
   * The money is in. Settle it exactly like the webhook would, then verify against OUR database
   * rather than trusting the outcome kind — `processPaidSession` answers `duplicate` for an order
   * that already exists, and only an order row proves the customer will actually get a slab.
   */
  let outcome: WebhookOutcome | null = null;
  try {
    outcome = await processPaidSession(sessionId);
  } catch (err) {
    console.error(`[cron] reconcile: processing paid session ${sessionId} failed`, err);
    void reportAlert({
      level: "error",
      title: "reconciliation could not settle a paid session",
      detail: `Session ${sessionId} is paid but processing it failed. It stays on the sweep's work list.`,
      context: { sessionId, cartId: cart.id },
      error: err,
    });
  }

  const order = await findOrderBySessionId(sessionId).catch((err: unknown) => {
    console.error(`[cron] reconcile: could not read the order for session ${sessionId}`, err);
    return null;
  });

  if (order) {
    /*
     * The order exists — now make sure the customer hears about it. The webhook and the status poll
     * both enqueue these; a session recovered here would otherwise be the one path that creates an
     * order silently. Enqueueing is idempotent on the order, so a receipt that was already sent is
     * not sent twice.
     */
    await enqueueOrderNotifications(order.id).catch((err: unknown) => {
      void reportAlert({
        level: "error",
        title: "could not enqueue notifications for a reconciled order",
        detail: `Order ${order.id} (session ${sessionId}) exists but its receipt could not be queued.`,
        context: { orderId: order.id, sessionId },
        error: err,
      });
    });

    if (outcome?.kind === "order_created" || outcome?.kind === "flagged") summary.recovered.push(sessionId);
    else summary.alreadyOrdered += 1;
    await markCartReconciled(cart.id).catch((err: unknown) => {
      console.warn(`[cron] reconcile: could not mark cart ${cart.id} reconciled`, err);
    });
    return "settled";
  }

  summary.unresolved.push(sessionId);
  return "deferred";
}
