import { z } from "zod";
import { cookies } from "next/headers";
import { assertRateLimit } from "@/lib/rateLimit";
import { findOrderBySessionId } from "@/lib/db/orders";
import { authoriseCheckoutReturn } from "@/lib/db/checkoutCarts";
import { getStripe } from "@/lib/payments/stripe";
import { checkoutReturnCookieName } from "@/lib/payments/checkout";
import { processPaidSession } from "@/lib/payments/webhook";
import { enqueueOrderNotifications } from "@/lib/orders/notifications";
import { flushEmailOutbox } from "@/lib/email/deliver";
import { emailDeliveryConfigured } from "@/lib/email/send";
import { badRequest, getClientIp, ok, route } from "@/lib/api/http";
import { reportAlert } from "@/lib/observability";
import type { OrderRow } from "@/lib/db/database.types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const querySchema = z.object({ session_id: z.string().regex(/^cs_(test|live)_[A-Za-z0-9]{8,}$/) });

/**
 * The states are Stripe's vocabulary, mapped onto what the return page renders:
 *
 *   paid       → the customer has finished AND the money is captured, AND our order exists
 *   pending    → Stripe is processing (async payment method) or the webhook is still in flight
 *   open       → the session was never completed (the customer came back without paying)
 *   expired    → the session timed out
 *   failed     → the payment was declined
 *
 * `ok` is always true for a well-formed request: it means "this response is a status answer", not
 * "the payment succeeded". The page keys off `ok && status === "paid"`.
 */
export type CheckoutState = "paid" | "pending" | "open" | "expired" | "failed";

export interface CheckoutStatusResponse {
  ok: true;
  status: CheckoutState;
  /** Present once the order exists. */
  orderNumber?: string;
  /** Bearer key for the customer's private tracking page (`/track/<orderNumber>?k=…`). */
  lookupToken?: string;
  customerEmail?: string;
  /** Set when this poll is what created the order (webhook hadn't landed yet). */
  recovered?: boolean;
  /**
   * False when this deployment cannot send email at all (no `RESEND_API_KEY`). The return page used
   * to promise "a receipt is on its way to your inbox" unconditionally, so on a deployment without
   * email the one place a customer is guaranteed to look told them a lie and handed them nothing
   * else to go on. The page now falls back to what is on screen: the order number and the tracking
   * link, with an instruction to save them.
   */
  emailDelivery: boolean;
  /**
   * False when this browser could not prove it started the checkout (the httpOnly return cookie is
   * missing — a different device, private browsing, a link that was forwarded). The order may well
   * exist; we simply cannot say so here. The page says that instead of "still clearing".
   */
  authorised: boolean;
}

function state(
  status: CheckoutState,
  extra: Partial<Omit<CheckoutStatusResponse, "ok" | "status" | "emailDelivery">> = {}
): CheckoutStatusResponse {
  return { ok: true, status, emailDelivery: emailDeliveryConfigured(), authorised: true, ...extra };
}

function paidBody(order: OrderRow, recovered?: boolean): CheckoutStatusResponse {
  return state("paid", {
    orderNumber: order.order_number,
    lookupToken: order.lookup_token,
    customerEmail: order.email,
    ...(recovered ? { recovered: true } : {}),
  });
}

/**
 * GET /api/checkout/status?session_id=…
 *
 * This is the endpoint the "Confirming your payment…" page polls, and its response shape is a
 * CONTRACT with `checkout/return/page.tsx`: `{ ok: true, status: "paid", orderNumber, lookupToken,
 * customerEmail }`. It previously answered `{ state, orderNumber, trackUrl }` — a different key, no
 * `lookupToken`, no `ok` — so `json.status` was never `"paid"`, the page polled twelve times and
 * then declared "Wrapping Up Your Order / Still Clearing" for every single successful purchase.
 * The order existed; the customer was simply never told.
 *
 * "paid" is reported only when the ORDER EXISTS in our database. If Stripe says the session is paid
 * but the webhook hasn't landed (or was never delivered), we read the session from Stripe's API —
 * never from the browser — and run the exact same idempotent `processPaidSession` the webhook uses.
 * This poll is therefore a legitimate second recovery path, and because both paths now enqueue into
 * the email outbox with order-derived dedupe keys, it can't produce a duplicate receipt.
 *
 * Authorisation: a Checkout Session id is a bearer-ish string. It rides in the return URL, so it
 * lands in browser history, in `Referer` headers and in anything the customer forwards. On its own
 * it used to be enough to read back the order number, the customer's email AND the tracking key for
 * the order — a complete takeover of someone else's order page. The buyer now also holds an httpOnly
 * cookie minted when the session was created, and a caller without it gets exactly what a payment
 * that is still settling looks like.
 */
export const GET = route(async (req) => {
  const ip = getClientIp(req);
  const url = new URL(req.url);
  const parsed = querySchema.safeParse({ session_id: url.searchParams.get("session_id") ?? "" });
  if (!parsed.success) throw badRequest("Invalid session");
  const sessionId = parsed.data.session_id;
  await assertRateLimit("webhookSync", ip, sessionId);

  const store = await cookies();
  const presented = store.get(checkoutReturnCookieName(sessionId))?.value ?? null;
  const auth = await authoriseCheckoutReturn(sessionId, presented).catch((err: unknown) => {
    // Fail closed: an unreadable cart table must not turn into an open order lookup.
    console.error("[checkout-status] return authorisation failed", err);
    return { ok: false };
  });
  if (!auth.ok) return ok(state("pending", { authorised: false }));

  const existing = await findOrderBySessionId(sessionId);
  if (existing) {
    // A polled order may still be missing its receipt (e.g. the customer closed the tab before the
    // webhook ran). Enqueue is idempotent, so it's safe to ask on every poll.
    await enqueueOrderNotifications(existing.id).catch((err) => console.error("[checkout-status] notify failed", err));
    await flushEmailOutbox({ limit: 10 }).catch(() => undefined);
    return ok(paidBody(existing));
  }

  const stripe = getStripe();
  let session: Awaited<ReturnType<typeof stripe.checkout.sessions.retrieve>>;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch (err) {
    await reportAlert({ level: "warning", title: "checkout status: Stripe retrieve failed", detail: (err as Error).message, context: { sessionId } });
    // Never fail the page: an unknown-but-valid-looking session is still "pending" to the customer.
    return ok(state("pending"));
  }

  if (session.payment_status === "paid") {
    const outcome = await processPaidSession(sessionId).catch((err) => {
      console.error("[checkout-status] recovery processing failed", err);
      return null;
    });
    const order = await findOrderBySessionId(sessionId);
    if (order) {
      await enqueueOrderNotifications(order.id).catch(() => undefined);
      await flushEmailOutbox({ limit: 10 }).catch(() => undefined);
      return ok(paidBody(order, outcome?.kind === "order_created"));
    }
    /*
     * Paid but our order write failed — the customer is told to wait rather than shown an error, and
     * the owner is paged with what can actually be done about it.
     *
     * This message used to promise that a scheduled "retention" job would reconcile it. That job only
     * prunes data and releases holds: it never talked to Stripe. The reconciliation sweep is real now
     * (`runReconcileJob`, `/api/cron/reconcile`, part of the daily cron) and it re-runs this same
     * idempotent path for every paid session that has no order, so say that — and say what to do
     * when it still does not resolve, because a machine cannot fix every case.
     */
    await reportAlert({
      level: "error",
      title: "paid session without an order",
      detail:
        `Stripe reports session ${sessionId} as paid but no order row exists. The payment reconciliation sweep ` +
        "(/api/cron/reconcile, run daily) retries this automatically. If it is still missing after that, open the " +
        "session in the Stripe dashboard and create the order by hand — do not ask the customer to pay again, " +
        "and do not refund blindly.",
      context: { sessionId },
    });
    return ok(state("pending"));
  }

  if (session.status === "expired") return ok(state("expired"));
  if (session.status === "complete") return ok(state("pending"));
  if (session.payment_status === "unpaid" && session.status === "open") return ok(state("open"));
  return ok(state("failed"));
});
