import { after } from "next/server";
import { dispatchStripeEvent, isWebhookConfigured, verifyStripeEvent, type WebhookOutcome } from "@/lib/payments/webhook";
import { claimStripeEvent, finishStripeEvent } from "@/lib/db/webhookEvents";
import { flushEmailOutbox } from "@/lib/email/deliver";
import { badRequest, ok, route, serviceUnavailable } from "@/lib/api/http";
import { enqueueOrderNotifications } from "@/lib/orders/notifications";
import { reportAlert } from "@/lib/observability";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/webhooks/stripe
 *
 * The ONLY path that marks an order paid (besides the status poll, which reads the session from
 * Stripe's API — never from the browser). Signature-verified against the raw body; every
 * mutation is idempotent so Stripe's retries are harmless. Emails are sent after the response so
 * Stripe gets its 2xx quickly.
 *
 * Configure the endpoint in the Stripe dashboard with events:
 *   checkout.session.completed, checkout.session.async_payment_succeeded,
 *   checkout.session.async_payment_failed, checkout.session.expired,
 *   payment_intent.payment_failed, charge.refunded,
 *   refund.updated, refund.failed,
 *   charge.dispute.created, charge.dispute.updated, charge.dispute.closed
 *
 * The last five are not optional extras: without `charge.dispute.*` a chargeback is invisible to
 * the shop while it prints and ships the order, and without `refund.failed` a refund that never
 * reached the customer is left as the last thing we told them.
 */
export const POST = route(async (req) => {
  if (!isWebhookConfigured()) throw serviceUnavailable("Stripe webhook secret is not configured");

  const raw = await req.text();
  const signature = req.headers.get("stripe-signature");
  let event;
  try {
    event = await verifyStripeEvent(raw, signature);
  } catch (err) {
    console.error("[stripe-webhook] signature verification failed", err);
    throw badRequest("Invalid Stripe signature");
  }

  /**
   * Exactly-once claim.
   *
   * Stripe retries a delivery it did not see a 2xx for, and the status poll runs the same
   * processing path in parallel. Before this table, two deliveries of the SAME event both reached
   * `processPaidSession` and raced on `orders.stripe_session_id`, and the loser surfaced as a 500
   * (which made Stripe retry again — a feedback loop). Claiming first means only the owner of the
   * row does any work; everyone else answers 200 immediately.
   */
  const objectId = eventObjectId(event);
  const claimed = await claimStripeEvent({ eventId: event.id, type: event.type, apiVersion: event.api_version ?? null, objectId });
  if (!claimed) {
    console.info(`[stripe-webhook] ${event.type} ${event.id} already processed — acknowledged`);
    return ok({ received: true, duplicate: true });
  }

  let outcome: WebhookOutcome;
  try {
    outcome = await dispatchStripeEvent(event);
    await finishStripeEvent(event.id, true);
  } catch (err) {
    // Release the claim so Stripe's retry can reprocess, and record why.
    await finishStripeEvent(event.id, false, (err as Error).message).catch(() => undefined);
    await reportAlert({
      level: "error",
      title: "stripe webhook handler failed",
      detail: (err as Error).message,
      context: { eventId: event.id, type: event.type, objectId },
      error: err,
    });
    // 500 so Stripe retries with backoff — the handler is idempotent, so a retry is always safe.
    throw err;
  }

  console.info(`[stripe-webhook] ${event.type} → ${outcome.kind}${"orderId" in outcome ? ` (${outcome.orderId})` : ""}${"reason" in outcome ? ` ${outcome.reason}` : ""}`);

  /**
   * Emails now ride the OUTBOX, not `after()`.
   *
   * The old post-processing called `sendOrderConfirmation` etc. from `after()`, i.e. after the 2xx.
   * If the status poll had already created the order (the common case — the browser is redirected
   * before Stripe's webhook arrives), the webhook saw `duplicate` and therefore sent NOTHING, so the
   * customer's receipt depended on which request won the race. Every send function enqueues to
   * `email_outbox` with a dedupe key derived from the order, so calling them from BOTH paths is
   * safe and whichever runs first produces exactly one email.
   */
  after(async () => {
    await deliverNotifications(outcome).catch((err) => console.error("[stripe-webhook] post-processing failed", err));
  });

  return ok({ received: true });
});

/**
 * Enqueues the notices this outcome implies (all idempotent via outbox dedupe keys) and flushes.
 *
 * This runs for `order_created` AND `duplicate` on purpose: `duplicate` is precisely the case where
 * another path created the order and we can't know whether it managed to send the receipt.
 * `flagged` counts as "an order exists and the customer has paid" too — it was created on a review
 * hold, so the receipt and the internal notice are still owed.
 */
async function deliverNotifications(outcome: WebhookOutcome): Promise<void> {
  if (outcome.kind === "order_created" || outcome.kind === "duplicate" || outcome.kind === "flagged") {
    await enqueueOrderNotifications(outcome.orderId);
  } else if (outcome.kind === "payment_failed") {
    await enqueueOrderNotifications(outcome.orderId, { paymentFailed: true });
  } else if (outcome.kind === "refunded") {
    await enqueueOrderNotifications(outcome.orderId, { refundCents: outcome.amountCents, refundedCents: outcome.cumulativeCents });
  } else if (outcome.kind === "refund_failed") {
    await enqueueOrderNotifications(outcome.orderId, {
      refundFailed: { refundId: outcome.refundId, amountCents: outcome.amountCents, reason: outcome.reason },
    });
  }
  // `dispute` deliberately sends nothing to the customer: the cardholder started it and their bank
  // is already talking to them. The owner gets a critical alert from the handler.
  await flushEmailOutbox({ limit: 20 });
}

/** The Stripe object id an event is about — useful for correlating a failure with an order. */
function eventObjectId(event: { data: { object: unknown } }): string | null {
  const object = event.data.object as { id?: unknown; object?: unknown };
  return typeof object?.id === "string" ? object.id : null;
}
