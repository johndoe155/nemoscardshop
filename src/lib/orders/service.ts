import "server-only";
import type { AdminRow, OrderRow, OrderStatus } from "@/lib/db/database.types";
import {
  appendOrderNote,
  flagOrderForReview,
  getOrderRow,
  getOrderWithRelations,
  insertOrderEvent,
  listOrderItems,
  recordRefundedAmount,
  refundableRemaining,
  releaseOrderInventory,
  updateOrder,
} from "@/lib/db/orders";
import { getSettingsForCopy } from "@/lib/db/settings";
import { writeAudit } from "@/lib/db/audit";
import { availableUnits, getInventoryItem, listItemsForOrder } from "@/lib/db/inventory";
import { announceRestock } from "@/lib/waitlist";
import { ApiError } from "@/lib/api/http";
import { carrierLabel, trackingUrlFor } from "@/lib/shipping/carriers";
import { buyCheapestLabel, isShippoConfigured, mapTrackUpdate, registerTrack, ShippingError, type LabelResult, type MappedTrackEvent, type ShippoTrack } from "@/lib/shipping/shippo";
import { refundForCancellation, refundOrder } from "@/lib/payments/refunds";
import type { RefundResult } from "@/lib/payments/refunds";
import {
  sendOrderCancelledEmail,
  sendOrderDeliveredEmail,
  sendOrderShippedEmail,
  sendOrderStageEmail,
  sendRefundEmail,
  sendShippingExceptionEmail,
} from "@/lib/email/send";
import { canTransition, explainTransition, isTerminal, label as statusLabel, nextStatuses } from "@/lib/orders/machine";
import { ORDER_STATUSES } from "@/lib/validators";
import { reportAlert } from "@/lib/observability";

/**
 * Order lifecycle operations shared by the admin API and the carrier webhook. Every mutation:
 *   1. writes the `orders` row,
 *   2. appends an `order_events` row (idempotent via dedupe key),
 *   3. sends the matching transactional email,
 *   4. leaves an audit entry when an admin did it.
 *
 * Transitions are validated against `orders/machine.ts` (mirrored by a DB trigger), so a status can
 * never move backwards and a terminal order can never be re-opened. Dedupe keys are STATE-derived
 * (`status:shipped`) rather than timestamped: a timestamp in the key made every retry a brand-new
 * event, which is how duplicate shipments emails were sent. The same is true of refunds — one
 * cumulative key per refunded amount, shared with the `charge.refunded` webhook.
 */

export interface Actor {
  admin: AdminRow | null;
  ipHash: string | null;
}

/** Statuses that mean "we are making or sending this", which a held order must not reach. */
const PRODUCTION_STATUSES: OrderStatus[] = ["in_production", "shipped", "delivered"];

export async function changeOrderStatus(order: OrderRow, next: OrderStatus, actor: Actor, note?: string | null): Promise<{ order: OrderRow; changed: boolean }> {
  if (!(ORDER_STATUSES as readonly string[]).includes(next)) throw new ApiError(400, "Unknown order status");
  if (order.status === next) return { order, changed: false };

  if (!canTransition(order.status, next)) {
    throw new ApiError(409, explainTransition(order.status, next), "invalid_transition");
  }

  // An order flagged for review (amount mismatch, paid for stock we could not reserve) used to be
  // annotatable and then perfectly movable: nothing in the status machine read the note, so it
  // flowed into production like any other order. The flag is the gate, and an owner clears it.
  if (order.review_required && PRODUCTION_STATUSES.includes(next)) {
    throw new ApiError(
      409,
      `This order is on hold for review${order.review_reason ? `: ${order.review_reason}` : ""}. An owner must clear the hold before it goes into production.`,
      "review_required"
    );
  }

  // Cancelling a paid order returns the money in the same operation. If Stripe refuses, the
  // cancellation is refused too — an order must never read "cancelled" while the customer's money
  // is still with us (that mismatch is invisible in the UI and impossible to reconcile later).
  if (next === "cancelled") {
    return cancelOrder(order, actor, note ?? null);
  }

  const now = new Date().toISOString();
  const patch: Partial<OrderRow> = { status: next };
  if (next === "shipped" && !order.shipped_at) patch.shipped_at = now;
  if (next === "delivered" && !order.delivered_at) patch.delivered_at = now;

  const updated = await updateOrder(order.id, patch);
  const ev = await insertOrderEvent({
    orderId: order.id,
    type: next,
    label: statusLabel(next),
    description: note?.trim() ? note.trim() : defaultStatusDescription(next),
    source: actor.admin ? "admin" : "system",
    actorAdminId: actor.admin?.id ?? null,
    dedupeKey: `status:${next}`,
  });

  await writeAudit({
    actor: actor.admin,
    action: `order.status.${next}`,
    entityType: "order",
    entityId: order.id,
    entityLabel: order.order_number,
    before: { status: order.status },
    after: { status: next, note: note ?? null },
    ipHash: actor.ipHash,
  });

  if (ev) {
    const full = await getOrderWithRelations(order.id);
    if (full) await emailForStatusChange(full, next, note);
  }

  return { order: updated, changed: true };
}

/* ── Review holds ───────────────────────────────────────────────────────────── */

/**
 * Owner-only: lifts a review hold once the mismatch or stock problem has been dealt with.
 *
 * The reason is kept on the timeline (who cleared it and why) — the flag itself goes back to false
 * so production is unblocked.
 */
export async function clearOrderReview(order: OrderRow, actor: Actor, note: string | null): Promise<{ order: OrderRow; changed: boolean }> {
  if (!order.review_required) return { order, changed: false };
  const updated = await updateOrder(order.id, { review_required: false, review_reason: null });
  await insertOrderEvent({
    orderId: order.id,
    type: "note",
    label: "Review hold cleared",
    description: note?.trim() ? note.trim() : "Cleared by the shop.",
    source: actor.admin ? "admin" : "system",
    actorAdminId: actor.admin?.id ?? null,
    dedupeKey: `review_cleared:${order.updated_at}`,
    metadata: { previous_reason: order.review_reason },
  });
  await writeAudit({
    actor: actor.admin,
    action: "order.review.cleared",
    entityType: "order",
    entityId: order.id,
    entityLabel: order.order_number,
    before: { review_required: true, review_reason: order.review_reason },
    after: { review_required: false, note: note ?? null },
    ipHash: actor.ipHash,
  });
  return { order: updated, changed: true };
}

/* ── Cancellation (always refund-aware) ─────────────────────────────────────── */

export async function cancelOrder(order: OrderRow, actor: Actor, note: string | null): Promise<{ order: OrderRow; changed: boolean }> {
  if (order.status === "cancelled") return { order, changed: false };
  if (!canTransition(order.status, "cancelled")) throw new ApiError(409, explainTransition(order.status, "cancelled"), "invalid_transition");
  if (order.status === "delivered") throw new ApiError(409, "A delivered order can't be cancelled. Refund it instead.", "invalid_transition");

  const reason = note?.trim() || "Cancelled by the shop";

  let refund: RefundResult | null = null;
  if (refundableRemaining(order) > 0) {
    refund = await refundForCancellation(order, reason);
  }

  // Persist the CUMULATIVE refunded figure Stripe reports. The stored value is what the event, the
  // audit row and the receipt quote: the RPC clamps it to the order total, so a Stripe figure above
  // that (a refund recorded on a different charge, a replay with a stale amount) can never make us
  // tell the customer they got more back than they paid.
  const recorded = refund ? await recordRefundedAmount(order.id, refund.chargeRefundedCents) : null;

  const updated = await updateOrder(order.id, { status: "cancelled" });
  const refundedCents = recorded?.refunded_cents ?? (refund ? refund.chargeRefundedCents : order.refunded_cents);

  // Put the units back. A cancelled order used to leave its stock consumed for ever (the only code
  // that released inventory was an exported helper nothing called), so every cancellation quietly
  // shrank the catalog. `release_order_inventory` restores real stock for holds that were committed
  // to a paid order and merely frees the reservation for any that were not.
  //
  // Availability is sampled BEFORE the release so a piece that was sold out and has people waiting
  // on it can be announced afterwards — the waitlist was promised "we'll tell you the moment it's
  // back", and until now only an owner nudging the stock counter in the admin ever triggered that.
  const heldItems = await listItemsForOrder(order.id).catch(() => [] as { item_id: string; quantity: number }[]);
  const availableBefore = new Map<string, number>();
  for (const item of heldItems) {
    const row = await getInventoryItem(item.item_id).catch(() => null);
    if (row) availableBefore.set(item.item_id, await availableUnits(row).catch(() => 0));
  }

  await releaseOrderInventory(order.id).catch((err: unknown) => {
    void reportAlert({ level: "error", title: "releasing stock for a cancelled order failed", detail: `order ${order.id}`, error: err });
  });

  await announceRestockForItems(heldItems, availableBefore).catch((err: unknown) => {
    void reportAlert({ level: "error", title: "restock announcement after a cancellation failed", detail: `order ${order.id}`, error: err });
  });

  const ev = await insertOrderEvent({
    orderId: order.id,
    type: "cancelled",
    label: "Order cancelled",
    description: refund ? `${reason} • $${(refund.amountCents / 100).toFixed(2)} refunded` : reason,
    source: actor.admin ? "admin" : "system",
    actorAdminId: actor.admin?.id ?? null,
    dedupeKey: "status:cancelled",
    metadata: refund ? { refund_id: refund.id, amount_cents: refund.amountCents, refunded_cents: refundedCents } : null,
  });

  await writeAudit({
    actor: actor.admin,
    action: "order.cancelled",
    entityType: "order",
    entityId: order.id,
    entityLabel: order.order_number,
    before: { status: order.status, refunded_cents: order.refunded_cents },
    after: { status: "cancelled", refunded_cents: refundedCents, note: note ?? null },
    ipHash: actor.ipHash,
  });

  if (ev) {
    const full = await getOrderWithRelations(order.id);
    if (full) {
      await sendOrderCancelledEmail(full, await getSettingsForCopy(), note);
      // The refund email is separate when money actually moved, so the customer has the figure.
      if (refund) await sendRefundEmail(full, await getSettingsForCopy(), refund.amountCents);
    }
  }

  return { order: updated, changed: true };
}

/**
 * Tells the waitlist about pieces a cancellation put back on the shelf.
 *
 * Only a "was sold out, is now buyable" transition announces: a piece that was already available
 * has nobody waiting for it, and the sweep is keyed on the last sell-out, so a second announcement
 * inside the same sell-out window would be a duplicate anyway. A failure here must never fail the
 * cancellation — the stock is already back, and the next sweep can pick the announcement up.
 */
async function announceRestockForItems(items: { item_id: string; quantity: number }[], availableBefore: Map<string, number>): Promise<void> {
  for (const item of items) {
    if ((availableBefore.get(item.item_id) ?? 0) > 0) continue;
    const row = await getInventoryItem(item.item_id).catch(() => null);
    if (!row || !row.published) continue;
    const available = await availableUnits(row).catch(() => 0);
    if (available <= 0) continue;
    await announceRestock({ id: row.id, title: row.title, slug: row.slug }).catch((err: unknown) => {
      void reportAlert({ level: "error", title: "restock announcement failed", detail: `${row.sku} • ${row.title}`, error: err });
    });
  }
}

/**
 * Settles an order whose payment has been refunded IN FULL.
 *
 * A full refund ends the order, but until now it only moved money: the order stayed in production
 * (or "shipped"), its stock stayed consumed, and nobody on the waitlist heard that a piece was
 * available again. This does what a cancellation does — cancel, release the stock, announce the
 * restock — and falls back to a review hold for the one status the state machine will not let us
 * cancel from: `delivered`, where the parcel is already in the customer's hands and a human has to
 * decide what happens to the goods.
 *
 * Safe to call twice: an already-cancelled order is left alone.
 */
export async function settleFullRefund(order: OrderRow, actor: Actor, source: "stripe" | "admin"): Promise<{ cancelled: boolean; flagged: boolean }> {
  if (order.status === "cancelled") return { cancelled: false, flagged: false };

  if (!canTransition(order.status, "cancelled")) {
    const reason = "Fully refunded after delivery. Confirm the return and decide whether to restock the items.";
    await flagOrderForReview(order.id, reason);
    await insertOrderEvent({
      orderId: order.id,
      type: "note",
      label: "Fully refunded after delivery",
      description: reason,
      source: source === "stripe" ? "stripe" : "system",
      dedupeKey: `full_refund_review:${order.refunded_cents}`,
      metadata: { refunded_cents: order.refunded_cents, total_cents: order.total_cents },
    });
    await reportAlert({
      level: "warning",
      title: "fully refunded order could not be cancelled automatically",
      detail: `Order ${order.order_number} is ${order.status} and has been refunded in full.`,
      context: { orderId: order.id, status: order.status, refundedCents: order.refunded_cents },
    });
    return { cancelled: false, flagged: true };
  }

  await cancelOrder(order, actor, source === "stripe" ? "Full refund issued by Stripe" : "Full refund issued from the admin");
  return { cancelled: true, flagged: false };
}

function defaultStatusDescription(next: OrderStatus): string {
  switch (next) {
    case "received":
      return "Order received and queued.";
    case "in_design":
      return "Artwork pulled into the studio for colour correction and print proof.";
    case "in_production":
      return "Printing, foiling and sealing.";
    case "shipped":
      return "Handed to the carrier.";
    case "delivered":
      return "Delivered.";
    case "cancelled":
      return "Cancelled by the shop.";
  }
}

async function emailForStatusChange(order: NonNullable<Awaited<ReturnType<typeof getOrderWithRelations>>>, next: OrderStatus, note: string | null | undefined): Promise<void> {
  const settings = await getSettingsForCopy();
  switch (next) {
    case "in_design":
    case "in_production":
      await sendOrderStageEmail(next, order, order.items, settings);
      break;
    case "shipped":
      await sendOrderShippedEmail(order, order.items, settings);
      break;
    case "delivered":
      await sendOrderDeliveredEmail(order, order.items, settings);
      break;
    case "cancelled":
      await sendOrderCancelledEmail(order, settings, note);
      break;
    default:
      break;
  }
}

/* ── Tracking ───────────────────────────────────────────────────────────────── */

export interface TrackingInput {
  carrier: string;
  trackingNumber: string;
  trackingUrl?: string | null;
  note?: string | null;
}

/**
 * Records a carrier + tracking number for an order.
 *
 * Shipping is a STATE TRANSITION, not a column write: `received → in_design → in_production →
 * shipped` is the only path to "shipped", and the database trigger enforces exactly that. This used
 * to write `status: "shipped"` alongside the tracking number, which the trigger rejected for any
 * order that had not reached production — a 500 that arrived AFTER a Shippo label had been paid for.
 *
 * So:
 *   • an order that is not in production yet is refused with an explanation (nothing is written);
 *   • an order in production gets its tracking columns, then moves to `shipped` through
 *     `changeOrderStatus`, which validates the machine, writes the timeline event, audits and sends
 *     the one shipment email;
 *   • an order already with the carrier (a corrected number, a carrier re-sync) only gets the new
 *     tracking and a timeline entry — never a second shipment email.
 */
export async function setTracking(order: OrderRow, input: TrackingInput, actor: Actor): Promise<{ order: OrderRow }> {
  const carrier = input.carrier.trim().toLowerCase();
  const trackingNumber = input.trackingNumber.trim();
  const url = trackingUrlFor(carrier, trackingNumber, input.trackingUrl ?? null);
  const readyToShip = order.status === "in_production";
  const alreadyShipped = order.status === "shipped" || order.status === "delivered";

  if (!readyToShip && !alreadyShipped) {
    if (order.status === "cancelled") throw new ApiError(409, "Cancelled orders can't be shipped.", "invalid_transition");
    throw new ApiError(
      409,
      `This order is still ${statusLabel(order.status).toLowerCase()}. Move it to In production before adding tracking, since the order timeline only allows shipping from production.`,
      "not_ready_to_ship"
    );
  }
  // Tracking is a way around the status machine, and therefore around a review hold.
  if (order.review_required && !alreadyShipped) {
    throw new ApiError(409, "This order is on hold for review. Clear the hold before shipping it.", "review_required");
  }

  const description = `Shipped via ${carrierLabel(carrier)} • ${trackingNumber}${input.note ? ` • ${input.note}` : ""}`;
  const withTracking = await updateOrder(order.id, {
    shipping_carrier: carrier,
    tracking_number: trackingNumber,
    tracking_url: url,
  });

  let finalOrder = withTracking;
  if (readyToShip) {
    const result = await changeOrderStatus(withTracking, "shipped", actor, description);
    finalOrder = result.order;
  } else {
    await insertOrderEvent({
      orderId: order.id,
      type: "shipped",
      label: "Tracking updated",
      description,
      source: actor.admin ? "admin" : "system",
      actorAdminId: actor.admin?.id ?? null,
      dedupeKey: `tracking:${carrier}:${trackingNumber}`,
    });
  }

  await writeAudit({
    actor: actor.admin,
    action: "order.tracking.set",
    entityType: "order",
    entityId: order.id,
    entityLabel: order.order_number,
    before: { tracking_number: order.tracking_number, carrier: order.shipping_carrier, status: order.status },
    after: { tracking_number: trackingNumber, carrier, status: finalOrder.status },
    ipHash: actor.ipHash,
  });

  // Best effort: let Shippo watch a non-Shippo label so carrier scans still reach the timeline.
  if (isShippoConfigured()) {
    registerTrack(carrier, trackingNumber).catch((err) => console.warn("[shipping] registerTrack failed", err));
  }

  return { order: finalOrder };
}

/**
 * One-click label purchase: creates the Shippo shipment, buys the cheapest SUITABLE rate, stores
 * the label URL/tracking, records tracking.
 *
 * Guards: an order that already has a purchased label is refused (double-clicking "Buy label" used
 * to buy a second label and charge the shop twice), the label URL is persisted so the admin can
 * reprint instead of re-buying, and the order must be in production before a cent is spent.
 */
export async function purchaseLabel(order: OrderRow, actor: Actor, carrierPreference?: string | null): Promise<{ order: OrderRow; label: LabelResult }> {
  if (order.label_url || order.shippo_transaction_id) {
    throw new ApiError(409, "A label has already been bought for this order. Void it in Shippo before buying another.", "label_exists");
  }
  if (order.status === "cancelled") throw new ApiError(409, "Cancelled orders can't be shipped.", "invalid_transition");
  // Checked BEFORE any money moves. A label is only bought for a parcel that is ready to hand over,
  // and the tracking number can only be attached from `in_production` — buying first and failing
  // afterwards left the shop with a paid label, no tracking and a 409 on every retry.
  if (order.status !== "in_production") {
    throw new ApiError(
      409,
      `This order is ${statusLabel(order.status).toLowerCase()}. Move it to In production before buying a label.`,
      "not_ready_to_ship"
    );
  }
  if (order.review_required) throw new ApiError(409, "This order is on hold for review. Clear the hold before buying a label.", "review_required");
  if (!(order.ship_to as { line1?: string } | null)?.line1) {
    throw new ApiError(409, "This order has no shipping address on file. Collect one before buying a label.", "missing_address");
  }

  // The customs declaration needs to know how many pieces are in the parcel.
  const items = await listOrderItems(order.id);
  const itemCount = items.reduce((sum, item) => sum + (item.quantity ?? 1), 0) || 1;

  // An order that is too large to label automatically (10+ parcels) raises a 409 ShippingError;
  // let that reach the admin as a 409 instead of a generic "shipping failed".
  const label = await buyCheapestLabel(order, carrierPreference ?? null, { itemCount }).catch((err: unknown) => {
    if (err instanceof ShippingError && err.status === 409) throw new ApiError(409, err.message, "too_many_parcels");
    throw err;
  });
  const updated = await updateOrder(order.id, {
    label_url: label.labelUrl,
    label_cents: label.amountCents,
    label_purchased_at: new Date().toISOString(),
    shippo_transaction_id: label.transactionId,
    // Persisted so the admin rate preview can reuse this shipment instead of creating a new one on
    // every glance (Shippo charges nothing for it, but it litters the account and slows the page).
    shippo_shipment_id: label.shipmentId,
  });

  const { order: tracked } = await setTracking(updated, { carrier: label.carrier, trackingNumber: label.trackingNumber, trackingUrl: label.trackingUrl }, actor);

  await writeAudit({
    actor: actor.admin,
    action: "order.label.purchased",
    entityType: "order",
    entityId: order.id,
    entityLabel: order.order_number,
    after: {
      carrier: label.carrier,
      tracking_number: label.trackingNumber,
      amount_cents: label.amountCents,
      currency: label.currency,
      transaction: label.transactionId,
      label_url: label.labelUrl,
      shipment_id: label.shipmentId,
      // How the order was actually packed. The customs declaration and the parcel weight are both
      // derived from this, so it is the record of what we told the carrier and the border.
      parcel_count: label.parcelCount,
      total_weight_lb: label.totalWeightLb,
      item_count: itemCount,
      // Recorded, not just logged: if the parcel is later returned, this is the evidence that the
      // address Shippo doubted was the address the customer gave us.
      address_warnings: label.addressWarnings,
    },
    ipHash: actor.ipHash,
  });
  if (label.addressWarnings.length > 0) {
    await reportAlert({
      level: "warning",
      title: "label bought for an address Shippo flagged",
      detail: label.addressWarnings.join(" · "),
      context: { order_number: order.order_number, carrier: label.carrier, tracking: label.trackingNumber },
    });
  }
  return { order: tracked, label };
}

/* ── Refunds ────────────────────────────────────────────────────────────────── */

/**
 * Manual refund from the admin.
 *
 * The local `refunded_cents` is set from Stripe's CUMULATIVE figure (never incremented locally),
 * and the timeline key is `refund:<cumulative>` — the same key the `charge.refunded` webhook uses,
 * so the webhook that follows a manual refund is recognised as already-recorded instead of
 * producing a second event, a second email and a second audit row.
 */
export async function refundOrderAndRecord(
  order: OrderRow,
  input: { amountCents?: number; reason?: "requested_by_customer" | "duplicate" | "fraudulent" | "abandoned"; note?: string },
  actor: Actor
): Promise<{ refund: RefundResult; order: OrderRow }> {
  const stripeReason = input.reason === "requested_by_customer" ? "requested_by_customer" : input.reason === "duplicate" ? "duplicate" : input.reason === "fraudulent" ? "fraudulent" : undefined;
  const refund = await refundOrder(order, { amountCents: input.amountCents, reason: stripeReason, note: input.note });

  const recorded = (await recordRefundedAmount(order.id, refund.chargeRefundedCents)) ?? order;
  const fullyRefunded = refundableRemaining(recorded) <= 0;
  const updated = await updateOrder(order.id, { payment_status: fullyRefunded ? "refunded" : "partially_refunded" });

  await insertOrderEvent({
    orderId: order.id,
    type: "refunded",
    label: fullyRefunded ? "Refund issued" : "Partial refund issued",
    description: `${fullyRefunded ? "Full" : "Partial"} refund of $${(refund.amountCents / 100).toFixed(2)} issued from the admin${input.note ? ` • ${input.note}` : ""}`,
    source: actor.admin ? "admin" : "system",
    actorAdminId: actor.admin?.id ?? null,
    dedupeKey: refund.dedupeKey,
    metadata: { refund_id: refund.id, amount_cents: refund.amountCents, refunded_cents: refund.chargeRefundedCents, reason: input.reason ?? null },
  });
  await writeAudit({
    actor: actor.admin,
    action: "order.refund",
    entityType: "refund",
    entityId: refund.id,
    entityLabel: order.order_number,
    before: { payment_status: order.payment_status, refunded_cents: order.refunded_cents },
    after: { amount_cents: refund.amountCents, refunded_cents: refund.chargeRefundedCents, reason: input.reason ?? null, note: input.note ?? null },
    ipHash: actor.ipHash,
  });
  await sendRefundEmail(updated, await getSettingsForCopy(), refund.amountCents);

  // A full refund ends the order: cancel it, put the stock back and tell the waitlist. Without this
  // the order sat in production with its units consumed for ever.
  let settled = updated;
  if (fullyRefunded) {
    const outcome = await settleFullRefund(updated, actor, "admin").catch((err: unknown) => {
      void reportAlert({ level: "error", title: "settling a fully refunded order failed", detail: `order ${updated.id}`, error: err });
      return { cancelled: false, flagged: false };
    });
    if (outcome.cancelled) settled = (await getOrderRow(updated.id).catch(() => null)) ?? updated;
  }
  return { refund, order: settled };
}

/* ── Carrier webhooks ───────────────────────────────────────────────────────── */

/** Applies a normalised carrier scan to an order: timeline event + status roll-forward + email. */
export async function applyCarrierEvent(order: OrderRow, track: ShippoTrack): Promise<{ applied: boolean; mapped: MappedTrackEvent | null }> {
  const mapped = mapTrackUpdate(track, order.shipping_carrier ?? "carrier");
  if (!mapped) return { applied: false, mapped: null };

  const ev = await insertOrderEvent({
    orderId: order.id,
    type: mapped.type,
    label: mapped.label,
    description: mapped.description,
    source: "carrier",
    carrierStatus: track.tracking_status?.status ?? null,
    dedupeKey: mapped.dedupeKey,
    metadata: { carrier: track.carrier ?? null, tracking_number: track.tracking_number ?? null, location: track.tracking_status?.location ?? null },
    occurredAt: mapped.occurredAt,
  });
  if (!ev) return { applied: false, mapped };

  if (mapped.terminal === "delivered" && order.status !== "delivered" && order.status !== "cancelled") {
    /*
     * The state machine (and the trigger that mirrors it) only allows `shipped → delivered`. A scan
     * that arrives for an order still in `received`/`in_design`/`in_production` means the tracking
     * number does not belong to a parcel we have handed over — forcing the status made the database
     * reject the whole webhook with a check violation, so the timeline entry rolled back and Shippo
     * kept retrying a delivery that could never be recorded. The event is kept, the status is not
     * moved, and the mismatch is reported.
     */
    if (canTransition(order.status, "delivered")) {
      await updateOrder(order.id, { status: "delivered", delivered_at: mapped.occurredAt });
      const full = await getOrderWithRelations(order.id);
      if (full) await sendOrderDeliveredEmail(full, full.items, await getSettingsForCopy());
    } else {
      await reportAlert({
        level: "warning",
        title: "carrier reported delivery for an order that was never shipped",
        detail: `Order ${order.order_number} is ${order.status}; tracking ${track.tracking_number ?? "unknown"} reported DELIVERED. Check that the tracking number belongs to this order.`,
        context: { orderId: order.id, status: order.status, trackingNumber: track.tracking_number ?? null },
      });
    }
  } else if (mapped.terminal === "exception") {
    const full = await getOrderWithRelations(order.id);
    if (full) await sendShippingExceptionEmail(full, full.items, await getSettingsForCopy(), track.tracking_status?.status_details ?? mapped.description);
  }
  return { applied: true, mapped };
}

/** Idempotent twin of `applyCarrierEvent` for a delivery scan that arrives without tracking info. */
export async function markDeliveredByCarrier(order: OrderRow, when: string, source: string): Promise<void> {
  if (order.status === "delivered" || order.status === "cancelled") return;
  // Same guard as `applyCarrierEvent`: only `shipped` may become `delivered`.
  if (!canTransition(order.status, "delivered")) {
    await reportAlert({
      level: "warning",
      title: "delivery reported for an order that was never shipped",
      detail: `Order ${order.order_number} is ${order.status}; ${source} reported it delivered.`,
      context: { orderId: order.id, status: order.status, source },
    });
    return;
  }
  await updateOrder(order.id, { status: "delivered", delivered_at: when });
  await insertOrderEvent({
    orderId: order.id,
    type: "delivered",
    label: "Delivered",
    description: `Marked delivered by ${source}.`,
    source: "carrier",
    dedupeKey: "status:delivered",
  });
  const full = await getOrderWithRelations(order.id);
  if (full) await sendOrderDeliveredEmail(full, full.items, await getSettingsForCopy());
}

/* ── Notes ──────────────────────────────────────────────────────────────────── */

export async function addNote(order: OrderRow, admin: AdminRow, note: string, ipHash: string | null): Promise<OrderRow> {
  const updated = await appendOrderNote(order.id, admin, note);
  await insertOrderEvent({
    orderId: order.id,
    type: "note",
    label: "Internal note",
    description: note.trim(),
    source: "admin",
    actorAdminId: admin.id,
    // Notes are genuinely distinct even when written twice; key on the note body + minute so an
    // accidental double-submit collapses but two deliberate notes both land.
    dedupeKey: `note:${admin.id}:${note.trim().slice(0, 40)}:${new Date().toISOString().slice(0, 16)}`,
  });
  await writeAudit({ actor: admin, action: "order.note", entityType: "order", entityId: order.id, entityLabel: order.order_number, after: { note }, ipHash });
  return updated;
}

/* ── Payment failure / abandonment ──────────────────────────────────────────── */

export { nextStatuses, isTerminal, canTransition };
