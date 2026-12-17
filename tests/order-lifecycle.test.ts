import { describe, expect, it } from "vitest";
import { ORDER_TRANSITIONS, canTransition, explainTransition, isPreShipment, isTerminal, label, nextStatuses } from "@/lib/orders/machine";
import { refundDedupeKey } from "@/lib/payments/refunds";
import { refundableRemaining } from "@/lib/db/orders";
import { escapeCsvCell, ordersToCsv } from "@/lib/csv";
import { checkoutFingerprint, shippingRateLabel, stripeIdempotencyKey } from "@/lib/payments/checkout";
import type { OrderRow } from "@/lib/db/database.types";

const ALL = ["received", "in_design", "in_production", "shipped", "delivered", "cancelled"] as const;

describe("order state machine", () => {
  it("never moves backwards", () => {
    const order = ["received", "in_design", "in_production", "shipped", "delivered"] as const;
    for (let i = 0; i < order.length; i++) {
      for (let j = 0; j < i; j++) {
        expect(canTransition(order[i], order[j])).toBe(false);
      }
    }
  });

  it("allows the forward path and a skip straight to production", () => {
    expect(canTransition("received", "in_design")).toBe(true);
    expect(canTransition("received", "in_production")).toBe(true);
    expect(canTransition("in_design", "in_production")).toBe(true);
    expect(canTransition("in_production", "shipped")).toBe(true);
    expect(canTransition("shipped", "delivered")).toBe(true);
  });

  it("treats delivered and cancelled as terminal", () => {
    for (const status of ["delivered", "cancelled"] as const) {
      expect(isTerminal(status)).toBe(true);
      expect(nextStatuses(status)).toEqual([]);
      for (const target of ALL) {
        if (target === status) continue;
        expect(canTransition(status, target)).toBe(false);
      }
    }
  });

  it("lets any unshipped-but-live order be cancelled, but not a delivered one", () => {
    for (const status of ["received", "in_design", "in_production", "shipped"] as const) {
      expect(canTransition(status, "cancelled")).toBe(true);
    }
    expect(canTransition("delivered", "cancelled")).toBe(false);
  });

  it("treats a no-op as allowed (idempotent re-saves)", () => {
    for (const status of ALL) expect(canTransition(status, status)).toBe(true);
  });

  it("is symmetric with the table it advertises", () => {
    for (const from of ALL) {
      expect(nextStatuses(from)).toEqual([...ORDER_TRANSITIONS[from]]);
    }
  });

  it("explains a refusal in words an admin can act on", () => {
    expect(explainTransition("delivered", "received")).toMatch(/can't move again/i);
    expect(explainTransition("received", "delivered")).toMatch(/can only move to/i);
    expect(label("in_production")).toBe("In production");
  });

  it("knows which statuses still need making", () => {
    expect(isPreShipment("received")).toBe(true);
    expect(isPreShipment("in_production")).toBe(true);
    expect(isPreShipment("shipped")).toBe(false);
  });
});

describe("refund accounting", () => {
  const order = (total: number, refunded: number) => ({ total_cents: total, refunded_cents: refunded }) as OrderRow;

  it("caps at what is left, not the order total", () => {
    expect(refundableRemaining(order(10_000, 0))).toBe(10_000);
    expect(refundableRemaining(order(10_000, 2_500))).toBe(7_500);
    expect(refundableRemaining(order(10_000, 10_000))).toBe(0);
  });

  it("never reports a negative remainder even if the data drifts", () => {
    expect(refundableRemaining(order(10_000, 12_000))).toBe(0);
  });

  it("uses the CUMULATIVE refunded amount as the dedupe key", () => {
    // A manual refund and the charge.refunded webhook for the same money must collapse onto ONE key.
    expect(refundDedupeKey(2_500)).toBe("refund:2500");
    expect(refundDedupeKey(2_500)).toBe(refundDedupeKey(2_500));
    expect(refundDedupeKey(5_000)).not.toBe(refundDedupeKey(2_500));
  });
});

describe("CSV export", () => {
  it("neutralises every formula lead-in", () => {
    for (const payload of ["=1+1", "+1", "-1", "@SUM(A1)", "  =HYPERLINK(\"http://x\")"]) {
      // A quoted cell begins with `"`, so the apostrophe can sit just inside the quotes — what must
      // hold is that the apostrophe is the first thing a spreadsheet sees.
      const unquoted = escapeCsvCell(payload).replace(/^"/, "").replace(/"$/, "").replace(/""/g, '"');
      expect(unquoted.startsWith("'")).toBe(true);
    }
  });

  it("never emits a cell a spreadsheet would execute", () => {
    // Strip the CSV quoting, then assert nothing dangerous survives at the start of the payload.
    const dangerous = /^[=+\-@\t\r]/;
    for (const payload of ["=1+1", "+1", "-1", "@SUM(A1)", "\tcmd|' /C calc'!A0", "\r=1+1", "  =1+1"]) {
      const cell = escapeCsvCell(payload).replace(/^"|"$/g, "").replace(/""/g, '"');
      expect(dangerous.test(cell.trimStart())).toBe(false);
    }
  });

  it("quotes values containing separators and escapes quotes", () => {
    expect(escapeCsvCell('Nemo, "the" founder')).toBe('"Nemo, ""the"" founder"');
  });

  it("leaves ordinary text alone", () => {
    expect(escapeCsvCell("Nemo Rios")).toBe("Nemo Rios");
    expect(escapeCsvCell(42)).toBe("42");
    expect(escapeCsvCell(null)).toBe("");
  });

  it("strips Unicode line separators that break spreadsheet rows", () => {
    const value = escapeCsvCell("a\u2028b\u2029c");
    expect(value).not.toContain("\u2028");
    expect(value).not.toContain("\u2029");
  });

  it("produces a complete file with a BOM and a header row", () => {
    const row = {
      order_number: "NMO-1",
      created_at: "2026-12-01T00:00:00.000Z",
      status: "received",
      payment_status: "paid",
      customer_name: "=HYPERLINK(\"http://x\")",
      email: "a@b.co",
      phone: null,
      ship_to: { line1: "1 Main", city: "Town", postal: "12345", country: "US", state: "CA" },
      country: "US",
      shipping_carrier: null,
      tracking_number: null,
      tracking_url: null,
      subtotal_cents: 2500,
      shipping_cents: 0,
      tax_cents: 200,
      total_cents: 2700,
      refunded_cents: 0,
      stripe_session_id: null,
      stripe_payment_intent_id: null,
    } as unknown as OrderRow;
    const csv = ordersToCsv([row]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.split("\r\n").length).toBeGreaterThanOrEqual(3);
    expect(csv).toContain("'=HYPERLINK");
  });
});

describe("stripe idempotency key", () => {
  const base = {
    customer: { email: "a@b.co", name: "A", phone: null, address: { name: "A", line1: "1 Main", line2: null, city: "Town", state: null, postal: "12345", country: "US", phone: null } },
    consent: { acceptedAt: "now", ipHash: null },
    idempotencyKey: "attempt-1234567890",
    lines: [{ quote: { input: { finish: "holo", subFinish: "plain", slab: "standard", quantity: 1 }, totalCents: 2500 }, artwork: { row: { id: "art-1" } } }],
  };

  it("is stable for an unchanged attempt (double-submit dedupes)", () => {
    const a = stripeIdempotencyKey(base.idempotencyKey, checkoutFingerprint(base as never));
    const b = stripeIdempotencyKey(base.idempotencyKey, checkoutFingerprint(base as never));
    expect(a).toBe(b);
  });

  it("changes when the customer edits the cart (no 502 on retry)", () => {
    const edited = { ...base, lines: [{ ...base.lines[0], quote: { input: { ...base.lines[0].quote.input, quantity: 2 }, totalCents: 5000 } }] };
    expect(checkoutFingerprint(edited as never)).not.toBe(checkoutFingerprint(base as never));
  });

  it("changes when the address changes", () => {
    const moved = { ...base, customer: { ...base.customer, address: { ...base.customer.address, postal: "99999" } } };
    expect(checkoutFingerprint(moved as never)).not.toBe(checkoutFingerprint(base as never));
  });

  it("produces a short stable hex fingerprint", () => {
    expect(checkoutFingerprint(base as never)).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("shipping rate label", () => {
  const quote = (kind: "free" | "international", label: string) =>
    ({ shippingKind: kind, shippingLabel: label }) as Parameters<typeof shippingRateLabel>[0];

  it("names the actual destination instead of always 'United States'", () => {
    expect(shippingRateLabel(quote("free", "Free US shipping"), "CA")).toContain("Canada");
    expect(shippingRateLabel(quote("free", "Free US shipping"), "CA")).not.toContain("United States");
  });

  it("labels an international order with its country and rate kind", () => {
    expect(shippingRateLabel(quote("international", "International"), "JP")).toContain("Japan");
  });
});
