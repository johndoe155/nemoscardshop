import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Admin API routes, exercised as routes: real `adminRoute` / `requireOwnerApi` / `requireAdminApi`
 * and real Zod schemas, with only the session lookup, the admin row and the service layer replaced.
 *
 * The three regressions this file exists for were all "the screen sends something the endpoint does
 * not accept, or the endpoint allows something the screen should not offer":
 *   • F-03 — the refund control offered a reason the schema rejected, so every refund failed;
 *   • F-04 — settings could not be saved from the UI at all;
 *   • F-05 — tracking was written with `status: "shipped"` and the database trigger rejected it.
 * A test at this level (request in, status code out) catches that class without a browser.
 */

const mocks = vi.hoisted(() => ({
  session: null as null | { sub: string; email: string; name: string; role: "owner" | "staff"; via: string; jti: string },
  adminRow: null as null | Record<string, unknown>,
  getOrderRow: vi.fn(),
  refundOrderAndRecord: vi.fn(),
  setTracking: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  listAdminDirectory: vi.fn(),
  writeAudit: vi.fn(),
  deferred: [] as Array<() => unknown>,
  alerts: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: (fn: () => unknown) => void mocks.deferred.push(fn) };
});
vi.mock("@/lib/observability", () => ({ reportAlert: async (input: Record<string, unknown>) => void mocks.alerts.push(input) }));
// Only the two lookups `guard.ts` performs are replaced — the guard itself is the code under test.
vi.mock("@/lib/auth/session", () => ({ getSession: async () => mocks.session }));
vi.mock("@/lib/db/admins", () => ({
  getAdmin: async () => mocks.adminRow,
  listAdminDirectory: mocks.listAdminDirectory,
}));
vi.mock("@/lib/db/orders", () => ({ getOrderRow: mocks.getOrderRow }));
vi.mock("@/lib/orders/service", () => ({ refundOrderAndRecord: mocks.refundOrderAndRecord, setTracking: mocks.setTracking }));
vi.mock("@/lib/db/settings", () => ({ getSettings: mocks.getSettings, updateSettings: mocks.updateSettings }));
vi.mock("@/lib/db/audit", () => ({ writeAudit: mocks.writeAudit }));

import { POST as refund } from "@/app/api/admin/orders/[id]/refund/route";
import { POST as tracking } from "@/app/api/admin/orders/[id]/tracking/route";
import { GET as settingsGet, PATCH as settingsPatch } from "@/app/api/admin/settings/route";

const ORDER = { id: "order-1", order_number: "NMO-ABC123", status: "in_production", total_cents: 12_000, refunded_cents: 0 };
const SETTINGS = { productionDaysMin: 7, productionDaysMax: 12, partnershipResponseHours: 48, supportEmail: "support@nemoscardshop.us", freeShippingCountries: ["US"], internationalShippingCents: 4500 };

const owner = () => {
  mocks.session = { sub: "admin-1", email: "owner@nemoscardshop.us", name: "Owner", role: "owner", via: "magic-link", jti: "jti-1" };
  mocks.adminRow = { id: "admin-1", email: "owner@nemoscardshop.us", display_name: "Owner", role: "owner", is_active: true, totp_enabled: true };
};
const staff = () => {
  mocks.session = { sub: "admin-2", email: "staff@nemoscardshop.us", name: "Staff", role: "staff", via: "magic-link", jti: "jti-2" };
  mocks.adminRow = { id: "admin-2", email: "staff@nemoscardshop.us", display_name: "Staff", role: "staff", is_active: true, totp_enabled: false };
};

const ctx = { params: Promise.resolve({ id: "order-1" }) };
const post = (path: string, body?: unknown) =>
  new Request(`https://shop.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
const patch = (path: string, body: unknown) =>
  new Request(`https://shop.test${path}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.deferred.length = 0;
  mocks.alerts.length = 0;
  owner();
  mocks.getOrderRow.mockResolvedValue(ORDER);
  mocks.refundOrderAndRecord.mockResolvedValue({ refund: { id: "re_1", amountCents: 2500 }, order: { ...ORDER, refunded_cents: 2500 } });
  mocks.setTracking.mockResolvedValue({ order: { ...ORDER, status: "shipped", tracking_number: "9205590164917312751089" } });
  mocks.getSettings.mockResolvedValue(SETTINGS);
  mocks.updateSettings.mockImplementation(async (input: Record<string, unknown>) => ({ ...SETTINGS, ...input }));
  mocks.listAdminDirectory.mockResolvedValue([{ id: "admin-1", email: "owner@nemoscardshop.us", role: "owner", isActive: true, totpEnabled: true }]);
});

describe("admin authorization", () => {
  it("answers 401 without a session", async () => {
    mocks.session = null;
    expect((await refund(post("/api/admin/orders/order-1/refund", {}), ctx)).status).toBe(401);
    expect((await tracking(post("/api/admin/orders/order-1/tracking", { carrier: "usps", trackingNumber: "9205590164917312751089" }), ctx)).status).toBe(401);
    expect((await settingsPatch(patch("/api/admin/settings", SETTINGS), {} as never)).status).toBe(401);
    expect(mocks.refundOrderAndRecord).not.toHaveBeenCalled();
    expect(mocks.setTracking).not.toHaveBeenCalled();
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("re-reads the admin row: a deactivated account, or one whose email changed, is signed out", async () => {
    owner();
    mocks.adminRow = { ...(mocks.adminRow as Record<string, unknown>), is_active: false };
    expect((await refund(post("/api/admin/orders/order-1/refund", {}), ctx)).status).toBe(401);

    owner();
    mocks.adminRow = { ...(mocks.adminRow as Record<string, unknown>), email: "someone-else@nemoscardshop.us" };
    expect((await refund(post("/api/admin/orders/order-1/refund", {}), ctx)).status).toBe(401);

    owner();
    mocks.adminRow = null;
    expect((await refund(post("/api/admin/orders/order-1/refund", {}), ctx)).status).toBe(401);
    expect(mocks.refundOrderAndRecord).not.toHaveBeenCalled();
  });

  it("lets staff work orders but not move money or shop settings", async () => {
    staff();
    const staffRefund = await refund(post("/api/admin/orders/order-1/refund", { amountCents: 100 }), ctx);
    expect(staffRefund.status).toBe(403);
    expect(await staffRefund.json()).toMatchObject({ error: { message: "Only the shop owner can do that" } });

    const staffSettings = await settingsPatch(patch("/api/admin/settings", SETTINGS), {} as never);
    expect(staffSettings.status).toBe(403);

    const staffTracking = await tracking(post("/api/admin/orders/order-1/tracking", { carrier: "usps", trackingNumber: "9205590164917312751089" }), ctx);
    expect(staffTracking.status).toBe(200);
    expect(mocks.refundOrderAndRecord).not.toHaveBeenCalled();
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("does not trust the role in the cookie over the role on the row", async () => {
    // A cookie minted while this account was an owner must not survive a demotion.
    mocks.session = { sub: "admin-2", email: "staff@nemoscardshop.us", name: "Staff", role: "owner", via: "magic-link", jti: "jti-old" };
    mocks.adminRow = { id: "admin-2", email: "staff@nemoscardshop.us", display_name: "Staff", role: "staff", is_active: true, totp_enabled: false };
    expect((await refund(post("/api/admin/orders/order-1/refund", {}), ctx)).status).toBe(403);
  });

  it("tells the settings screen whether the viewer may save", async () => {
    staff();
    const staffView = await settingsGet(new Request("https://shop.test/api/admin/settings"), {} as never);
    expect(staffView.status).toBe(200);
    expect(await staffView.json()).toMatchObject({ canManage: false, viewer: { id: "admin-2", role: "staff" }, admins: [{ email: "owner@nemoscardshop.us" }] });

    owner();
    expect(await (await settingsGet(new Request("https://shop.test/api/admin/settings"), {} as never)).json()).toMatchObject({ canManage: true });
  });
});

describe("POST /api/admin/orders/:id/refund (F-03)", () => {
  it("accepts every reason the screen offers", async () => {
    for (const reason of ["requested_by_customer", "duplicate", "fraudulent", "abandoned"]) {
      const res = await refund(post("/api/admin/orders/order-1/refund", { amountCents: 2500, reason, note: "partial" }), ctx);
      expect(res.status, reason).toBe(200);
      expect(mocks.refundOrderAndRecord).toHaveBeenLastCalledWith(
        ORDER,
        { amountCents: 2500, reason, note: "partial" },
        { admin: expect.objectContaining({ id: "admin-1" }), ipHash: expect.stringMatching(/^[0-9a-f]{64}$/) }
      );
    }
  });

  it("accepts a full refund with no amount and no reason", async () => {
    expect((await refund(post("/api/admin/orders/order-1/refund", {}), ctx)).status).toBe(200);
    expect(mocks.refundOrderAndRecord).toHaveBeenCalledWith(ORDER, { amountCents: undefined, reason: undefined, note: undefined }, expect.anything());
  });

  it("rejects the reason the screen used to send, and any other value the schema does not list", async () => {
    for (const reason of ["customer_request", "requested-by-customer", "other", ""]) {
      const res = await refund(post("/api/admin/orders/order-1/refund", { amountCents: 2500, reason }), ctx);
      expect(res.status, reason).toBe(400);
      expect(await res.json(), reason).toMatchObject({ error: { details: { reason: expect.any(String) } } });
    }
    expect(mocks.refundOrderAndRecord).not.toHaveBeenCalled();
  });

  it("rejects an amount that is not a positive whole number of cents", async () => {
    for (const amountCents of [0, -500, 12.5, "abc", null]) {
      expect((await refund(post("/api/admin/orders/order-1/refund", { amountCents }), ctx)).status, String(amountCents)).toBe(400);
    }
    expect(mocks.refundOrderAndRecord).not.toHaveBeenCalled();
  });

  it("rejects a malformed or missing body, and an unknown order", async () => {
    expect((await refund(post("/api/admin/orders/order-1/refund", "{not json"), ctx)).status).toBe(400);
    expect((await refund(post("/api/admin/orders/order-1/refund"), ctx)).status).toBe(400);
    mocks.getOrderRow.mockResolvedValue(null);
    expect((await refund(post("/api/admin/orders/order-1/refund", {}), ctx)).status).toBe(404);
  });

  it("returns 500 with a generic message and an alert when Stripe fails — and never the Stripe text", async () => {
    mocks.refundOrderAndRecord.mockRejectedValue(new Error("StripeInvalidRequestError: charge ch_123 has already been refunded"));
    const res = await refund(post("/api/admin/orders/order-1/refund", {}), ctx);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("ch_123");
    await Promise.all(mocks.deferred.map((fn) => fn()));
    expect(mocks.alerts).toHaveLength(1);
    expect(mocks.alerts[0]).toMatchObject({ level: "error", context: { method: "POST", path: "/api/admin/orders/order-1/refund" } });
  });
});

describe("PATCH /api/admin/settings (F-04)", () => {
  // Exactly what SettingsForm.tsx sends.
  const form = {
    productionDaysMin: 5,
    productionDaysMax: 9,
    partnershipResponseHours: 24,
    supportEmail: "help@nemoscardshop.us",
    freeShippingCountries: "us, ca",
    internationalShippingCents: 6000,
  };

  it("saves the form payload and normalises the country list", async () => {
    const res = await settingsPatch(patch("/api/admin/settings", form), {} as never);
    expect(res.status).toBe(200);
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      productionDaysMin: 5,
      productionDaysMax: 9,
      partnershipResponseHours: 24,
      supportEmail: "help@nemoscardshop.us",
      freeShippingCountries: ["US", "CA"],
      internationalShippingCents: 6000,
    });
    expect(mocks.writeAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "settings.update", entityType: "settings" }));
  });

  it("accepts the numbers as strings (a form post) and coerces them", async () => {
    const res = await settingsPatch(patch("/api/admin/settings", { ...form, productionDaysMin: "5", productionDaysMax: "9", internationalShippingCents: "6000" }), {} as never);
    expect(res.status).toBe(200);
    expect(mocks.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ productionDaysMin: 5, productionDaysMax: 9, internationalShippingCents: 6000 }));
  });

  it("refuses values that would break the shop's promises", async () => {
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ ...form, productionDaysMin: 12, productionDaysMax: 9 }, "productionDaysMax"],
      [{ ...form, productionDaysMin: -1 }, "productionDaysMin"],
      [{ ...form, productionDaysMax: 0 }, "productionDaysMax"],
      [{ ...form, partnershipResponseHours: 0 }, "partnershipResponseHours"],
      [{ ...form, supportEmail: "not-an-email" }, "supportEmail"],
      [{ ...form, freeShippingCountries: "US, ZZ" }, "freeShippingCountries"],
      [{ ...form, freeShippingCountries: "" }, "freeShippingCountries"],
      [{ ...form, internationalShippingCents: -1 }, "internationalShippingCents"],
    ];
    for (const [body, field] of bad) {
      const res = await settingsPatch(patch("/api/admin/settings", body), {} as never);
      expect(res.status, field).toBe(400);
      expect(await res.json(), field).toMatchObject({ error: { details: { [field]: expect.any(String) } } });
    }
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("refuses a payload that is missing a field the form always sends", async () => {
    const { supportEmail: _omitted, ...incomplete } = form;
    expect((await settingsPatch(patch("/api/admin/settings", incomplete), {} as never)).status).toBe(400);
  });
});

describe("POST /api/admin/orders/:id/tracking", () => {
  it("passes the carrier and number to the service, which owns the shipping rules", async () => {
    const res = await tracking(post("/api/admin/orders/order-1/tracking", { carrier: "usps", trackingNumber: "9205590164917312751089" }), ctx);
    expect(res.status).toBe(200);
    expect(mocks.setTracking).toHaveBeenCalledWith(ORDER, { carrier: "usps", trackingNumber: "9205590164917312751089" }, { admin: expect.objectContaining({ id: "admin-1" }), ipHash: expect.any(String) });
  });

  it("rejects a number that is too short to be real, and an unknown order", async () => {
    expect((await tracking(post("/api/admin/orders/order-1/tracking", { carrier: "usps", trackingNumber: "123" }), ctx)).status).toBe(400);
    expect((await tracking(post("/api/admin/orders/order-1/tracking", { carrier: "x", trackingNumber: "9205590164917312751089" }), ctx)).status).toBe(400);
    expect(mocks.setTracking).not.toHaveBeenCalled();

    mocks.getOrderRow.mockResolvedValue(null);
    expect((await tracking(post("/api/admin/orders/order-1/tracking", { carrier: "usps", trackingNumber: "9205590164917312751089" }), ctx)).status).toBe(404);
  });

  it("turns the service's 409 into the same 409 for the screen", async () => {
    const { ApiError } = await import("@/lib/api/http");
    mocks.setTracking.mockRejectedValue(new ApiError(409, "This order is still in design. Move it to In production before adding tracking.", "not_ready_to_ship"));
    const res = await tracking(post("/api/admin/orders/order-1/tracking", { carrier: "usps", trackingNumber: "9205590164917312751089" }), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "not_ready_to_ship" } });
  });
});
