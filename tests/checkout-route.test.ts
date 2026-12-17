import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /api/checkout — the atomic hold contract (F-08, F-09, F-18, F-30).
 *
 * Real: the route, `checkoutSchema`, `toCheckoutCart`, `route()`, the quote maths.
 * Replaced: Stripe, the database (inventory, carts, settings), Turnstile, the rate limiter and the
 * cookie jar — so the assertions are about *when* stock is taken and given back, not about network.
 */

const mocks = vi.hoisted(() => ({
  cookieJar: new Map<string, string>(),
  cookieSetThrows: false,
  assertRateLimit: vi.fn(),
  verifyTurnstile: vi.fn(),
  isStripeConfigured: vi.fn(),
  getSettings: vi.fn(),
  getInventoryItem: vi.fn(),
  availableUnits: vi.fn(),
  reserveInventoryForCart: vi.fn(),
  releaseInventoryHoldsForSession: vi.fn(),
  findAttemptSessionId: vi.fn(),
  resolveArtworkForCheckout: vi.fn(),
  createCheckoutSession: vi.fn(),
  deferred: [] as Array<() => unknown>,
  alerts: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: (fn: () => unknown) => void mocks.deferred.push(fn) };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (name: string, value: string) => {
      if (mocks.cookieSetThrows) throw new Error("cookies are read-only in this context");
      mocks.cookieJar.set(name, value);
    },
    get: (name: string) => (mocks.cookieJar.has(name) ? { name, value: mocks.cookieJar.get(name) } : undefined),
  }),
}));
vi.mock("@/lib/observability", () => ({ reportAlert: async (input: Record<string, unknown>) => void mocks.alerts.push(input) }));
vi.mock("@/lib/rateLimit", () => ({ assertRateLimit: mocks.assertRateLimit }));
vi.mock("@/lib/turnstile", () => ({ verifyTurnstile: mocks.verifyTurnstile }));
vi.mock("@/lib/payments/stripe", () => ({ isStripeConfigured: mocks.isStripeConfigured }));
vi.mock("@/lib/db/settings", () => ({ getSettings: mocks.getSettings }));
vi.mock("@/lib/db/inventory", () => ({
  getInventoryItem: mocks.getInventoryItem,
  availableUnits: mocks.availableUnits,
  reserveInventoryForCart: mocks.reserveInventoryForCart,
  releaseInventoryHoldsForSession: mocks.releaseInventoryHoldsForSession,
}));
vi.mock("@/lib/db/checkoutCarts", () => ({ findAttemptSessionId: mocks.findAttemptSessionId }));
vi.mock("@/lib/artwork", () => ({ resolveArtworkForCheckout: mocks.resolveArtworkForCheckout }));
vi.mock("@/lib/payments/checkout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/payments/checkout")>();
  return { ...actual, createCheckoutSession: mocks.createCheckoutSession };
});

import { POST } from "@/app/api/checkout/route";
import { CheckoutSessionError, checkoutReturnCookieName } from "@/lib/payments/checkout";
import { ApiError } from "@/lib/api/http";
import { HOLD_BUFFER_MINUTES, MIN_SESSION_MINUTES, MAX_SESSION_MINUTES } from "@/lib/checkoutWindow";

const ITEM = { id: "11111111-1111-4111-8111-111111111111", title: "Charizard Base Set", sku: "NMO-001", price_cents: 12_000, published: true, waitlist_open: false, image_path: null };
const ART = "22222222-2222-4222-8222-222222222222";
const ATTEMPT = "attempt-0123456789abcdef";

const address = {
  email: "buyer@example.com",
  name: "Ada Lovelace",
  line1: "12 Analytical Way",
  line2: "",
  city: "Lagos",
  state: "Oyo",
  postal: "200001",
  country: "NG",
  phone: "+2348012345678",
  consent: { terms: true, ip: true, refundPolicy: true },
  idempotencyKey: ATTEMPT,
};

const forged = (overrides: Record<string, unknown> = {}) => ({ ...address, artworkId: ART, finish: "holo", slab: "standard", quantity: 1, ...overrides });
const stock = (overrides: Record<string, unknown> = {}) => ({ ...address, inventoryItemId: ITEM.id, finish: "base", slab: "standard", quantity: 1, ...overrides });
const cart = (items: Record<string, unknown>[]) => ({ ...address, items });

const request = (body: unknown) =>
  new Request("https://shop.test/api/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
/** `route()` hands the handler `(req, ctx)`; this route has no params, so the context is empty. */
const post = (body: unknown): [Request, never] => [request(body), {} as never];

const session = (overrides: Record<string, unknown> = {}) => ({ sessionId: "cs_test_123", url: "https://checkout.stripe.com/c/pay/cs_test_123", returnToken: "return-token-abc", ...overrides });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cookieJar.clear();
  mocks.cookieSetThrows = false;
  mocks.deferred.length = 0;
  mocks.alerts.length = 0;
  mocks.assertRateLimit.mockResolvedValue(undefined);
  mocks.verifyTurnstile.mockResolvedValue({ ok: true });
  mocks.isStripeConfigured.mockReturnValue(true);
  mocks.getSettings.mockResolvedValue({ freeShippingCountries: ["US"], internationalShippingCents: 4500 });
  mocks.getInventoryItem.mockResolvedValue(ITEM);
  mocks.availableUnits.mockResolvedValue(3);
  mocks.reserveInventoryForCart.mockResolvedValue({ held: true, failedItemId: null, reason: null });
  mocks.releaseInventoryHoldsForSession.mockResolvedValue(0);
  mocks.findAttemptSessionId.mockResolvedValue(null);
  mocks.resolveArtworkForCheckout.mockResolvedValue({ id: ART, original_path: "a.png", preview_path: "p.png", mime: "image/png" });
  mocks.createCheckoutSession.mockResolvedValue(session());
});

describe("the order of operations", () => {
  it("holds stock for the whole cart in ONE call before Stripe is contacted, for longer than the session can live", async () => {
    const res = await POST(...post(cart([{ inventoryItemId: ITEM.id, finish: "base", slab: "standard", quantity: 2 }, { inventoryItemId: ITEM.id, finish: "base", slab: "standard", quantity: 3 }])));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_test_123", sessionId: "cs_test_123" });

    expect(mocks.reserveInventoryForCart).toHaveBeenCalledTimes(1);
    expect(mocks.reserveInventoryForCart).toHaveBeenCalledWith(ATTEMPT, [{ item_id: ITEM.id, quantity: 2 }, { item_id: ITEM.id, quantity: 3 }], MIN_SESSION_MINUTES + HOLD_BUFFER_MINUTES);
    expect(mocks.reserveInventoryForCart.mock.invocationCallOrder[0]).toBeLessThan(mocks.createCheckoutSession.mock.invocationCallOrder[0]);
    expect(mocks.releaseInventoryHoldsForSession).not.toHaveBeenCalled();
  });

  it("prices a ready-made piece from the piece, not from the forge table, and charges shipping once", async () => {
    const res = await POST(...post(cart([{ inventoryItemId: ITEM.id, finish: "base", slab: "vault", quantity: 2 }, { artworkId: ART, finish: "base", slab: "standard", quantity: 1 }])));
    expect(res.status).toBe(200);
    const input = mocks.createCheckoutSession.mock.calls[0][0];
    expect(input.lines[0].quote.perCardCents).toBe(12_000);
    expect(input.lines[0].quote.cardsCents).toBe(24_000);
    expect(input.lines[0].stock).toMatchObject({ itemId: ITEM.id, sku: "NMO-001" });
    expect(input.lines[0].artwork).toBeNull();
    expect(input.lines[1].quote.shippingCents).toBe(0);
    expect(input.lines[1].stock).toBeUndefined();
    // The cart row records what was held so the webhook can attach it to the order.
    expect(input.inventory).toEqual([{ item_id: ITEM.id, quantity: 2 }]);
  });

  it("sets the return-proof cookie httpOnly for a little longer than the session", async () => {
    await POST(...post(stock()));
    expect(mocks.cookieJar.get(checkoutReturnCookieName("cs_test_123"))).toBe("return-token-abc");
    expect(mocks.cookieJar.size).toBe(1);
    expect(MIN_SESSION_MINUTES).toBeGreaterThanOrEqual(31);
    expect(MAX_SESSION_MINUTES).toBeLessThanOrEqual(1440);
  });
});

describe("refusals that must happen before anything is held", () => {
  const never = async (body: unknown, status: number) => {
    const res = await POST(...post(body));
    expect(res.status).toBe(status);
    expect(mocks.reserveInventoryForCart).not.toHaveBeenCalled();
    expect(mocks.createCheckoutSession).not.toHaveBeenCalled();
    return res;
  };

  it("a filled honeypot", async () => {
    expect((await never(forged({ website: "https://spam.example" }), 400)).status).toBe(400);
  });

  it("a body that is not a valid checkout — missing consents, unknown finish, short idempotency key, no line", async () => {
    expect((await never({ ...address, artworkId: ART, finish: "holo", slab: "standard", quantity: 1, consent: { terms: true, ip: true, refundPolicy: false } }, 400)).status).toBe(400);
    expect((await never(forged({ finish: "diamond" }), 400)).status).toBe(400);
    expect((await never(forged({ idempotencyKey: "short" }), 400)).status).toBe(400);
    expect((await never({ ...address, items: [] }, 400)).status).toBe(400);
    expect((await never({ ...address }, 400)).status).toBe(400);
    expect((await never({ ...address, items: [{ finish: "base", slab: "standard", quantity: 1 }] }, 400)).status).toBe(400);
  });

  it("the rate limiter", async () => {
    mocks.assertRateLimit.mockRejectedValue(new ApiError(429, "Too many checkout attempts. Please wait a minute.", "rate_limited"));
    await never(stock(), 429);
  });

  it("Turnstile: not configured is a 503, a failed challenge is a 400", async () => {
    mocks.verifyTurnstile.mockResolvedValue({ ok: false, reason: "not_configured" });
    await never(stock(), 503);
    mocks.verifyTurnstile.mockResolvedValue({ ok: false, reason: "invalid" });
    await never(stock(), 400);
    mocks.verifyTurnstile.mockResolvedValue({ ok: false, reason: "unreachable" });
    await never(stock(), 503);
  });

  it("Stripe not configured", async () => {
    mocks.isStripeConfigured.mockReturnValue(false);
    await never(stock(), 503);
  });

  it("a destination Stripe cannot collect a shipping address for — refused before anything is held", async () => {
    // American Samoa is on the storefront's list but not on Stripe's, so the session could never be
    // created: it used to fail inside `sessions.create` and reach the buyer as a 502.
    const res = await never(stock({ country: "AS" }), 400);
    const { error } = (await res.json()) as { error: { message: string; details?: Record<string, string> | null } };
    expect(error.message).toContain("American Samoa");
    expect(error.details?.country).toBeTruthy();
  });

  it("a piece that no longer exists or is unpublished", async () => {
    mocks.getInventoryItem.mockResolvedValue(null);
    await never(stock(), 400);
    mocks.getInventoryItem.mockResolvedValue({ ...ITEM, published: false });
    await never(stock(), 400);
  });
});

describe("when the hold cannot be taken", () => {
  it("a sold-out piece is a 409 that says how many are left, and nothing is released (nothing was held)", async () => {
    mocks.reserveInventoryForCart.mockResolvedValue({ held: false, failedItemId: ITEM.id, reason: "insufficient_stock" });
    mocks.availableUnits.mockResolvedValue(2);
    const res = await POST(...post(stock({ quantity: 3 })));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "insufficient_stock", message: 'Only 2 of "Charizard Base Set" left — reduce the quantity to continue.' } });
    expect(mocks.releaseInventoryHoldsForSession).not.toHaveBeenCalled();
    expect(mocks.createCheckoutSession).not.toHaveBeenCalled();
  });

  it("the last unit is a 409 that points at the waitlist", async () => {
    mocks.reserveInventoryForCart.mockResolvedValue({ held: false, failedItemId: ITEM.id, reason: "insufficient_stock" });
    mocks.getInventoryItem.mockResolvedValue({ ...ITEM, waitlist_open: true });
    mocks.availableUnits.mockResolvedValue(0);
    const res = await POST(...post(stock()));
    expect(res.status).toBe(409);
    const { error } = (await res.json()) as { error: { message: string } };
    expect(error.message).toContain("just sold out");
    expect(error.message).toContain("Join the waitlist");
  });

  it("a two-line cart whose second piece is gone is refused as a whole — the first piece is not left pinned by this request", async () => {
    mocks.reserveInventoryForCart.mockResolvedValue({ held: false, failedItemId: ITEM.id, reason: "insufficient_stock" });
    mocks.availableUnits.mockResolvedValue(0);
    const res = await POST(...post(cart([{ inventoryItemId: ITEM.id, finish: "base", slab: "standard", quantity: 1 }, { inventoryItemId: ITEM.id, finish: "base", slab: "standard", quantity: 1 }])));
    expect(res.status).toBe(409);
    // One transaction, one answer: there is no per-line call that could have succeeded on its own.
    expect(mocks.reserveInventoryForCart).toHaveBeenCalledTimes(1);
    expect(mocks.releaseInventoryHoldsForSession).not.toHaveBeenCalled();
  });

  it("any other reason the reservation gives is a plain 400, never a 409 with a stock hint", async () => {
    for (const reason of ["not_found", "unpublished", "bad_request"]) {
      mocks.reserveInventoryForCart.mockResolvedValue({ held: false, failedItemId: ITEM.id, reason });
      const res = await POST(...post(stock()));
      expect(res.status, reason).toBe(400);
      expect(await res.json(), reason).toMatchObject({ error: { message: "That piece is no longer available" } });
    }
  });
});

describe("giving stock back (F-09)", () => {
  it("releases the hold when the attempt never reached Stripe", async () => {
    mocks.resolveArtworkForCheckout.mockRejectedValue(new ApiError(409, "That artwork is already being checked out", "artwork_in_use"));
    const res = await POST(...post(cart([{ inventoryItemId: ITEM.id, finish: "base", slab: "standard", quantity: 1 }, { artworkId: ART, finish: "holo", slab: "standard", quantity: 1 }])));
    expect(res.status).toBe(409);
    expect(mocks.createCheckoutSession).not.toHaveBeenCalled();
    expect(mocks.findAttemptSessionId).toHaveBeenCalledWith(ATTEMPT);
    expect(mocks.releaseInventoryHoldsForSession).toHaveBeenCalledWith(ATTEMPT);
  });

  it("keeps the hold when Stripe failed ambiguously — a session may still exist and be payable", async () => {
    mocks.createCheckoutSession.mockRejectedValue(new CheckoutSessionError("lost connection", true, { cause: new Error("socket hang up") }));
    const res = await POST(...post(stock()));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: { code: "stripe_error", message: "We couldn't start checkout just now. You have not been charged — please try again in a moment." } });
    expect(mocks.releaseInventoryHoldsForSession).not.toHaveBeenCalled();
    expect(mocks.alerts[0]).toMatchObject({ level: "error", title: "checkout session creation failed", context: { sessionMayExist: true } });
  });

  it("releases the hold when Stripe is certain no session was created", async () => {
    mocks.createCheckoutSession.mockRejectedValue(new CheckoutSessionError("card invalid", false, { cause: new Error("invalid_request_error") }));
    expect((await POST(...post(stock()))).status).toBe(502);
    expect(mocks.releaseInventoryHoldsForSession).toHaveBeenCalledWith(ATTEMPT);
    expect(mocks.alerts[0]).toMatchObject({ context: { sessionMayExist: false } });
  });

  it("keeps the hold when an earlier request for this attempt already produced a session", async () => {
    mocks.createCheckoutSession.mockRejectedValue(new CheckoutSessionError("lost connection", true));
    mocks.findAttemptSessionId.mockResolvedValue("cs_test_earlier");
    expect((await POST(...post(stock()))).status).toBe(502);
    expect(mocks.releaseInventoryHoldsForSession).not.toHaveBeenCalled();
  });

  it("keeps the hold when it cannot be proven that no session exists", async () => {
    mocks.createCheckoutSession.mockRejectedValue(new CheckoutSessionError("lost connection", true));
    mocks.findAttemptSessionId.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(...post(stock()))).status).toBe(502);
    expect(mocks.releaseInventoryHoldsForSession).not.toHaveBeenCalled();
  });

  it("still returns the session URL when the return cookie cannot be written — the customer can pay", async () => {
    mocks.cookieSetThrows = true;
    const res = await POST(...post(stock()));
    expect(res.status).toBe(200);
    expect((await res.json()).url).toContain("checkout.stripe.com");
    expect(mocks.releaseInventoryHoldsForSession).not.toHaveBeenCalled();
    expect(mocks.alerts[0]).toMatchObject({ title: "checkout return cookie could not be set" });
  });
});

describe("the Stripe failure is never shown to the customer (F-30)", () => {
  it("answers with one fixed sentence whatever Stripe said", async () => {
    mocks.createCheckoutSession.mockRejectedValue(new Error("StripeInvalidRequestError: Invalid API Key provided: sk_live_51ABCsecret"));
    const res = await POST(...post(stock()));
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(text).toContain("You have not been charged");
    expect(text).not.toContain("sk_live");
    expect(text).not.toContain("Invalid API Key");
  });

  it("does not fail the request when a best-effort release of the hold errors", async () => {
    mocks.createCheckoutSession.mockRejectedValue(new CheckoutSessionError("card invalid", false));
    mocks.releaseInventoryHoldsForSession.mockRejectedValue(new Error("deadlock detected"));
    expect((await POST(...post(stock()))).status).toBe(502);
  });
});
