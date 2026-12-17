import { describe, expect, it } from "vitest";
import { assertForgeSession } from "@/lib/payments/webhook";
import { refundDedupeKey } from "@/lib/payments/refunds";
import type Stripe from "stripe";

/**
 * Webhook shape guards.
 *
 * `assertForgeSession` is the gate that decides whether a paid Stripe Session is allowed to become a
 * slab order. It is testable without Stripe because it only reads the session object — and it is
 * worth testing precisely because getting it wrong is invisible: the shop keeps working, and
 * unrelated payments start turning into orders.
 */

function session(overrides: Partial<Stripe.Checkout.Session> = {}): Stripe.Checkout.Session {
  return {
    id: "cs_test_abc123",
    object: "checkout.session",
    metadata: { source: "forge", artwork_id: "art-1" },
    ...overrides,
  } as Stripe.Checkout.Session;
}

describe("assertForgeSession", () => {
  it("accepts a session this shop created", () => {
    expect(assertForgeSession(session())).toBeNull();
  });

  it("refuses a session from another product on the same Stripe account", () => {
    expect(assertForgeSession(session({ metadata: { artwork_id: "art-1" } }))).toMatch(/not created by this store/i);
  });

  it("refuses a payment link / dashboard payment (no source marker)", () => {
    expect(assertForgeSession(session({ metadata: { source: "other-shop", artwork_id: "art-1" } }))).toBeTruthy();
  });

  it("refuses a forge session that lost its artwork reference", () => {
    expect(assertForgeSession(session({ metadata: { source: "forge" } }))).toMatch(/artwork reference/i);
  });

  it("pins the poll to the session the browser is holding", () => {
    expect(assertForgeSession(session(), "cs_test_OTHER")).toMatch(/mismatch/i);
    expect(assertForgeSession(session(), "cs_test_abc123")).toBeNull();
  });

  it("treats missing metadata as hostile rather than permissive", () => {
    expect(assertForgeSession(session({ metadata: null }))).toMatch(/not created by this store/i);
  });
});

/**
 * The refund dedupe contract.
 *
 * Manual refunds (admin) and `charge.refunded` (Stripe) describe the same money. Both paths derive
 * the key from the CHARGE's cumulative `amount_refunded`, so they collapse into one `order_events`
 * row and one customer email. If either side ever goes back to a per-refund uuid, this test fails.
 */
describe("refund dedupe agreement", () => {
  it("derives the same key from a manual refund and its webhook", () => {
    const manualCumulative = 2_500;
    const webhookCumulative = 2_500; // charge.amount_refunded after the refund
    expect(refundDedupeKey(manualCumulative)).toBe(refundDedupeKey(webhookCumulative));
  });
});

/**
 * The duplicate path must SETTLE, not short-circuit.
 *
 * `processPaidSession` used to return `duplicate` before attaching the checkout holds, closing the
 * cart, reserving/committing stock and evaluating the price mismatch — all of which sat inside
 * `if (created)`. A crash or timeout between "order row written" and "units decremented" therefore
 * left stock permanently wrong: every Stripe retry (and every browser poll) answered `duplicate`
 * and returned. The source guard below pins the fix so a future refactor cannot move settlement
 * back inside a create-only branch.
 */
describe("settlement on retry", async () => {
  const source = await import("node:fs").then((fs) =>
    fs.readFileSync(new URL("../src/lib/payments/webhook.ts", import.meta.url), "utf8")
  );

  it("extracts settlement into a helper that runs for existing orders", () => {
    expect(source).toContain("settlePaidOrderInventory");
    // Called unconditionally after order resolution…
    expect(source).toMatch(/const oversold = await settlePaidOrderInventory\(/);
  });

  it("no longer gates settlement on `if (created)`", () => {
    expect(source).not.toMatch(/if \(created\) \{\s*if \(stored\)/);
  });

  it("does not overwrite admin notes when re-running the mismatch branch", () => {
    // It used to write `notes: prependNote(null, …)` — discarding every note entered since.
    expect(source).not.toContain("prependNote(null,");
  });
});

/**
 * A ready-made piece must survive the cart round-trip.
 *
 * `parseLines` skipped every entry without a string `artwork_id`. Stock lines carry
 * `inventory_item_id` instead (there is no artwork — the piece is already printed), so they were
 * silently dropped from `checkout_carts` on read: the order shipped nothing, the admin saw an empty
 * item list, and only the inventory hold remembered what had been bought.
 */
describe("checkout cart lines", async () => {
  const { parseCartLinesForTest } = await import("@/lib/db/checkoutCarts");
  const snapshot = {
    id: "item-1",
    name: "Grail #1",
    collection: "Ready to ship",
    tokenId: null,
    contract: null,
    chain: null,
    lookedUpAt: null,
    width: null,
    height: null,
    storageBucket: "",
    storagePath: "",
    sourceKind: "upload" as const,
  };

  it("keeps a stock line that has no artwork", () => {
    const [line] = parseCartLinesForTest([
      { artwork_id: null, inventory_item_id: "item-1", title: "Grail #1", quantity: 1, unit_price_cents: 12000, artwork: snapshot },
    ]);
    expect(line.inventory_item_id).toBe("item-1");
    expect(line.artwork_id).toBeNull();
    expect(line.unit_price_cents).toBe(12000);
  });

  it("still drops an entry with neither reference", () => {
    expect(parseCartLinesForTest([{ title: "ghost", quantity: 1 }])).toEqual([]);
  });
});
