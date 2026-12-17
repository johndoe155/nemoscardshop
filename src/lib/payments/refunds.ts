import "server-only";
import type Stripe from "stripe";
import type { OrderRow } from "@/lib/db/database.types";
import { ApiError } from "@/lib/api/http";
import { refundableRemaining } from "@/lib/db/orders";
import { getStripe } from "./stripe";

export interface RefundResult {
  id: string;
  amountCents: number;
  status: string | null;
  /** Cumulative amount refunded on the charge AFTER this refund, as Stripe reports it. */
  chargeRefundedCents: number;
  /** Dedupe key shared with the `charge.refunded` webhook handler. */
  dedupeKey: string;
}

/**
 * The single source of truth for "how much has been refunded" is the CHARGE.
 *
 * `stripe.refunds.create()` is not idempotent by itself and the webhook fires `charge.refunded` for
 * the same money. The two paths used to write different dedupe keys (`refund:manual:<uuid>` here vs
 * `refund:<something-else>` in the webhook), so every manual refund produced two `refunded` events,
 * two emails and two audit rows, and the cap was checked against `order.total_cents` alone —
 * ignoring money already refunded in an earlier partial.
 */
export function refundDedupeKey(chargeRefundedCents: number): string {
  // Cumulative, so a manual refund and its webhook collapse onto ONE key.
  return `refund:${chargeRefundedCents}`;
}

export interface RefundOptions {
  /** Omit for a full refund of whatever is still refundable. */
  amountCents?: number;
  reason?: Stripe.RefundCreateParams.Reason | undefined;
  note?: string;
}

/**
 * Issues a refund for an order's PaymentIntent.
 *
 * Money-safety rules:
 *   • the cap is `total_cents - refunded_cents` (what is actually left), not the order total;
 *   • `amountCents` is validated against that remaining cap;
 *   • a Stripe idempotency key derived from (payment intent, cumulative target) makes a retried
 *     request return the SAME refund instead of sending the money twice — this is what protects
 *     against a double-clicked admin button and against the client retrying a 502;
 *   • the caller must persist the returned `chargeRefundedCents` (not the delta) via
 *     `recordRefundedAmount`, so the local figure always equals Stripe's cumulative figure.
 */
export async function refundOrder(order: OrderRow, opts: RefundOptions = {}): Promise<RefundResult> {
  const stripe = getStripe();
  if (!order.stripe_payment_intent_id) {
    throw new ApiError(409, "This order has no Stripe payment to refund", "no_payment_intent");
  }

  const remaining = refundableRemaining(order);
  if (remaining <= 0) {
    throw new ApiError(409, "This order has already been fully refunded", "nothing_to_refund");
  }

  const amountCents = opts.amountCents ?? remaining;
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new ApiError(400, "Refund amount must be a whole number of cents", "invalid_amount");
  }
  if (amountCents > remaining) {
    throw new ApiError(
      400,
      `Only $${(remaining / 100).toFixed(2)} of this order is still refundable`,
      "amount_exceeds_remaining"
    );
  }

  const targetCumulative = order.refunded_cents + amountCents;

  try {
    const refund = await stripe.refunds.create(
      {
        payment_intent: order.stripe_payment_intent_id,
        amount: amountCents,
        reason: opts.reason,
        metadata: {
          source: "forge",
          order_number: order.order_number,
          order_id: order.id,
          note: (opts.note ?? "").slice(0, 400),
          target_refunded_cents: String(targetCumulative),
        },
      },
      { idempotencyKey: `refund:${order.stripe_payment_intent_id}:${targetCumulative}` }
    );

    const charge = typeof refund.charge === "string" ? refund.charge : refund.charge?.id ?? null;
    let chargeRefundedCents = targetCumulative;
    if (charge) {
      const full = await stripe.charges.retrieve(charge).catch(() => null);
      if (full) chargeRefundedCents = full.amount_refunded;
    }

    return {
      id: refund.id,
      amountCents: refund.amount,
      status: refund.status,
      chargeRefundedCents,
      dedupeKey: refundDedupeKey(chargeRefundedCents),
    };
  } catch (err) {
    const e = err as { message?: string; code?: string };
    // Stripe's own words are the most useful thing we can show an admin here.
    throw new ApiError(402, e.message ?? "Stripe rejected the refund", e.code ?? "refund_failed");
  }
}

/**
 * Refund used when an order is cancelled.
 *
 * Cancelling a paid order used to leave the customer's money with us and no record of why. The
 * service layer now refunds the remainder first and only flips the order to `cancelled` once Stripe
 * has accepted the refund; if Stripe refuses, the cancellation is refused too (with the reason), so
 * the admin can retry or handle it manually. `amountCents: 0` orders (unpaid) pass straight through.
 */
export async function refundForCancellation(order: OrderRow, note: string): Promise<RefundResult | null> {
  if (refundableRemaining(order) <= 0) return null;
  return refundOrder(order, { reason: "requested_by_customer", note });
}
