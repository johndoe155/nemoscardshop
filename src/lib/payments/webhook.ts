import "server-only";
import type Stripe from "stripe";
import type { ArtworkSnapshot, OrderRow } from "@/lib/db/database.types";
import type { PaidOrderItemPayload, PaidOrderPayload } from "@/lib/db/orders";
import {
  commitOrderInventory,
  createPaidOrder,
  findOrderByCharge,
  findOrderByPaymentIntent,
  findOrderBySessionId,
  flagOrderForReview,
  getOrderRow,
  getOrderWithRelations,
  insertOrderEvent,
  recordRefundedAmount,
  reserveInventoryForOrder,
  updateOrder,
} from "@/lib/db/orders";
import { attachInventoryHoldsToOrder, releaseInventoryHoldsForSession } from "@/lib/db/inventory";
import { loadCartById, markCartCompleted, type CheckoutCartLine } from "@/lib/db/checkoutCarts";
import { getArtworkAsset, releaseArtworkReservation } from "@/lib/db/artwork";
import { getSettings } from "@/lib/db/settings";
import { toSnapshot } from "@/lib/artwork";
import { settleFullRefund } from "@/lib/orders/service";
import { sendCheckoutExpiredNotice, sendPaymentFailedNotice } from "@/lib/email/send";
import { getStripe, isStripeWebhookConfigured } from "./stripe";
import { requireKeys } from "@/lib/env";
import { reportAlert } from "@/lib/observability";

/**
 * Stripe webhook handling.
 *
 * Invariants:
 *   • the signature is verified against the raw body before anything is parsed;
 *   • an order is created ONLY here (or by the status poll, which fetches the session from
 *     Stripe's API — never from the browser) and ONLY when Stripe says it is paid;
 *   • a session is only ever turned into an order when it came from OUR checkout
 *     (`metadata.source === "forge"`) — see assertForgeSession;
 *   • what we quoted must match what Stripe collected, or the order is held and the owner is paged;
 *   • creation is idempotent on `stripe_session_id` (INSERT … ON CONFLICT in the RPC), so Stripe's
 *     at-least-once delivery, our own retries and a racing status poll cannot duplicate an order;
 *   • status mutations append `order_events` rows with STATE-DERIVED dedupe keys, so replays are
 *     no-ops (the old keys embedded `now()`, which made every replay a new event).
 */

export type WebhookOutcome =
  | { kind: "order_created"; orderId: string }
  | { kind: "duplicate"; orderId: string }
  | { kind: "skipped"; reason: string }
  | { kind: "payment_failed"; orderId: string }
  | { kind: "refunded"; orderId: string; amountCents: number; cumulativeCents: number; partial: boolean }
  /** Stripe could not send the money back. The customer has NOT been refunded. */
  | { kind: "refund_failed"; orderId: string; refundId: string; amountCents: number; reason: string }
  /** A cardholder opened (or updated) a dispute against this order's payment. */
  | { kind: "dispute"; orderId: string; status: string }
  | { kind: "flagged"; orderId: string; reason: string }
  | { kind: "ignored"; reason: string };

/** Verifies the signature and returns the typed event (throws on invalid signatures). */
export async function verifyStripeEvent(rawBody: string, signatureHeader: string | null): Promise<Stripe.Event> {
  const { STRIPE_WEBHOOK_SECRET } = requireKeys("Stripe webhooks", "STRIPE_WEBHOOK_SECRET");
  if (!signatureHeader) throw new Error("Missing Stripe-Signature header");
  return getStripe().webhooks.constructEventAsync(rawBody, signatureHeader, STRIPE_WEBHOOK_SECRET, 300);
}

export function isWebhookConfigured(): boolean {
  return isStripeWebhookConfigured();
}

export async function dispatchStripeEvent(event: Stripe.Event): Promise<WebhookOutcome> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      // Async payment methods (e.g. some bank debits) complete the session before the money moves.
      if (session.payment_status !== "paid") {
        return { kind: "skipped", reason: `session ${session.id} completed with payment_status=${session.payment_status}` };
      }
      return processPaidSession(session.id);
    }
    case "checkout.session.async_payment_succeeded":
      return processPaidSession((event.data.object as Stripe.Checkout.Session).id);

    case "checkout.session.async_payment_failed":
      return handleSessionPaymentFailed(event.data.object as Stripe.Checkout.Session);

    case "checkout.session.expired":
      // Nobody was told before: an abandoned/expired checkout just vanished. Now the customer (if we
      // have an email) and the owner find out, and any stock hold is released.
      return handleSessionExpired(event.data.object as Stripe.Checkout.Session);

    case "payment_intent.payment_failed":
      return handlePaymentIntentFailed(event.data.object as Stripe.PaymentIntent);

    case "charge.refunded":
      return handleRefunded(event.data.object as Stripe.Charge);

    /*
     * Disputes and failed refunds used to be invisible: nothing subscribed to them and nothing
     * handled them, so a chargeback sat in Stripe's dashboard while the shop happily printed and
     * shipped the order, and a refund that never reached the customer was reported to them as
     * "Refund issued".
     */
    case "charge.dispute.created":
      return handleDispute(event.data.object as Stripe.Dispute, "created");
    case "charge.dispute.updated":
    case "charge.dispute.closed":
      return handleDispute(event.data.object as Stripe.Dispute, "closed");

    case "refund.failed":
      return handleRefundFailed(event.data.object as Stripe.Refund);

    case "refund.updated":
      // There is no `refund.succeeded` event: a refund that was pending (card refunds can stay
      // pending for weeks when the balance is short) announces its success here. The charge is
      // re-read so the cumulative figure always comes from Stripe rather than an increment.
      return handleRefundUpdated(event.data.object as Stripe.Refund);

    default:
      return { kind: "ignored", reason: `unhandled event type ${event.type}` };
  }
}

/**
 * Guard: only sessions created by OUR checkout may become orders.
 *
 * The status endpoint is public and takes a session id. Without this check, ANY paid Checkout
 * Session in the Stripe account — a different product, a payment link, a gift, a test someone ran
 * in the dashboard — could be polled with its id and turned into a slab order, with the customer's
 * name and address from that unrelated session. `expectedSessionId` additionally pins the poll to
 * the session the browser is holding.
 */
export function assertForgeSession(session: Stripe.Checkout.Session, expectedSessionId?: string): string | null {
  if (expectedSessionId && session.id !== expectedSessionId) return "session id mismatch";
  if (session.metadata?.source !== "forge") return "session was not created by this store";
  // A forged line always references its artwork; a ready-made piece references the inventory item
  // through the same field. Either way the session must carry a reference we created it with.
  if (!session.metadata.artwork_id) return "session is missing its artwork reference";
  return null;
}

/**
 * Fetches the session fresh from Stripe (so amounts/address come from Stripe, not from event
 * payloads that may be stale) and creates the order if it does not exist yet.
 */
export async function processPaidSession(sessionId: string): Promise<WebhookOutcome> {
  const stripe = getStripe();
  // NOTE ON `expand`: only SUB-PATHS of an expandable field are valid (`payment_intent.latest_charge`).
  // `shipping_cost` and `total_details` are plain (non-includable) hashes that Stripe returns by
  // default, so listing them as expand targets made the API reject the retrieve with
  // "This property cannot be expanded" — which meant order creation failed for every paid session.
  // We still ask for them explicitly below only to document the dependency; the SDK sends the
  // expand list verbatim, so they must NOT be in it.
  const session = await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ["line_items", "payment_intent.latest_charge"],
  });

  if (session.payment_status !== "paid") return { kind: "skipped", reason: `session ${session.id} is not paid (${session.payment_status})` };

  const guard = assertForgeSession(session);
  if (guard) {
    await reportAlert({
      level: "warning",
      title: "refused to turn a Stripe session into an order",
      detail: `${session.id}: ${guard}`,
      context: { sessionId: session.id, metadataSource: session.metadata?.source ?? null },
    });
    return { kind: "ignored", reason: guard };
  }

  /*
   * An order already exists for this session. That used to be the END of processing — which meant
   * that if the first delivery crashed anywhere after `create_order_from_payment` (attaching the
   * stock holds, marking the cart completed, committing reserves, flagging a price mismatch), every
   * retry returned "duplicate" and the gap was permanent: the units were never decremented, the
   * cart was never closed, and a mispriced order was never held for review.
   *
   * Settlement is written to be idempotent (the RPCs are keyed by order + item and the cart update
   * is a plain set), so the duplicate path now RE-RUNS it instead of returning early.
   */
  const existing = await findOrderBySessionId(session.id);

  const paymentIntent = session.payment_intent;
  const piId = typeof paymentIntent === "string" ? paymentIntent : paymentIntent?.id ?? null;
  const chargeId =
    paymentIntent && typeof paymentIntent !== "string" && paymentIntent.latest_charge
      ? typeof paymentIntent.latest_charge === "string"
        ? paymentIntent.latest_charge
        : paymentIntent.latest_charge.id
      : null;
  /**
   * The currency Stripe actually captured. It used to be a constant `null` here, so the mismatch
   * alert printed the *metadata* currency rather than the charge's — harmless for USD, wrong for a
   * multi-currency account. Read it from the charge when it is expanded, else the session.
   */
  const chargeCurrency =
    paymentIntent && typeof paymentIntent !== "string" && paymentIntent.latest_charge && typeof paymentIntent.latest_charge !== "string"
      ? paymentIntent.latest_charge.currency
      : session.currency ?? null;

  const shipping = session.collected_information?.shipping_details ?? null;
  const addr = shipping?.address ?? session.customer_details?.address ?? null;

  const md = session.metadata ?? {};

  /**
   * The cart written at session creation — read before anything is derived from the session.
   *
   * Stripe metadata only carries `cart_id` (a cart line holds an artwork snapshot and metadata
   * values are capped at 500 characters, so the JSON never fitted), so this row is the
   * authoritative description of what was bought: one entry per line, plus the stock holds.
   * It also supplies the two things the session alone cannot be trusted for — the phone number the
   * buyer typed on our own form (Stripe's phone field used to be disabled, so
   * `customer_details.phone` was empty for every order) and the country the order was QUOTED for,
   * which is what the fixed shipping rate was calculated from. `null` for a session created before
   * that table existed; the legacy metadata shape is read instead.
   */
  const stored = md.cart_id
    ? await loadCartById(md.cart_id).catch((err: unknown) => {
        void reportAlert({ level: "error", title: "checkout cart read failed", detail: `session ${session.id}`, error: err });
        return null;
      })
    : null;

  const phone = await resolveOrderPhone(session, stored?.phone ?? null, md.phone ?? null);

  const address = {
    name: shipping?.name || session.customer_details?.name || "Customer",
    line1: addr?.line1 ?? "",
    line2: addr?.line2 ?? null,
    city: addr?.city ?? "",
    state: addr?.state ?? null,
    postal: addr?.postal_code ?? "",
    country: (addr?.country ?? stored?.country ?? md.country ?? "US").toUpperCase(),
    phone,
  };

  /*
   * Shipping-country integrity.
   *
   * The session may only collect a shipping address for the country we quoted (see
   * `shipping_address_collection` in createCheckoutSession), so a difference here means the
   * destination changed after the quote — a session created before that restriction shipped, or a
   * session built by hand. The single fixed shipping rate was calculated from the QUOTED country,
   * so a different destination has not been paid for. The order is held for a human instead of
   * being produced and shipped at the wrong price.
   */
  const quotedCountry = (stored?.country ?? md.country ?? "").toUpperCase() || null;
  const shippedCountry = (addr?.country ?? "").toUpperCase() || null;
  const countryMismatch = quotedCountry !== null && shippedCountry !== null && quotedCountry !== shippedCountry;

  const quantity = clampInt(md.quantity, 1, 500, 1);
  const finish = md.finish || "holo";
  const slab = md.slab || "standard";
  const subFinish = md.sub_finish || "plain";

  const artworkId = md.artwork_id || null;
  let snapshot: ArtworkSnapshot | null = null;
  if (artworkId) {
    const asset = await getArtworkAsset(artworkId);
    if (asset) snapshot = toSnapshot(asset);
  }
  const title = snapshot?.name ? `${snapshot.collection ? `${snapshot.collection} • ` : ""}${snapshot.name}` : "Custom slab";

  /* ── Money ────────────────────────────────────────────────────────────────
   * `amount_subtotal` is the pre-tax goods amount. `amount_total` includes tax, and
   * `line_item.amount_total` ALSO includes the tax allocated to that line — so using it for
   * subtotal_cents made subtotal + tax double count the tax on every order.
   */
  const lineItems = session.line_items?.data ?? [];
  const lineItem = lineItems[0] ?? null;
  // EVERY line, not the first: a two-artwork cart that Stripe charged for one used to be recorded
  // as a one-line order at the first line's price, and the second artwork shipped for free.
  const cardsCents = lineItems.length > 0 ? lineItems.reduce((sum, item) => sum + (item.amount_subtotal ?? 0), 0) : (session.amount_subtotal ?? 0);
  const unitCents = lineItem?.price?.unit_amount ?? lineItem?.price?.unit_amount_decimal
    ? Number(lineItem?.price?.unit_amount ?? (quantity > 0 ? Math.round(cardsCents / quantity) : 0))
    : quantity > 0
      ? Math.round(cardsCents / quantity)
      : 0;
  const taxCents = session.total_details?.amount_tax ?? 0;
  const shippingCents = session.total_details?.amount_shipping ?? session.shipping_cost?.amount_subtotal ?? 0;
  const totalCents = session.amount_total ?? cardsCents + shippingCents + taxCents;

  // What we told Stripe to charge when the session was created (pre-tax).
  const quotedTotalCents = stored ? stored.quotedTotalCents : md.quoted_total_cents ? Number(md.quoted_total_cents) : null;
  const collectedCents = session.amount_total ?? null;

  const settings = await getSettings();
  const now = new Date();
  const productionDueAt = new Date(now.getTime() + settings.productionDaysMax * 86_400_000).toISOString();

  const email = (session.customer_details?.email ?? md.email ?? "").toLowerCase();
  if (!email) {
    console.error(`[stripe] session ${session.id} has no customer email — refusing to create order`);
    return { kind: "skipped", reason: "missing customer email" };
  }

  /* ── Quote integrity ──────────────────────────────────────────────────────
   * If the customer paid something other than what we quoted (excluding tax, which Stripe computes
   * from the address), the order is still recorded — the money is real — but it is HELD for a human
   * and the owner is paged. Creating a happily-"paid" order for a $1 charge on a $400 slab would
   * otherwise be a silent loss.
   */
  const expectedCents = (quotedTotalCents ?? 0) + taxCents;
  const underpaid = quotedTotalCents !== null && collectedCents !== null && collectedCents < expectedCents;
  const overpaid = quotedTotalCents !== null && collectedCents !== null && collectedCents > expectedCents;
  // Tolerate ±1 cent rounding from Stripe's own tax maths.
  const amountMismatch = quotedTotalCents !== null && collectedCents !== null && Math.abs(collectedCents - expectedCents) > 1;
  // A cart whose lines are not the lines Stripe charged for is a mismatch too, however the money
  // happens to add up (e.g. two identical slabs billed as one line of double quantity).
  const lineCountMismatch = stored !== null && lineItems.length > 0 && stored.cart.length !== lineItems.length;
  // A changed destination is a mismatch even when the money adds up: the shipping rate is a single
  // fixed figure derived from the QUOTED country, so a different country was never actually paid for.
  const mismatch = amountMismatch || lineCountMismatch || countryMismatch;

  const items: PaidOrderItemPayload[] = buildLineItems({
    md,
    cart: stored?.cart ?? null,
    lineItem,
    quantity,
    finish,
    subFinish,
    slab,
    unitCents,
    title,
    artworkId,
    snapshot,
  });

  const payload: PaidOrderPayload = {
    email,
    customer_name: address.name,
    phone: address.phone,
    ship_to: address,
    country: address.country,
    subtotal_cents: cardsCents,
    shipping_cents: shippingCents,
    tax_cents: taxCents,
    total_cents: totalCents,
    currency: session.currency ?? "usd",
    quoted_total_cents: quotedTotalCents,
    stripe_amount_cents: collectedCents,
    stripe_session_id: session.id,
    stripe_payment_intent_id: piId,
    stripe_charge_id: chargeId,
    production_due_at: productionDueAt,
    consent: {
      terms: true,
      ip: true,
      refundPolicy: true,
      acceptedAt: stored?.consent.acceptedAt || md.consent_accepted_at || now.toISOString(),
      policyVersion: stored?.policyVersion || md.policy_version || "unknown",
      ipHash: stored?.consent.ipHash ?? (md.consent_ip_hash || null),
    },
    items,
  };

  // `created` now only shapes the returned outcome; settlement below runs for BOTH cases (see the
  // duplicate-path note at the top of this function).
  const creation = existing
    ? { id: existing.id, created: false as const, flagged: false, artworkConflicts: [] as { asset_id: string; reason: string }[] }
    : await createPaidOrder(payload);
  const { id, created } = creation;

  /*
   * The order exists and the money is real, but one of its artwork assets could not be attached —
   * it already belongs to another order, or the row is gone. The RPC no longer raises (which used
   * to roll the order back and leave the webhook answering 500 for ever); it writes the order, keeps
   * the checkout snapshot on the line and puts the order on a review hold. Page a human, then carry
   * on settling so the stock and the cart are not left dangling.
   */
  if (creation.flagged) {
    await reportAlert({
      level: "critical",
      title: "order paid but its artwork could not be attached",
      detail: `Order ${id} (session ${session.id}) was created on a review hold: ${creation.artworkConflicts.map((c) => `${c.asset_id} ${c.reason}`).join(", ")}.`,
      context: { orderId: id, sessionId: session.id, conflicts: creation.artworkConflicts },
    });
  }

  /**
   * Settle the stock the customer bought.
   *
   * The units were HELD when the customer pressed Pay (keyed by the checkout attempt), so the
   * normal path just attaches those holds to this order — the money and the units were already
   * paired before Stripe was ever called. Anything not attached (an expired hold) falls back to
   * reserving now, which is the same conditional UPDATE that cannot oversell.
   *
   * The holds come from the cart row and nowhere else. There used to be a fallback to
   * `metadata.inventory`, which `createCheckoutSession` stopped writing when the cart moved into
   * `checkout_carts` (Stripe caps a metadata value at 500 characters, and a multi-line cart does not
   * fit). It was dead for every session this code creates, and for a session whose cart row is
   * missing it would have reserved stock from a JSON blob that nothing had validated.
   */
  const holds = stored?.inventory ?? [];
  const oversold = await settlePaidOrderInventory({ orderId: id, holds, stored });

  if (oversold.length > 0) {
    await flagOrderForReview(id, `Paid for stock that was no longer available: ${oversold.join(", ")}`).catch(() => undefined);
  }

  if (mismatch) {
    const reason = lineCountMismatch
      ? `Cart had ${stored?.cart.length} line(s) but Stripe charged for ${lineItems.length}.`
      : countryMismatch
        ? `Quoted shipping to ${quotedCountry} but the session collected ${shippedCountry}.`
        : `Quoted ${formatRefund(expectedCents, session.currency ?? "usd")} (incl. tax) but Stripe collected ${formatRefund(collectedCents ?? 0, session.currency ?? "usd")}.`;
    await insertOrderEvent({
      orderId: id,
      type: "note",
      label: lineCountMismatch
        ? "Cart does not match payment: on hold"
        : countryMismatch
          ? "Shipping country changed after the quote: on hold"
          : underpaid
            ? "Amount underpaid: payment on hold"
            : overpaid
              ? "Amount overpaid: payment on hold"
              : "Amount mismatch: payment on hold",
      description: `${reason} Order held for review before production.`,
      source: "stripe",
      dedupeKey: `amount_mismatch:${collectedCents}:${expectedCents}:${lineItems.length}:${shippedCountry ?? ""}`,
      metadata: { quoted_total_cents: quotedTotalCents, expected_cents: expectedCents, collected_cents: collectedCents, tax_cents: taxCents, cart_lines: stored?.cart.length ?? null, stripe_lines: lineItems.length, quoted_country: quotedCountry, shipped_country: shippedCountry },
    });
    await flagOrderForReview(id, reason).catch(() => undefined);
    /*
     * Append the note — never replace it, never move the status.
     *
     * This ran on order CREATION only when it was written, so `status: "received"` and a note
     * starting from `null` were harmless. It now also runs on a retry of an existing order, where
     * overwriting `notes` would erase every admin note entered since, and forcing `received` would
     * drag an order back out of `in_production`/`shipped`. Both writes are now additive.
     */
    const fresh = await getOrderRow(id).catch(() => null);
    const mismatchNote = lineCountMismatch
      ? `[stripe] Cart/payment line mismatch: ${stored?.cart.length} cart line(s) vs ${lineItems.length} charged line(s) — review before producing.`
      : countryMismatch
        ? `[stripe] Shipping country changed after the quote: quoted ${quotedCountry}, collected ${shippedCountry}. The fixed shipping rate covers ${quotedCountry} only — re-quote before producing.`
        : `[stripe] Amount mismatch: quoted ${expectedCents} vs collected ${collectedCents} cents — review before producing.`;
    await updateOrder(id, { notes: prependNote(fresh?.notes ?? null, mismatchNote) }).catch(() => undefined);
    await reportAlert({
      level: "critical",
      title: lineCountMismatch
        ? "order cart does not match its payment"
        : countryMismatch
          ? "shipping country changed after the quote"
          : underpaid
            ? "order underpaid"
            : overpaid
              ? "order overpaid"
              : "order amount mismatch",
      detail: `Session ${session.id}: ${reason} (order ${id}).`,
      context: { orderId: id, sessionId: session.id, quotedTotalCents, collectedCents, taxCents, quotedCountry, shippedCountry, currency: chargeCurrency ?? session.currency },
    });
    return created ? { kind: "flagged", orderId: id, reason: countryMismatch ? "shipping country mismatch" : "amount mismatch" } : { kind: "duplicate", orderId: id };
  }

  if (creation.flagged) {
    return created ? { kind: "flagged", orderId: id, reason: "artwork conflict" } : { kind: "duplicate", orderId: id };
  }

  return created ? { kind: "order_created", orderId: id } : { kind: "duplicate", orderId: id };
}

/**
 * Attaches the checkout-time holds to a paid order and commits them (money in, units out).
 *
 * Runs for a NEW order AND for one that was already recorded — every step is idempotent:
 * `attach_inventory_holds_to_order` moves only not-yet-attached holds, `reserve_inventory_for_order`
 * short-circuits when the order already holds the item, and `commit_order_inventory` only touches
 * unreleased reservations. That is what makes it safe to re-run on a webhook retry: before, all of
 * this sat inside `if (created)`, so a crash between "order row written" and "units decremented"
 * left stock wrong forever (every retry answered `duplicate` and returned).
 *
 * Returns the `item × qty` labels that could not be reserved (paid but out of stock).
 */
async function settlePaidOrderInventory(args: {
  orderId: string;
  holds: { item_id: string; quantity: number }[];
  stored: Awaited<ReturnType<typeof loadCartById>>;
}): Promise<string[]> {
  const { orderId, holds, stored } = args;
  const oversold: string[] = [];

  /*
   * The cart's `completed_at` is the settlement marker.
   *
   * `commit_order_inventory` RELEASES the reservation rows it consumes, and
   * `reserve_inventory_for_order` treats "no unreleased reservation" as "reserve it now" — so
   * running settlement twice on the same order would take a second set of units off the shelf.
   * A closed cart proves settlement already ran to completion; stop there, and only make sure the
   * cart is closed (idempotent) before leaving.
   */
  if (stored?.completedAt) {
    await markCartCompleted(stored.id).catch(() => undefined);
    return oversold;
  }

  /*
   * Close the cart only when the holds we could fail on are already attached.
   *
   * `completed_at` is what stops a later retry from re-committing (see the guard above), so the
   * marker must never get ahead of the work: if attaching fails and we still mark the cart closed,
   * every retry short-circuits and the order never takes its units. The fallback reserve below
   * covers the same items anyway, so an attach failure is recoverable — marking the cart first was
   * not.
   */
  if (stored) {
    const attached = await attachInventoryHoldsToOrder(stored.attemptKey, orderId).then(
      () => true,
      (err: unknown) => {
        void reportAlert({ level: "error", title: "attaching checkout holds failed", detail: `order ${orderId}`, error: err });
        return false;
      }
    );
    if (attached) await markCartCompleted(stored.id).catch(() => undefined);
  }

  for (const hold of holds) {
    const reserved = await reserveInventoryForOrder(orderId, hold.item_id, hold.quantity).catch((err: unknown) => {
      void reportAlert({ level: "error", title: "inventory reservation failed", detail: `order ${orderId}`, error: err });
      return true; // don't block the order on an inventory hiccup
    });
    if (reserved) continue;

    // The unit sold out between checkout and payment. The money is real and the order stands — but
    // the shop must know before it tries to produce something it doesn't have.
    oversold.push(`${hold.item_id} × ${hold.quantity}`);
    await insertOrderEvent({
      orderId,
      type: "note",
      label: "Oversold: stock unavailable",
      description: "Payment cleared but the reserved unit was no longer in stock. Resolve with the customer before production.",
      source: "system",
      dedupeKey: `oversold:${hold.item_id}`,
      metadata: { item_id: hold.item_id, quantity: hold.quantity },
    }).catch(() => undefined);
    await reportAlert({
      level: "critical",
      title: "order paid for out-of-stock item",
      detail: `Order ${orderId} paid but item ${hold.item_id} × ${hold.quantity} could not be reserved.`,
      context: { orderId, itemId: hold.item_id, quantity: hold.quantity },
    });
  }

  await commitOrderInventory(orderId).catch((err) => {
    void reportAlert({ level: "error", title: "inventory commit failed", detail: `order ${orderId}`, error: err });
  });

  return oversold;
}

/* ── Multi-line support ─────────────────────────────────────────────────────
 * A cart may contain more than one artwork. The session's line items are the truth for money (one
 * line per artwork, because the checkout route creates one line per cart entry); the cart row
 * written at session creation is the structured description the webhook turns into order_items
 * (finish, slab, quantity, artwork snapshot). A session from before that table existed still
 * carries `metadata.cart`; a single-item session from before carts existed carries only the flat
 * fields, and both are still read.
 */
function buildLineItems(args: {
  md: Record<string, string>;
  cart: CheckoutCartLine[] | null;
  lineItem: Stripe.LineItem | null;
  quantity: number;
  finish: string;
  subFinish: string;
  slab: string;
  unitCents: number;
  title: string;
  artworkId: string | null;
  snapshot: ArtworkSnapshot | null;
}): PaidOrderItemPayload[] {
  const { md, cart, quantity, finish, subFinish, slab, unitCents, title, artworkId, snapshot } = args;

  const lines = cart && cart.length > 0 ? cart : parseCartMetadata(md.cart);
  if (!lines || lines.length === 0) {
    return [
      {
        line_no: 1,
        finish,
        sub_finish: subFinish,
        slab,
        quantity,
        unit_price_cents: unitCents,
        total_cents: unitCents * quantity,
        title,
        artwork_asset_id: artworkId,
        artwork: snapshot,
      },
    ];
  }

  return lines.map((entry, index) => {
    const lineTitle = entry.title ?? (entry.name ? entry.name : "Custom slab");
    const stockItemId = (entry as CartLine & { inventory_item_id?: string | null }).inventory_item_id ?? null;
    const rawSnapshot = entry.artwork_id === artworkId && snapshot ? snapshot : ((entry.artwork as ArtworkSnapshot | null) ?? null);
    /*
     * A ready-made line has no artwork asset. Its provenance is the `inventory_items` row it sold,
     * so the item id is stamped onto the stored snapshot — that is what lets the admin (and the
     * customer's receipt) name the exact piece that shipped instead of "Custom slab".
     */
    const lineSnapshot = stockItemId && rawSnapshot ? { ...rawSnapshot, id: stockItemId } : rawSnapshot;
    return {
      line_no: index + 1,
      finish: entry.finish,
      sub_finish: entry.sub_finish ?? "plain",
      slab: entry.slab,
      quantity: entry.quantity,
      unit_price_cents: entry.unit_price_cents,
      total_cents: entry.unit_price_cents * entry.quantity,
      title: lineTitle,
      artwork_asset_id: entry.artwork_id,
      // The per-line snapshot is written at session creation; the single-artwork case re-reads it
      // above so the newest name/collection is stored.
      artwork: lineSnapshot,
    };
  });
}

interface CartLine {
  artwork_id: string | null;
  name?: string | null;
  title?: string | null;
  collection?: string | null;
  finish: string;
  sub_finish?: string | null;
  slab: string;
  quantity: number;
  unit_price_cents: number;
  artwork?: unknown;
}

function parseCartMetadata(raw: string | undefined): CartLine[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const lines: CartLine[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      const quantity = clampInt(e.quantity, 1, 500, 1);
      const unit = Number(e.unit_price_cents);
      lines.push({
        artwork_id: typeof e.artwork_id === "string" ? e.artwork_id : null,
        name: typeof e.name === "string" ? e.name : null,
        title: typeof e.title === "string" ? e.title : null,
        collection: typeof e.collection === "string" ? e.collection : null,
        finish: typeof e.finish === "string" ? e.finish : "holo",
        sub_finish: typeof e.sub_finish === "string" ? e.sub_finish : "plain",
        slab: typeof e.slab === "string" ? e.slab : "standard",
        quantity,
        unit_price_cents: Number.isFinite(unit) && unit >= 0 ? Math.round(unit) : 0,
        artwork: (e.artwork as unknown) ?? null,
      });
    }
    return lines.length > 0 ? lines : null;
  } catch {
    return null;
  }
}

/* ── Failure / expiry paths ────────────────────────────────────────────────── */

/**
 * `payment_intent.payment_failed` and `checkout.session.async_payment_failed`.
 *
 * Orders only exist once paid, so most of these events have no order to act on — the customer must
 * still be told, and the owner must see it. Before, both were effectively dead code: the handlers
 * looked for an order that couldn't exist yet and quietly returned "ignored", so a declined card
 * left the customer staring at Stripe's error with nothing from us and the shop with only an alert.
 */
async function handlePaymentIntentFailed(paymentIntent: Stripe.PaymentIntent): Promise<WebhookOutcome> {
  const order = await findOrderByPaymentIntent(paymentIntent.id);
  if (!order) {
    // `receipt_email` is only populated when the merchant asked Stripe to send its own receipt,
    // which this shop does not — so for a session created here it is always null and the address
    // comes from the metadata the checkout stamped on the intent (only trusted for OUR intents).
    const ours = paymentIntent.metadata?.source === "forge";
    const email = paymentIntent.receipt_email ?? (ours ? paymentIntent.metadata?.email : null) ?? null;
    const reason = paymentIntent.last_payment_error?.message ?? "the payment was declined";
    await reportAlert({
      level: "warning",
      title: "payment failed (no order yet)",
      detail: `${paymentIntent.id}: ${reason}`,
      context: { paymentIntentId: paymentIntent.id, email, amount: paymentIntent.amount, currency: paymentIntent.currency },
    });
    if (email) {
      await sendPaymentFailedNotice({ to: email, reason, dedupeKey: `payment_failed_notice:${paymentIntent.id}` }).catch((err: unknown) => {
        console.error("[stripe] payment-failed notice could not be queued", err);
      });
      return { kind: "ignored", reason: `payment intent ${paymentIntent.id} failed before an order existed — customer notified` };
    }
    return { kind: "ignored", reason: `no order for payment intent ${paymentIntent.id} (payment failed before completion)` };
  }

  if (order.payment_status === "paid") {
    // A failed attempt on an already-paid order: record it, never downgrade the payment status.
    const ev = await insertOrderEvent({
      orderId: order.id,
      type: "payment_failed",
      label: "Payment attempt failed",
      description: paymentIntent.last_payment_error?.message ?? "A later payment attempt failed. The original payment stands.",
      source: "stripe",
      dedupeKey: `payment_attempt_failed:${paymentIntent.id}`,
    });
    return ev ? { kind: "payment_failed", orderId: order.id } : { kind: "duplicate", orderId: order.id };
  }

  const ev = await insertOrderEvent({
    orderId: order.id,
    type: "payment_failed",
    label: "Payment failed",
    description: "The payment could not be collected. Nothing has shipped.",
    source: "stripe",
    dedupeKey: `payment_failed:${paymentIntent.id}`,
  });
  await updateOrder(order.id, { payment_status: "failed" }).catch(() => undefined);
  return ev ? { kind: "payment_failed", orderId: order.id } : { kind: "duplicate", orderId: order.id };
}

async function handleSessionPaymentFailed(session: Stripe.Checkout.Session): Promise<WebhookOutcome> {
  const pi = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  const order = await findOrderBySessionId(session.id);
  if (!order) {
    const email = session.customer_details?.email ?? session.metadata?.email ?? null;
    await reportAlert({
      level: "warning",
      title: "async payment failed",
      detail: `Session ${session.id} failed to settle${pi ? ` (${pi})` : ""}.`,
      context: { sessionId: session.id, paymentIntentId: pi, email },
    });
    if (email) {
      await sendPaymentFailedNotice({
        to: email,
        reason: "the bank transfer or delayed payment method did not settle",
        dedupeKey: `payment_failed_notice:${session.id}`,
      }).catch((err: unknown) => {
        console.error("[stripe] payment-failed notice could not be queued", err);
      });
      return { kind: "ignored", reason: `async payment failed for session ${session.id} before an order existed — customer notified` };
    }
    return { kind: "ignored", reason: `async payment failed for session ${session.id} before an order existed` };
  }
  const ev = await insertOrderEvent({
    orderId: order.id,
    type: "payment_failed",
    label: "Payment failed",
    description: "The bank transfer or delayed payment method did not settle.",
    source: "stripe",
    dedupeKey: `payment_failed:${pi ?? session.id}`,
  });
  return ev ? { kind: "payment_failed", orderId: order.id } : { kind: "duplicate", orderId: order.id };
}

async function handleSessionExpired(session: Stripe.Checkout.Session): Promise<WebhookOutcome> {
  const order = await findOrderBySessionId(session.id);
  if (order) {
    // The order was created (so it was paid) — an expired reminder session changes nothing.
    return { kind: "duplicate", orderId: order.id };
  }
  // Release what the abandoned attempt was holding. Both the artwork claim and the stock holds are
  // keyed by the checkout ATTEMPT id, not by the Stripe session id — releasing by session id (as
  // this used to) matched nothing, so an abandoned checkout pinned its artwork and its units until
  // their TTLs ran out.
  const cartId = session.metadata?.cart_id;
  const stored = cartId ? await loadCartById(cartId).catch(() => null) : null;
  if (stored) {
    await releaseArtworkReservation(stored.attemptKey).catch(() => undefined);
    await releaseInventoryHoldsForSession(stored.attemptKey).catch(() => undefined);
  } else {
    await releaseArtworkReservation(session.id).catch(() => undefined);
  }
  const email = session.customer_details?.email ?? session.metadata?.email ?? null;
  await reportAlert({
    level: "info",
    title: "checkout expired",
    detail: `Session ${session.id} expired without payment.`,
    context: { sessionId: session.id, email, amount: session.amount_total },
  });
  /*
   * One short "your checkout expired" note, so someone who meant to buy and got pulled away is not
   * left wondering whether they were charged. It is keyed on the session, so Stripe's retries and
   * the periodic reconciliation sweep cannot send a second one.
   */
  if (email) {
    await sendCheckoutExpiredNotice({ to: email, dedupeKey: `checkout_expired_notice:${session.id}` }).catch((err: unknown) => {
      console.error("[stripe] checkout-expired notice could not be queued", err);
    });
    return { kind: "ignored", reason: `session ${session.id} expired without payment — customer notified` };
  }
  return { kind: "ignored", reason: `session ${session.id} expired without payment` };
}

async function handleRefunded(charge: Stripe.Charge): Promise<WebhookOutcome> {
  const byCharge = charge.id ? await findOrderByCharge(charge.id) : null;
  const order =
    byCharge ??
    (charge.payment_intent
      ? await findOrderByPaymentIntent(typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent.id)
      : null);
  if (!order) return { kind: "ignored", reason: `no order for charge ${charge.id}` };

  // `charge.amount_refunded` is CUMULATIVE, not the delta of this event. Applying it as a delta
  // would double-count the earlier partial refunds; recording the cumulative total is idempotent.
  const cumulative = Math.min(order.total_cents, charge.amount_refunded ?? 0);
  const delta = Math.max(0, cumulative - (order.refunded_cents ?? 0));
  // `recordRefundedAmount` takes the CUMULATIVE figure (the RPC is "greatest(refunded, cumulative)"),
  // never a delta — so this webhook, the manual refund and their replays converge on Stripe's number.
  const recorded = await recordRefundedAmount(order.id, cumulative);
  const partial = cumulative < order.total_cents;

  // Dedupe on the money, not on the event: the manual refund path records the same cumulative
  // total, so both routes collapse into one timeline entry and one email.
  const ev = await insertOrderEvent({
    orderId: order.id,
    type: "refunded",
    label: partial ? "Partial refund issued" : "Refund issued",
    description: `${partial ? "Partial" : "Full"} refund of ${formatRefund(charge.amount_refunded, charge.currency)} issued to the original payment method.`,
    source: "stripe",
    dedupeKey: `refund:${cumulative}`,
    metadata: {
      charge_id: charge.id,
      amount_refunded: charge.amount_refunded,
      cumulative_refunded_cents: cumulative,
      reason: charge.refunds?.data?.[0]?.reason ?? null,
    },
  });

  if (!ev) return { kind: "duplicate", orderId: order.id };

  /*
   * A FULL refund ends the order, so it has to be settled like a cancellation: cancel it, put the
   * units back on the shelf and tell the waitlist. Recording the money and walking away left a
   * fully refunded order sitting in production with its stock consumed for ever.
   */
  if (!partial) {
    await settleFullRefund(recorded ?? { ...order, refunded_cents: cumulative }, { admin: null, ipHash: null }, "stripe").catch((err: unknown) => {
      void reportAlert({ level: "error", title: "settling a fully refunded order failed", detail: `order ${order.id}`, error: err });
    });
  }

  return { kind: "refunded", orderId: order.id, amountCents: delta, cumulativeCents: cumulative, partial };
}

/** Order behind a Stripe object that names a charge and/or a payment intent. */
async function findOrderForChargeOrIntent(chargeId: string | null, paymentIntentId: string | null): Promise<OrderRow | null> {
  const byCharge = chargeId ? await findOrderByCharge(chargeId) : null;
  if (byCharge) return byCharge;
  return paymentIntentId ? findOrderByPaymentIntent(paymentIntentId) : null;
}

const idOf = (value: string | { id: string } | null | undefined): string | null =>
  typeof value === "string" ? value : value?.id ?? null;

/**
 * `charge.dispute.created` / `.updated` / `.closed`.
 *
 * A dispute means the cardholder's bank has pulled (or is about to pull) the money back. The order
 * is put on a review hold immediately so nothing is printed or shipped while the shop has to
 * respond inside Stripe's deadline, and the dispute's status is mirrored onto the order so the
 * admin can see where it stands. A `won` dispute does NOT lift the hold by itself — an owner still
 * decides what happens to the order.
 */
async function handleDispute(dispute: Stripe.Dispute, phase: "created" | "closed"): Promise<WebhookOutcome> {
  const order = await findOrderForChargeOrIntent(idOf(dispute.charge), idOf(dispute.payment_intent));
  const amount = formatRefund(dispute.amount, dispute.currency);
  if (!order) {
    await reportAlert({
      level: "critical",
      title: "dispute for a payment we cannot match to an order",
      detail: `Dispute ${dispute.id} (${dispute.status}) over ${amount}. Find it in the Stripe dashboard and resolve it by hand.`,
      context: { disputeId: dispute.id, charge: idOf(dispute.charge), paymentIntent: idOf(dispute.payment_intent), status: dispute.status },
    });
    return { kind: "ignored", reason: `no order for dispute ${dispute.id}` };
  }

  const firstSeen = order.disputed_at ?? new Date((dispute.created ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
  await updateOrder(order.id, {
    dispute_id: dispute.id,
    dispute_status: dispute.status,
    disputed_at: firstSeen,
  }).catch((err: unknown) => {
    void reportAlert({ level: "error", title: "could not record a dispute on an order", detail: `order ${order.id}`, error: err });
  });

  if (phase === "created") {
    await flagOrderForReview(order.id, `Cardholder dispute opened (${dispute.status}) over ${amount}. Respond in the Stripe dashboard before the deadline.`).catch(() => undefined);
    await insertOrderEvent({
      orderId: order.id,
      type: "dispute_opened",
      label: "Cardholder dispute opened",
      description: `${amount} is being disputed (${dispute.reason ?? "reason not given"}). The order is on hold until this is resolved in Stripe.`,
      source: "stripe",
      dedupeKey: `dispute_opened:${dispute.id}`,
      metadata: { dispute_id: dispute.id, status: dispute.status, reason: dispute.reason ?? null, amount: dispute.amount, currency: dispute.currency },
    }).catch(() => undefined);
    await reportAlert({
      level: "critical",
      title: "cardholder dispute opened",
      detail: `Order ${order.order_number}: ${amount} disputed (${dispute.status}).`,
      context: { orderId: order.id, disputeId: dispute.id, status: dispute.status, reason: dispute.reason ?? null },
    });
    return { kind: "dispute", orderId: order.id, status: dispute.status };
  }

  await insertOrderEvent({
    orderId: order.id,
    type: "dispute_updated",
    label: `Dispute ${dispute.status.replace(/_/g, " ")}`,
    description: `Stripe reports the dispute as ${dispute.status.replace(/_/g, " ")}.`,
    source: "stripe",
    dedupeKey: `dispute_status:${dispute.id}:${dispute.status}`,
    metadata: { dispute_id: dispute.id, status: dispute.status },
  }).catch(() => undefined);
  if (dispute.status === "lost") {
    await reportAlert({
      level: "critical",
      title: "dispute lost — the money is gone",
      detail: `Order ${order.order_number}: the ${amount} dispute was decided in the cardholder's favour. Decide whether to cancel and restock.`,
      context: { orderId: order.id, disputeId: dispute.id },
    });
  }
  return { kind: "dispute", orderId: order.id, status: dispute.status };
}

/**
 * `refund.failed` — Stripe could not send the money back (expired card, a disputed charge, a closed
 * account). The customer has NOT been refunded, so the order is marked, the owner is paged and the
 * customer is told rather than being left with our earlier "Refund issued" email as the last word.
 */
async function handleRefundFailed(refund: Stripe.Refund): Promise<WebhookOutcome> {
  const order = await findOrderForChargeOrIntent(idOf(refund.charge), idOf(refund.payment_intent));
  const reason = refund.failure_reason ?? "unknown";
  if (!order) {
    await reportAlert({
      level: "critical",
      title: "refund failed for a payment we cannot match to an order",
      detail: `Refund ${refund.id} (${formatRefund(refund.amount, refund.currency)}) failed: ${reason}.`,
      context: { refundId: refund.id, charge: idOf(refund.charge), paymentIntent: idOf(refund.payment_intent), reason },
    });
    return { kind: "ignored", reason: `no order for failed refund ${refund.id}` };
  }

  await updateOrder(order.id, { refund_failed_at: new Date().toISOString(), refund_failure_reason: reason }).catch((err: unknown) => {
    void reportAlert({ level: "error", title: "could not record a failed refund on an order", detail: `order ${order.id}`, error: err });
  });
  const ev = await insertOrderEvent({
    orderId: order.id,
    type: "refund_failed",
    label: "Refund failed",
    description: `Stripe could not return ${formatRefund(refund.amount, refund.currency)}: ${reason.replace(/_/g, " ")}. The customer has NOT been refunded.`,
    source: "stripe",
    dedupeKey: `refund_failed:${refund.id}`,
    metadata: { refund_id: refund.id, amount: refund.amount, currency: refund.currency, failure_reason: reason },
  });
  await reportAlert({
    level: "critical",
    title: "refund failed — the customer was not repaid",
    detail: `Order ${order.order_number}: ${formatRefund(refund.amount, refund.currency)} could not be refunded (${reason}).`,
    context: { orderId: order.id, refundId: refund.id, reason },
  });
  return ev ? { kind: "refund_failed", orderId: order.id, refundId: refund.id, amountCents: refund.amount, reason } : { kind: "duplicate", orderId: order.id };
}

/**
 * `refund.updated` — the only signal that a pending refund finally succeeded. The charge is re-read
 * and the normal refund path runs on it, which is idempotent: if `charge.refunded` (or the manual
 * refund that created it) already recorded this money, nothing is written or emailed twice.
 */
async function handleRefundUpdated(refund: Stripe.Refund): Promise<WebhookOutcome> {
  if (refund.status !== "succeeded") {
    return { kind: "ignored", reason: `refund ${refund.id} is ${refund.status}` };
  }
  const chargeId = idOf(refund.charge);
  if (!chargeId) return { kind: "ignored", reason: `refund ${refund.id} has no charge` };
  const charge = await getStripe().charges.retrieve(chargeId);
  return handleRefunded(charge);
}

/* ── helpers ───────────────────────────────────────────────────────────────── */

/**
 * The phone number the order (and therefore the shipping label) gets.
 *
 * Three sources, in order of authority:
 *   1. `customer_details.phone` — the number Stripe collected on its own page for THIS session. The
 *      buyer confirmed it there seconds before paying, so it wins.
 *   2. the cart row — the number they typed on our form. Persisted at session creation, so it
 *      survives a checkout where Stripe's phone field was left empty (and predates the field being
 *      enabled again).
 *   3. the Stripe Customer we wrote at session creation. This is the value the old code stored and
 *      never read; `metadata.phone` covers sessions created before the cart column existed.
 *
 * Only when all of those are empty is the customer record fetched — one extra API call on the rare
 * order that would otherwise ship with no phone at all. A failure there must never block the order:
 * the money is real.
 */
async function resolveOrderPhone(
  session: Stripe.Checkout.Session,
  cartPhone: string | null,
  metadataPhone: string | null
): Promise<string | null> {
  const fromSession = session.customer_details?.phone?.trim();
  if (fromSession) return fromSession;
  const fromCart = cartPhone?.trim();
  if (fromCart) return fromCart;
  const fromMetadata = metadataPhone?.trim();
  if (fromMetadata) return fromMetadata;

  const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id ?? null;
  if (!customerId) return null;
  try {
    const customer = await getStripe().customers.retrieve(customerId);
    if (!customer.deleted && customer.phone?.trim()) return customer.phone.trim();
  } catch (err) {
    console.warn(`[stripe] could not read the phone from customer ${customerId}`, err);
  }
  return null;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function formatRefund(cents: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: (currency || "usd").toUpperCase() }).format((cents || 0) / 100);
}

function prependNote(existing: string | null, line: string): string {
  return existing ? `${line}\n${existing}` : line;
}

/** Loads what the post-webhook email needs (confirmation + internal notification). */
export async function loadOrderForEmails(orderId: string) {
  return getOrderWithRelations(orderId);
}
