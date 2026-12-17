import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";

/**
 * The Shippo "Track updated" webhook, end to end at the route level: authentication, the replay
 * gate, and what happens when processing fails.
 *
 * A forged "delivered" closes an order without the parcel arriving, and the three regressions this
 * file exists for are all invisible from the outside:
 *   • F-37 — `?token=` in the query string was accepted (and logged in every proxy in between);
 *   • F-13 — the two header proofs authenticate the caller but not the delivery, so a captured
 *     payload could be replayed for as long as the secret lived;
 *   • the claim must be given back when processing throws, or Shippo's retry is swallowed as a
 *     duplicate and the scan is lost for good.
 */

const mocks = vi.hoisted(() => {
  // Set before any module is imported: `env()` parses and caches on first use.
  process.env.SHIPPO_WEBHOOK_SECRET = "shippo-route-test-secret";
  return {
    secret: process.env.SHIPPO_WEBHOOK_SECRET,
    findOrderByTracking: vi.fn(),
    applyCarrierEvent: vi.fn(),
    claimShippoEvent: vi.fn(),
    releaseShippoEvent: vi.fn(),
    deferred: [] as Array<() => unknown>,
    alerts: [] as Array<Record<string, unknown>>,
  };
});

const SECRET = mocks.secret;

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: (fn: () => unknown) => void mocks.deferred.push(fn) };
});

vi.mock("@/lib/observability", () => ({
  reportAlert: async (input: Record<string, unknown>) => void mocks.alerts.push(input),
}));
vi.mock("@/lib/db/orders", () => ({ findOrderByTracking: mocks.findOrderByTracking }));
vi.mock("@/lib/orders/service", () => ({ applyCarrierEvent: mocks.applyCarrierEvent }));
vi.mock("@/lib/db/webhookEvents", () => ({
  claimShippoEvent: mocks.claimShippoEvent,
  releaseShippoEvent: mocks.releaseShippoEvent,
}));

import { POST } from "@/app/api/webhooks/shippo/route";
import { signShippoPayload } from "@/lib/shipping/webhookAuth";
import { sha256Hex } from "@/lib/tokens";

const BODY = JSON.stringify({
  event: "track_updated",
  data: {
    tracking_number: "9205590164917312751089",
    carrier: "usps",
    tracking_status: { status: "DELIVERED", status_date: "2026-11-30T12:00:00Z" },
  },
});

const ORDER = { id: "order-1", order_number: "NMO-ABC123", shipping_carrier: "usps", status: "shipped" };

function deliver(headers: Record<string, string> = {}, url = "https://shop.test/api/webhooks/shippo", body = BODY) {
  return POST(new Request(url, { method: "POST", body, headers }), {} as never);
}

const bearer = () => ({ authorization: `Bearer ${SECRET}` });

beforeEach(() => {
  mocks.deferred.length = 0;
  mocks.alerts.length = 0;
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.findOrderByTracking.mockResolvedValue(ORDER);
  mocks.claimShippoEvent.mockResolvedValue(true);
  mocks.releaseShippoEvent.mockResolvedValue(undefined);
  mocks.applyCarrierEvent.mockResolvedValue({ applied: true, mapped: { type: "delivered" } });
});

describe("POST /api/webhooks/shippo — authentication", () => {
  it("rejects a delivery with no proof", async () => {
    const res = await deliver();
    expect(res.status).toBe(401);
    expect(mocks.applyCarrierEvent).not.toHaveBeenCalled();
  });

  it("rejects the deprecated ?token= query parameter even when the secret is right (F-37)", async () => {
    const res = await deliver({}, `https://shop.test/api/webhooks/shippo?token=${encodeURIComponent(SECRET)}`);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "unauthorized" } });
    expect(mocks.findOrderByTracking).not.toHaveBeenCalled();
  });

  it("rejects a wrong bearer token", async () => {
    expect((await deliver({ authorization: "Bearer not-the-secret" })).status).toBe(401);
    expect((await deliver({ authorization: SECRET })).status).toBe(401);
  });

  it("accepts Shippo's HMAC header", async () => {
    const t = Math.floor(Date.now() / 1000);
    const res = await deliver({ "shippo-auth-signature": `t=${t},v1=${signShippoPayload(SECRET, t, BODY)}` });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, applied: true, event: "delivered" });
    expect(mocks.applyCarrierEvent).toHaveBeenCalledWith(ORDER, expect.objectContaining({ tracking_number: "9205590164917312751089" }));
  });

  it("accepts a relay's X-Shippo-Signature HMAC of the body", async () => {
    const hex = createHmac("sha256", SECRET).update(BODY, "utf8").digest("hex");
    expect((await deliver({ "x-shippo-signature": `sha256=${hex}` })).status).toBe(200);
    expect((await deliver({ "x-shippo-signature": hex })).status).toBe(200);
    // One edited byte and the proof is gone.
    expect((await deliver({ "x-shippo-signature": `sha256=${hex}` }, undefined, BODY.replace("DELIVERED", "TRANSIT"))).status).toBe(401);
  });

  it("accepts the Authorization: Bearer header", async () => {
    expect((await deliver(bearer())).status).toBe(200);
  });
});

describe("POST /api/webhooks/shippo — replay gate (F-13)", () => {
  it("claims the exact bytes before applying anything", async () => {
    await deliver(bearer());
    expect(mocks.claimShippoEvent).toHaveBeenCalledWith(await sha256Hex(BODY), "track_updated");
  });

  it("acknowledges a replayed delivery and applies nothing", async () => {
    mocks.claimShippoEvent.mockResolvedValue(false);
    const res = await deliver(bearer());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, ignored: true, reason: "duplicate delivery" });
    expect(mocks.applyCarrierEvent).not.toHaveBeenCalled();
  });

  it("gives the claim back when processing throws, so Shippo's retry is not swallowed", async () => {
    mocks.applyCarrierEvent.mockRejectedValue(new Error("timeline write failed"));
    const res = await deliver(bearer());
    expect(res.status).toBe(500);
    expect(mocks.releaseShippoEvent).toHaveBeenCalledWith(await sha256Hex(BODY));
    await Promise.all(mocks.deferred.map((fn) => fn()));
    expect(mocks.alerts).toHaveLength(1);
    expect(mocks.alerts[0]).toMatchObject({ level: "error", context: { method: "POST", path: "/api/webhooks/shippo" } });
  });
});

describe("POST /api/webhooks/shippo — payloads that change nothing", () => {
  it("ignores malformed JSON, other events, missing tracking numbers, unknown orders and carrier mismatches", async () => {
    const cases: Array<[string, string, string]> = [
      ["{not json", "malformed JSON", "https://shop.test/api/webhooks/shippo"],
      [JSON.stringify({ event: "something_else", data: { tracking_number: "x" } }), "not a track update", "https://shop.test/api/webhooks/shippo"],
      [JSON.stringify({ event: "track_updated", data: { carrier: "usps" } }), "no tracking number", "https://shop.test/api/webhooks/shippo"],
      [JSON.stringify({ event: "track_updated", data: { tracking_number: "unknown-1" } }), "unknown tracking number", "https://shop.test/api/webhooks/shippo"],
      [JSON.stringify({ event: "track_updated", data: { tracking_number: "9205590164917312751089", carrier: "fedex" } }), "carrier mismatch", "https://shop.test/api/webhooks/shippo"],
    ];
    for (const [body, reason] of cases) {
      mocks.findOrderByTracking.mockResolvedValue(reason === "unknown tracking number" ? null : ORDER);
      const res = await deliver(bearer(), undefined, body);
      expect(res.status, reason).toBe(200);
      expect(await res.json(), reason).toEqual({ received: true, ignored: true, reason });
    }
    // None of them reached the replay gate or the timeline.
    expect(mocks.claimShippoEvent).not.toHaveBeenCalled();
    expect(mocks.applyCarrierEvent).not.toHaveBeenCalled();
  });

  it("answers 400 for a payload that does not match the schema", async () => {
    const res = await deliver(bearer(), undefined, JSON.stringify({ event: "track_updated", data: { tracking_number: 42 } }));
    expect(res.status).toBe(400);
    expect(mocks.claimShippoEvent).not.toHaveBeenCalled();
  });
});
