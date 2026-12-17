import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Order lifecycle rules, exercised at the service layer with the database and every integration
 * replaced by a recorder. These are the rules whose violation is expensive and silent:
 *
 *   • F-05 — shipping is a state transition. Tracking used to be written together with
 *     `status: "shipped"`, which the database trigger rejected for any order that had not reached
 *     production — a 500 that arrived AFTER a Shippo label had been paid for.
 *   • a label must not be bought for an order that is not ready (money first, 409 later).
 *   • cancelling a paid order must not succeed if the refund fails.
 *   • a carrier "delivered" scan for an order that was never shipped must not force the status.
 */

const mocks = vi.hoisted(() => ({
  updateOrder: vi.fn(),
  insertOrderEvent: vi.fn(),
  getOrderWithRelations: vi.fn(),
  listOrderItems: vi.fn(),
  refundableRemaining: vi.fn(),
  recordRefundedAmount: vi.fn(),
  releaseOrderInventory: vi.fn(),
  getSettingsForCopy: vi.fn(),
  writeAudit: vi.fn(),
  availableUnits: vi.fn(),
  getInventoryItem: vi.fn(),
  listItemsForOrder: vi.fn(),
  announceRestock: vi.fn(),
  buyCheapestLabel: vi.fn(),
  isShippoConfigured: vi.fn(),
  registerTrack: vi.fn(),
  refundForCancellation: vi.fn(),
  refundOrder: vi.fn(),
  sendOrderCancelledEmail: vi.fn(),
  sendOrderDeliveredEmail: vi.fn(),
  sendOrderShippedEmail: vi.fn(),
  sendOrderStageEmail: vi.fn(),
  sendRefundEmail: vi.fn(),
  sendShippingExceptionEmail: vi.fn(),
  reportAlert: vi.fn(),
}));

vi.mock("@/lib/db/orders", () => ({
  appendOrderNote: vi.fn(),
  flagOrderForReview: vi.fn(),
  getOrderRow: vi.fn(),
  getOrderWithRelations: mocks.getOrderWithRelations,
  insertOrderEvent: mocks.insertOrderEvent,
  listOrderItems: mocks.listOrderItems,
  recordRefundedAmount: mocks.recordRefundedAmount,
  refundableRemaining: mocks.refundableRemaining,
  releaseOrderInventory: mocks.releaseOrderInventory,
  updateOrder: mocks.updateOrder,
}));
vi.mock("@/lib/db/settings", () => ({ getSettingsForCopy: mocks.getSettingsForCopy }));
vi.mock("@/lib/db/audit", () => ({ writeAudit: mocks.writeAudit }));
vi.mock("@/lib/db/inventory", () => ({
  availableUnits: mocks.availableUnits,
  getInventoryItem: mocks.getInventoryItem,
  listItemsForOrder: mocks.listItemsForOrder,
}));
vi.mock("@/lib/waitlist", () => ({ announceRestock: mocks.announceRestock }));
// `mapTrackUpdate` is pure and stays real; only the network side is replaced.
vi.mock("@/lib/shipping/shippo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/shipping/shippo")>();
  return { ...actual, buyCheapestLabel: mocks.buyCheapestLabel, isShippoConfigured: mocks.isShippoConfigured, registerTrack: mocks.registerTrack };
});
vi.mock("@/lib/payments/refunds", () => ({ refundForCancellation: mocks.refundForCancellation, refundOrder: mocks.refundOrder }));
vi.mock("@/lib/email/send", () => ({
  sendOrderCancelledEmail: mocks.sendOrderCancelledEmail,
  sendOrderDeliveredEmail: mocks.sendOrderDeliveredEmail,
  sendOrderShippedEmail: mocks.sendOrderShippedEmail,
  sendOrderStageEmail: mocks.sendOrderStageEmail,
  sendRefundEmail: mocks.sendRefundEmail,
  sendShippingExceptionEmail: mocks.sendShippingExceptionEmail,
}));
vi.mock("@/lib/observability", () => ({ reportAlert: mocks.reportAlert }));

import { applyCarrierEvent, cancelOrder, changeOrderStatus, purchaseLabel, setTracking, type Actor } from "@/lib/orders/service";
import type { AdminRow, OrderRow, OrderStatus } from "@/lib/db/database.types";

const ACTOR: Actor = { admin: { id: "admin-1", email: "owner@nemoscardshop.us", role: "owner" } as AdminRow, ipHash: "ip-hash" };
const TRACKING = "9205590164917312751089";

function order(overrides: Partial<OrderRow> = {}): OrderRow {
  return {
    id: "order-1",
    order_number: "NMO-ABC123",
    status: "received",
    payment_status: "paid",
    total_cents: 12_000,
    refunded_cents: 0,
    email: "buyer@example.com",
    review_required: false,
    review_reason: null,
    shipped_at: null,
    delivered_at: null,
    shipping_carrier: null,
    tracking_number: null,
    tracking_url: null,
    label_url: null,
    shippo_transaction_id: null,
    ship_to: { name: "Buyer", line1: "1 Main St", city: "Austin", state: "TX", postal: "78701", country: "US" },
    ...overrides,
  } as unknown as OrderRow;
}

let current: OrderRow;

/** Makes `o` the row `updateOrder` reads and writes, so the service sees its own writes. */
function use(o: OrderRow): OrderRow {
  current = o;
  return o;
}

const patches = () => mocks.updateOrder.mock.calls.map(([, patch]) => patch as Record<string, unknown>);
const events = () => mocks.insertOrderEvent.mock.calls.map(([input]) => input as Record<string, unknown>);
const audits = () => mocks.writeAudit.mock.calls.map(([input]) => input as Record<string, unknown>);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  current = order();
  mocks.updateOrder.mockImplementation(async (_id: string, patch: Partial<OrderRow>) => {
    current = { ...current, ...patch };
    return current;
  });
  mocks.insertOrderEvent.mockResolvedValue({ id: "event-1" });
  mocks.getOrderWithRelations.mockImplementation(async () => ({ ...current, items: [] }));
  mocks.getSettingsForCopy.mockResolvedValue({ supportEmail: "support@nemoscardshop.us" });
  mocks.listOrderItems.mockResolvedValue([{ quantity: 1 }]);
  mocks.listItemsForOrder.mockResolvedValue([]);
  mocks.releaseOrderInventory.mockResolvedValue(0);
  mocks.refundableRemaining.mockImplementation((o: OrderRow) => (o.payment_status === "paid" ? o.total_cents - o.refunded_cents : 0));
  mocks.isShippoConfigured.mockReturnValue(false);
});

describe("changeOrderStatus", () => {
  it("refuses an unknown status, a no-op, and a move the machine does not allow", async () => {
    await expect(changeOrderStatus(order(), "refunded" as OrderStatus, ACTOR)).rejects.toMatchObject({ status: 400 });
    expect(await changeOrderStatus(order({ status: "in_design" }), "in_design", ACTOR)).toEqual({ order: expect.objectContaining({ status: "in_design" }), changed: false });
    for (const [from, to] of [
      ["delivered", "in_design"],
      ["cancelled", "in_production"],
      ["received", "shipped"],
      ["shipped", "in_production"],
    ] as Array<[OrderStatus, OrderStatus]>) {
      await expect(changeOrderStatus(order({ status: from }), to, ACTOR), `${from} → ${to}`).rejects.toMatchObject({ status: 409, code: "invalid_transition" });
    }
    expect(mocks.updateOrder).not.toHaveBeenCalled();
    expect(mocks.insertOrderEvent).not.toHaveBeenCalled();
  });

  it("holds an order that is flagged for review out of production", async () => {
    await expect(changeOrderStatus(order({ status: "in_design", review_required: true, review_reason: "amount mismatch" }), "in_production", ACTOR)).rejects.toMatchObject({
      status: 409,
      code: "review_required",
    });
    await expect(changeOrderStatus(order({ status: "in_production", review_required: true }), "shipped", ACTOR)).rejects.toMatchObject({ status: 409, code: "review_required" });
    // A held order can still be annotated (a no-op move) — only production is gated.
    await expect(changeOrderStatus(order({ status: "in_design", review_required: true }), "in_design", ACTOR)).resolves.toMatchObject({ changed: false });
    expect(mocks.updateOrder).not.toHaveBeenCalled();
  });

  it("writes the row, one state-keyed timeline event, an audit row and the stage email", async () => {
    const result = await changeOrderStatus(order({ status: "in_design" }), "in_production", ACTOR, "on the press");
    expect(result.changed).toBe(true);
    expect(result.order.status).toBe("in_production");
    expect(patches()).toEqual([{ status: "in_production" }]);
    expect(events()).toEqual([
      expect.objectContaining({ orderId: "order-1", type: "in_production", source: "admin", actorAdminId: "admin-1", dedupeKey: "status:in_production", description: "on the press" }),
    ]);
    expect(audits()).toEqual([expect.objectContaining({ action: "order.status.in_production", entityId: "order-1", before: { status: "in_design" }, after: { status: "in_production", note: "on the press" } })]);
    expect(mocks.sendOrderStageEmail).toHaveBeenCalledTimes(1);
  });

  it("stamps shipped_at / delivered_at the first time only", async () => {
    await changeOrderStatus(order({ status: "in_production" }), "shipped", ACTOR);
    expect(patches()[0]).toEqual({ status: "shipped", shipped_at: expect.any(String) });

    mocks.updateOrder.mockClear();
    await changeOrderStatus(order({ status: "shipped", shipped_at: "2026-11-01T00:00:00Z" }), "delivered", ACTOR);
    expect(patches()[0]).toEqual({ status: "delivered", delivered_at: expect.any(String) });
  });

  it("sends no email when the timeline event was a duplicate", async () => {
    mocks.insertOrderEvent.mockResolvedValue(null);
    const result = await changeOrderStatus(order({ status: "in_design" }), "in_production", ACTOR);
    expect(result.changed).toBe(true);
    expect(mocks.sendOrderStageEmail).not.toHaveBeenCalled();
  });
});

describe("setTracking (F-05)", () => {
  it("refuses an order that has not reached production, and writes nothing", async () => {
    for (const status of ["received", "in_design"] as OrderStatus[]) {
      await expect(setTracking(order({ status }), { carrier: "usps", trackingNumber: TRACKING }, ACTOR), status).rejects.toMatchObject({
        status: 409,
        code: "not_ready_to_ship",
      });
    }
    await expect(setTracking(order({ status: "cancelled" }), { carrier: "usps", trackingNumber: TRACKING }, ACTOR)).rejects.toMatchObject({ status: 409, code: "invalid_transition" });
    await expect(
      setTracking(order({ status: "in_production", review_required: true }), { carrier: "usps", trackingNumber: TRACKING }, ACTOR)
    ).rejects.toMatchObject({ status: 409, code: "review_required" });

    expect(mocks.updateOrder).not.toHaveBeenCalled();
    expect(mocks.insertOrderEvent).not.toHaveBeenCalled();
  });

  it("records the tracking and THEN moves the order to shipped through the machine", async () => {
    const result = await setTracking(use(order({ status: "in_production" })), { carrier: " USPS ", trackingNumber: ` ${TRACKING} ` }, ACTOR);

    expect(patches()[0]).toMatchObject({ shipping_carrier: "usps", tracking_number: TRACKING });
    expect(patches()[0].tracking_url).toEqual(expect.any(String));
    expect(patches()[1]).toEqual({ status: "shipped", shipped_at: expect.any(String) });
    expect(events()).toEqual([expect.objectContaining({ type: "shipped", dedupeKey: "status:shipped", source: "admin" })]);
    expect(result.order.status).toBe("shipped");
    expect(mocks.sendOrderShippedEmail).toHaveBeenCalledTimes(1);
    expect(audits().map((a) => a.action)).toEqual(["order.status.shipped", "order.tracking.set"]);
    expect(audits()[1]).toMatchObject({ after: { tracking_number: TRACKING, carrier: "usps", status: "shipped" } });
  });

  it("updates a number on an order that is already with the carrier without shipping it twice", async () => {
    for (const status of ["shipped", "delivered"] as OrderStatus[]) {
      vi.clearAllMocks();
      mocks.updateOrder.mockImplementation(async (_id: string, patch: Partial<OrderRow>) => ({ ...current, ...patch }));
      mocks.insertOrderEvent.mockResolvedValue({ id: "event-1" });
      mocks.getOrderWithRelations.mockResolvedValue({ ...current, items: [] });
      mocks.isShippoConfigured.mockReturnValue(false);

      const result = await setTracking(use(order({ status, tracking_number: "old-number" })), { carrier: "ups", trackingNumber: "1Z999AA10123456784" }, ACTOR);
      expect(patches(), status).toHaveLength(1); // tracking columns only — no status write
      expect(result.order.status, status).toBe(status);
      expect(events(), status).toEqual([expect.objectContaining({ type: "shipped", label: "Tracking updated", dedupeKey: "tracking:ups:1Z999AA10123456784" })]);
      expect(mocks.sendOrderShippedEmail, status).not.toHaveBeenCalled();
    }
  });
});

describe("purchaseLabel", () => {
  const label = {
    labelUrl: "https://shippo-delivery.s3.amazonaws.com/label.pdf",
    amountCents: 850,
    currency: "USD",
    transactionId: "tx-1",
    shipmentId: "shp-1",
    carrier: "usps",
    trackingNumber: TRACKING,
    trackingUrl: "https://tools.usps.com/go/x",
    parcelCount: 1,
    totalWeightLb: 0.6,
    addressWarnings: [],
  };

  it("spends nothing until the order is ready, unheld and addressed", async () => {
    const cases: Array<[Partial<OrderRow>, string]> = [
      [{ status: "in_production", label_url: "https://x/label.pdf" }, "label_exists"],
      [{ status: "in_production", shippo_transaction_id: "tx-old" }, "label_exists"],
      [{ status: "in_design" }, "not_ready_to_ship"],
      [{ status: "cancelled" }, "invalid_transition"],
      [{ status: "in_production", review_required: true }, "review_required"],
      [{ status: "in_production", ship_to: { line1: "" } }, "missing_address"],
    ];
    for (const [overrides, code] of cases) {
      await expect(purchaseLabel(order(overrides), ACTOR), code).rejects.toMatchObject({ status: 409, code });
    }
    expect(mocks.buyCheapestLabel).not.toHaveBeenCalled();
    expect(mocks.updateOrder).not.toHaveBeenCalled();
  });

  it("buys once, stores the label before attaching tracking, and audits the purchase", async () => {
    mocks.buyCheapestLabel.mockResolvedValue(label);
    const result = await purchaseLabel(use(order({ status: "in_production" })), ACTOR, "usps");

    expect(mocks.buyCheapestLabel).toHaveBeenCalledTimes(1);
    expect(mocks.buyCheapestLabel).toHaveBeenCalledWith(expect.objectContaining({ id: "order-1" }), "usps", { itemCount: 1 });
    expect(patches()[0]).toMatchObject({ label_url: label.labelUrl, label_cents: 850, shippo_transaction_id: "tx-1", shippo_shipment_id: "shp-1" });
    expect(result.label).toEqual(label);
    expect(result.order).toMatchObject({ status: "shipped", tracking_number: TRACKING, label_url: label.labelUrl });
    expect(audits().map((a) => a.action)).toEqual(["order.status.shipped", "order.tracking.set", "order.label.purchased"]);
  });

  it("reports an address Shippo flagged instead of hiding it", async () => {
    mocks.buyCheapestLabel.mockResolvedValue({ ...label, addressWarnings: ["street number is missing"] });
    await purchaseLabel(use(order({ status: "in_production" })), ACTOR);
    expect(mocks.reportAlert).toHaveBeenCalledWith(expect.objectContaining({ level: "warning", title: "label bought for an address Shippo flagged" }));
  });
});

describe("cancelOrder", () => {
  it("refuses to cancel a delivered order", async () => {
    await expect(cancelOrder(order({ status: "delivered" }), ACTOR, null)).rejects.toMatchObject({ status: 409, code: "invalid_transition" });
    expect(mocks.updateOrder).not.toHaveBeenCalled();
  });

  it("does not cancel a paid order whose refund Stripe refused", async () => {
    mocks.refundForCancellation.mockRejectedValue(new Error("Stripe: charge already disputed"));
    await expect(cancelOrder(order({ status: "in_design" }), ACTOR, "customer asked")).rejects.toThrow(/disputed/);
    // The order must never read "cancelled" while the customer's money is still with us.
    expect(mocks.updateOrder).not.toHaveBeenCalled();
    expect(mocks.releaseOrderInventory).not.toHaveBeenCalled();
    expect(mocks.insertOrderEvent).not.toHaveBeenCalled();
  });

  it("refunds first, records Stripe's cumulative figure, releases stock and tells the customer", async () => {
    mocks.refundForCancellation.mockResolvedValue({ id: "re_1", amountCents: 12_000, chargeRefundedCents: 12_000 });
    mocks.recordRefundedAmount.mockResolvedValue({ refunded_cents: 12_000 });

    const result = await cancelOrder(use(order({ status: "in_design" })), ACTOR, "  customer asked  ");
    expect(result.changed).toBe(true);
    expect(mocks.refundForCancellation).toHaveBeenCalledWith(expect.objectContaining({ id: "order-1" }), "customer asked");
    expect(mocks.recordRefundedAmount).toHaveBeenCalledWith("order-1", 12_000);
    expect(patches()).toEqual([{ status: "cancelled" }]);
    expect(mocks.releaseOrderInventory).toHaveBeenCalledWith("order-1");
    expect(events()).toEqual([
      expect.objectContaining({ type: "cancelled", dedupeKey: "status:cancelled", description: "customer asked • $120.00 refunded", metadata: { refund_id: "re_1", amount_cents: 12_000, refunded_cents: 12_000 } }),
    ]);
    expect(mocks.sendOrderCancelledEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendRefundEmail).toHaveBeenCalledWith(expect.anything(), expect.anything(), 12_000);
  });

  it("cancels an order with nothing left to refund without calling Stripe", async () => {
    const result = await cancelOrder(use(order({ status: "received", payment_status: "refunded", refunded_cents: 12_000 })), ACTOR, null);
    expect(result.changed).toBe(true);
    expect(mocks.refundForCancellation).not.toHaveBeenCalled();
    expect(mocks.recordRefundedAmount).not.toHaveBeenCalled();
    expect(events()[0]).toMatchObject({ description: "Cancelled by the shop", metadata: null });
    expect(mocks.sendRefundEmail).not.toHaveBeenCalled();
  });
});

describe("applyCarrierEvent", () => {
  const delivered = { tracking_number: TRACKING, carrier: "usps", tracking_status: { status: "DELIVERED", status_date: "2026-11-30T12:00:00Z", location: "Austin, TX" } };

  it("moves a shipped order to delivered and emails the customer", async () => {
    const result = await applyCarrierEvent(order({ status: "shipped" }), delivered);
    expect(result).toEqual({ applied: true, mapped: expect.objectContaining({ type: "delivered", dedupeKey: `carrier:delivered:${TRACKING}` }) });
    expect(patches()).toEqual([{ status: "delivered", delivered_at: "2026-11-30T12:00:00Z" }]);
    expect(mocks.sendOrderDeliveredEmail).toHaveBeenCalledTimes(1);
  });

  it("keeps the scan but does NOT force the status for an order that was never shipped", async () => {
    // Forcing it made the database reject the whole webhook (check violation), so the timeline
    // entry rolled back and Shippo retried a delivery that could never be recorded.
    const result = await applyCarrierEvent(order({ status: "in_production" }), delivered);
    expect(result.applied).toBe(true);
    expect(mocks.updateOrder).not.toHaveBeenCalled();
    expect(mocks.sendOrderDeliveredEmail).not.toHaveBeenCalled();
    expect(mocks.reportAlert).toHaveBeenCalledWith(expect.objectContaining({ level: "warning", title: "carrier reported delivery for an order that was never shipped" }));
  });

  it("does nothing on a redelivery of a scan already on the timeline", async () => {
    mocks.insertOrderEvent.mockResolvedValue(null);
    const result = await applyCarrierEvent(order({ status: "shipped" }), delivered);
    expect(result).toEqual({ applied: false, mapped: expect.objectContaining({ type: "delivered" }) });
    expect(mocks.updateOrder).not.toHaveBeenCalled();
  });

  it("emails the customer about an exception and leaves the status alone", async () => {
    const result = await applyCarrierEvent(order({ status: "shipped" }), {
      tracking_number: TRACKING,
      carrier: "usps",
      tracking_status: { status: "FAILURE", status_details: "Address issue", status_date: "2026-11-30T12:00:00Z" },
    });
    expect(result.mapped).toMatchObject({ type: "exception", dedupeKey: `carrier:failure:${TRACKING}` });
    expect(mocks.updateOrder).not.toHaveBeenCalled();
    expect(mocks.sendShippingExceptionEmail).toHaveBeenCalledTimes(1);
  });

});
