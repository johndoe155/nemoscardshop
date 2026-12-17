import "server-only";
import { env } from "@/lib/env";

/**
 * The two clocks every checkout attempt runs on.
 *
 *   • the Stripe Checkout Session (`expires_at`), and
 *   • the stock hold + artwork claim that keep the customer's choices reserved while they pay.
 *
 * They are deliberately NOT the same number any more. They used to share one value, which meant the
 * hold expired at the same instant as the session — but the hold is taken first, so it always ran
 * out slightly earlier, and a customer who paid in the last seconds of their session bought stock
 * that had already gone back on the shelf (the order was then flagged "oversold").
 *
 * Stripe refuses `expires_at` less than 30 minutes after the session is created and more than 24
 * hours after it, so the session is clamped into that window (with a minute of slack for the
 * request's own flight time and the second-level rounding) and every hold gets a fixed buffer on
 * top.
 */

/** Stripe's lower bound is 30 minutes; 31 leaves room for request latency and second rounding. */
export const MIN_SESSION_MINUTES = 31;
/** Stripe's upper bound for `expires_at` is 24 hours after creation. */
export const MAX_SESSION_MINUTES = 24 * 60;
/** How long a hold outlives the session it protects. */
export const HOLD_BUFFER_MINUTES = 10;

/** Lifetime of the Stripe Checkout Session, in minutes. */
export function checkoutSessionMinutes(): number {
  return Math.min(MAX_SESSION_MINUTES, Math.max(MIN_SESSION_MINUTES, env().INVENTORY_RESERVATION_MINUTES));
}

/** Lifetime of the stock hold / artwork claim behind a session, in minutes. */
export function holdMinutes(): number {
  return checkoutSessionMinutes() + HOLD_BUFFER_MINUTES;
}
