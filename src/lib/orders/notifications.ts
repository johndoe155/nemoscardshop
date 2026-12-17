import "server-only";
import { getOrderWithRelations } from "@/lib/db/orders";
import { getSettingsForCopy } from "@/lib/db/settings";
import {
  sendNewOrderNotification,
  sendOrderConfirmation,
  sendOrderStageEmail,
  sendPaymentFailedEmail,
  sendRefundEmail,
  sendRefundFailedEmail,
} from "@/lib/email/send";

/**
 * The one place that decides which order emails an event implies.
 *
 * Why this exists: the receipt used to be sent from a single call site (`after()` in the Stripe
 * webhook) guarded by `outcome.kind === "order_created"`. But the checkout return page polls
 * `/api/checkout/status`, which usually creates the order BEFORE Stripe's webhook lands — so the
 * webhook saw `duplicate`, sent nothing, and the customer never got a confirmation email for a paid
 * order (P0-6). The email also vanished entirely whenever Resend hiccuped, because `sendEmail`
 * swallowed the failure.
 *
 * Now every path (webhook, status poll, admin re-send) calls these functions, and each underlying
 * send enqueues into `email_outbox` under a dedupe key derived from the ORDER — so calling from
 * three places yields exactly one email, and a delivery failure is retried by `/api/cron/email`
 * instead of being lost.
 */

export interface NotificationOptions {
  /** Order moved to this production stage (in_design / in_production). */
  stage?: "in_design" | "in_production";
  /** A payment attempt failed (or the checkout expired). */
  paymentFailed?: boolean;
  /** Refund amount to acknowledge, in cents. */
  refundCents?: number;
  /**
   * The CUMULATIVE amount refunded on the order after this refund. It is part of the dedupe key, so
   * the manual path and the `charge.refunded` webhook collapse onto one email; pass it explicitly
   * rather than relying on the row having been re-read first.
   */
  refundedCents?: number;
  /** Stripe could not deliver a refund — the customer must be told. */
  refundFailed?: { refundId: string; amountCents: number; reason: string };
}

/** Enqueues the notices a paid order implies. Safe to call any number of times. */
export async function enqueueOrderNotifications(orderId: string, options: NotificationOptions = {}): Promise<{ found: boolean }> {
  const order = await getOrderWithRelations(orderId);
  if (!order) return { found: false };
  const settings = await getSettingsForCopy();

  // A failed or refunded payment never gets a "thank you for your order" receipt.
  const receiptable = order.payment_status === "paid" || order.payment_status === "partially_refunded" || order.payment_status === "refunded";

  if (receiptable && !options.paymentFailed) {
    await sendOrderConfirmation(order, order.items, settings);
    await sendNewOrderNotification(order, order.items);
  }
  if (options.stage) {
    await sendOrderStageEmail(options.stage, order, order.items, settings);
  }
  if (options.paymentFailed) {
    await sendPaymentFailedEmail(order, settings);
  }
  if (typeof options.refundCents === "number") {
    await sendRefundEmail(order, settings, options.refundCents, options.refundedCents);
  }
  if (options.refundFailed) {
    await sendRefundFailedEmail(order, settings, options.refundFailed.amountCents, options.refundFailed.reason, options.refundFailed.refundId);
  }
  return { found: true };
}
