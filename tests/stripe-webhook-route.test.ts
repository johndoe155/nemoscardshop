import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /api/webhooks/stripe — the only path that marks an order paid.
 *
 * Real: the route and `route()`. Replaced: signature verification, the exactly-once claim table,
 * the event dispatcher, and the outbox — so the assertions are about ordering and failure handling:
 * claim BEFORE work, release the claim when work fails, answer 500 so Stripe retries, and never
 * send mail before the 2xx.
 */

const mocks = vi.hoisted(() => ({
  isWebhookConfigured: vi.fn(),
  verifyStripeEvent: vi.fn(),
  dispatchStripeEvent: vi.fn(),
  claimStripeEvent: vi.fn(),
  finishStripeEvent: vi.fn(),
  enqueueOrderNotifications: vi.fn(),
  flushEmailOutbox: vi.fn(),
  deferred: [] as Array<() => unknown>,
  alerts: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: (fn: () => unknown) => void mocks.deferred.push(fn) };
});
vi.mock("@/lib/observability", () => ({ reportAlert: async (input: Record<string, unknown>) => void mocks.alerts.push(input) }));
vi.mock("@/lib/payments/webhook", () => ({
  isWebhookConfigured: mocks.isWebhookConfigured,
  verifyStripeEvent: mocks.verifyStripeEvent,
  dispatchStripeEvent: mocks.dispatchStripeEvent,
}));
vi.mock("@/lib/db/webhookEvents", () => ({ claimStripeEvent: mocks.claimStripeEvent, finishStripeEvent: mocks.finishStripeEvent }));
vi.mock("@/lib/orders/notifications", () => ({ enqueueOrderNotifications: mocks.enqueueOrderNotifications }));
vi.mock("@/lib/email/deliver", () => ({ flushEmailOutbox: mocks.flushEmailOutbox }));

import { POST } from "@/app/api/webhooks/stripe/route";

const event = (overrides: Record<string, unknown> = {}) => ({
  id: "evt_1",
  type: "checkout.session.completed",
  api_version: "2026-09-01",
  data: { object: { id: "cs_test_1", object: "checkout.session" } },
  ...overrides,
});

const post = (body = '{"id":"evt_1"}', headers: Record<string, string> = { "stripe-signature": "t=1,v1=abc" }) =>
  new Request("https://shop.test/api/webhooks/stripe", { method: "POST", headers, body });

const run = () => POST(post(), {} as never);
/** Runs the callbacks the route handed to `after()`. */
const flushAfter = () => Promise.all(mocks.deferred.map((fn) => fn()));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.deferred.length = 0;
  mocks.alerts.length = 0;
  mocks.isWebhookConfigured.mockReturnValue(true);
  mocks.verifyStripeEvent.mockResolvedValue(event());
  mocks.claimStripeEvent.mockResolvedValue(true);
  mocks.finishStripeEvent.mockResolvedValue(undefined);
  mocks.dispatchStripeEvent.mockResolvedValue({ kind: "order_created", orderId: "order-1" });
  mocks.enqueueOrderNotifications.mockResolvedValue(undefined);
  mocks.flushEmailOutbox.mockResolvedValue({ sent: 1, failed: 0, skipped: 0 });
});

describe("before anything is claimed", () => {
  it("answers 503 when the webhook secret is not configured", async () => {
    mocks.isWebhookConfigured.mockReturnValue(false);
    expect((await run()).status).toBe(503);
    expect(mocks.verifyStripeEvent).not.toHaveBeenCalled();
    expect(mocks.claimStripeEvent).not.toHaveBeenCalled();
  });

  it("verifies the RAW body and the signature header, and refuses a bad signature with 400", async () => {
    const res = await run();
    expect(res.status).toBe(200);
    expect(mocks.verifyStripeEvent).toHaveBeenCalledWith('{"id":"evt_1"}', "t=1,v1=abc");

    vi.clearAllMocks();
    mocks.verifyStripeEvent.mockRejectedValue(new Error("No signatures found matching the expected signature for payload"));
    const bad = await run();
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { message: "Invalid Stripe signature" } });
    expect(mocks.claimStripeEvent).not.toHaveBeenCalled();
    expect(mocks.dispatchStripeEvent).not.toHaveBeenCalled();
  });
});

describe("exactly-once claim", () => {
  it("claims the event before doing any work", async () => {
    await run();
    expect(mocks.claimStripeEvent).toHaveBeenCalledWith({ eventId: "evt_1", type: "checkout.session.completed", apiVersion: "2026-09-01", objectId: "cs_test_1" });
    expect(mocks.claimStripeEvent.mock.invocationCallOrder[0]).toBeLessThan(mocks.dispatchStripeEvent.mock.invocationCallOrder[0]);
    expect(mocks.finishStripeEvent).toHaveBeenCalledWith("evt_1", true);
  });

  it("acknowledges a duplicate with 200 and does nothing else", async () => {
    mocks.claimStripeEvent.mockResolvedValue(false);
    const res = await run();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(mocks.dispatchStripeEvent).not.toHaveBeenCalled();
    expect(mocks.finishStripeEvent).not.toHaveBeenCalled();
    expect(mocks.deferred).toHaveLength(0);
  });

  it("records a null object id rather than guessing", async () => {
    mocks.verifyStripeEvent.mockResolvedValue(event({ data: { object: {} } }));
    await run();
    expect(mocks.claimStripeEvent).toHaveBeenCalledWith(expect.objectContaining({ objectId: null }));
  });
});

describe("when the handler fails", () => {
  it("releases the claim with the reason, alerts, and answers 500 so Stripe retries", async () => {
    mocks.dispatchStripeEvent.mockRejectedValue(new Error("deadlock detected on orders"));
    const res = await run();
    expect(res.status).toBe(500);
    // The customer-facing body stays generic; Stripe's own retry is the recovery.
    expect(await res.json()).toEqual({ error: { code: "server_error", message: "Something went wrong on our end. Please try again." } });
    expect(mocks.finishStripeEvent).toHaveBeenCalledWith("evt_1", false, "deadlock detected on orders");
    expect(mocks.alerts[0]).toMatchObject({ level: "error", title: "stripe webhook handler failed", context: { eventId: "evt_1", type: "checkout.session.completed", objectId: "cs_test_1" } });
    // Nothing customer-facing is queued. (`route()` also defers its own 500 alert through `after()`.)
    await flushAfter();
    expect(mocks.enqueueOrderNotifications).not.toHaveBeenCalled();
    expect(mocks.flushEmailOutbox).not.toHaveBeenCalled();
    expect(mocks.alerts.map((a) => a.level)).toEqual(["error", "error"]);
  });

  it("still answers 500 when the claim cannot be released — the retry will find the row", async () => {
    mocks.dispatchStripeEvent.mockRejectedValue(new Error("boom"));
    mocks.finishStripeEvent.mockRejectedValue(new Error("database unavailable"));
    expect((await run()).status).toBe(500);
    expect(mocks.alerts.some((a) => a.title === "stripe webhook handler failed")).toBe(true);
  });
});

describe("notifications happen after the 2xx, through the outbox", () => {
  it("does not enqueue anything until `after()` runs", async () => {
    const res = await run();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(mocks.enqueueOrderNotifications).not.toHaveBeenCalled();
    await flushAfter();
    expect(mocks.enqueueOrderNotifications).toHaveBeenCalledWith("order-1");
    expect(mocks.flushEmailOutbox).toHaveBeenCalledWith({ limit: 20 });
  });

  it("sends the receipt for a duplicate too — the other path may not have managed it", async () => {
    mocks.dispatchStripeEvent.mockResolvedValue({ kind: "duplicate", orderId: "order-1" });
    await run();
    await flushAfter();
    expect(mocks.enqueueOrderNotifications).toHaveBeenCalledWith("order-1");
  });

  it("sends the receipt for an order created on a review hold", async () => {
    mocks.dispatchStripeEvent.mockResolvedValue({ kind: "flagged", orderId: "order-1", reason: "amount mismatch" });
    await run();
    await flushAfter();
    expect(mocks.enqueueOrderNotifications).toHaveBeenCalledWith("order-1");
  });

  it("uses the right notice for a failed payment, a refund and a refund that never landed", async () => {
    mocks.dispatchStripeEvent.mockResolvedValue({ kind: "payment_failed", orderId: "order-1" });
    await run();
    await flushAfter();
    expect(mocks.enqueueOrderNotifications).toHaveBeenLastCalledWith("order-1", { paymentFailed: true });

    mocks.deferred.length = 0;
    mocks.dispatchStripeEvent.mockResolvedValue({ kind: "refunded", orderId: "order-1", amountCents: 2500, cumulativeCents: 5000 });
    await run();
    await flushAfter();
    expect(mocks.enqueueOrderNotifications).toHaveBeenLastCalledWith("order-1", { refundCents: 2500, refundedCents: 5000 });

    mocks.deferred.length = 0;
    mocks.dispatchStripeEvent.mockResolvedValue({ kind: "refund_failed", orderId: "order-1", refundId: "re_1", amountCents: 2500, reason: "expired_card" });
    await run();
    await flushAfter();
    expect(mocks.enqueueOrderNotifications).toHaveBeenLastCalledWith("order-1", { refundFailed: { refundId: "re_1", amountCents: 2500, reason: "expired_card" } });
  });

  it("tells the customer nothing about a dispute, but still flushes the owner's alert", async () => {
    mocks.dispatchStripeEvent.mockResolvedValue({ kind: "dispute", orderId: "order-1" });
    await run();
    await flushAfter();
    expect(mocks.enqueueOrderNotifications).not.toHaveBeenCalled();
    expect(mocks.flushEmailOutbox).toHaveBeenCalledTimes(1);
  });

  it("swallows a post-processing failure — the 2xx has already been sent", async () => {
    mocks.enqueueOrderNotifications.mockRejectedValue(new Error("outbox unavailable"));
    const res = await run();
    expect(res.status).toBe(200);
    await expect(flushAfter()).resolves.toBeDefined();
  });
});
