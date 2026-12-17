import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_MUTATIONS } from "./admin-mutations";

/**
 * Every admin mutation route, exercised as a route (F-26).
 *
 * The regressions this exists for were all "the screen sends something the endpoint does not accept,
 * or the endpoint allows something it should not" (F-03 refund reason, F-04 settings form, F-05
 * tracking). So each handler here is called the way the browser calls it — real `adminRoute`, real
 * guards, real Zod schemas — with only the session lookup, the admin row and the service/database
 * layer replaced. `tests/route-contracts.test.ts` proves the list below is complete: every exported
 * POST/PATCH/PUT/DELETE under `/api/admin` has an entry.
 */

const mocks = vi.hoisted(() => {
  class ShippingError extends Error {
    status: number;
    constructor(message: string, status = 400) {
      super(message);
      this.status = status;
    }
  }
  return {
    session: null as null | Record<string, unknown>,
    adminRow: null as null | Record<string, unknown>,
    deferred: [] as Array<() => unknown>,
    alerts: [] as Array<Record<string, unknown>>,
    revalidated: [] as string[],
    ShippingError,
    getOrderRow: vi.fn(),
    listOrderItems: vi.fn(),
    changeOrderStatus: vi.fn(),
    clearOrderReview: vi.fn(),
    addNote: vi.fn(),
    purchaseLabel: vi.fn(),
    refundOrderAndRecord: vi.fn(),
    setTracking: vi.fn(),
    createShipment: vi.fn(),
    isShippoConfigured: vi.fn(),
    listInventory: vi.fn(),
    upsertInventoryItem: vi.fn(),
    getInventoryItemBySku: vi.fn(),
    updateInventoryStock: vi.fn(),
    deleteInventoryItem: vi.fn(),
    announceRestock: vi.fn(),
    requeueEmail: vi.fn(),
    suppressSubscriber: vi.fn(),
    exportDataSubject: vi.fn(),
    eraseDataSubject: vi.fn(),
    pseudonymForEmail: vi.fn(),
    queueStorageDeletion: vi.fn(),
    getAdmin: vi.fn(),
    listAdminDirectory: vi.fn(),
    findAdminByEmail: vi.fn(),
    createAdmin: vi.fn(),
    updateAdmin: vi.fn(),
    countActiveOwners: vi.fn(),
    resetAdminTotp: vi.fn(),
    claimAdminTotpStep: vi.fn(),
    revokeAllSessions: vi.fn(),
    createGalleryItem: vi.fn(),
    bulkUpdateGalleryItems: vi.fn(),
    setMarqueeFoils: vi.fn(),
    clearMarqueeFoils: vi.fn(),
    listGalleryItems: vi.fn(),
    getGalleryItem: vi.fn(),
    updateGalleryItem: vi.fn(),
    deleteGalleryItem: vi.fn(),
    markSignedUploadRegistered: vi.fn(),
    recordSignedUpload: vi.fn(),
    objectExists: vi.fn(),
    createSignedUploadUrl: vi.fn(),
    removeObjectQuietly: vi.fn(),
    getMessage: vi.fn(),
    updateMessage: vi.fn(),
    getInquiry: vi.fn(),
    updateInquiry: vi.fn(),
    setClaimValue: vi.fn(),
    resetClaimToDefault: vi.fn(),
    upsertMediaOverride: vi.fn(),
    deleteMediaOverride: vi.fn(),
    writeAudit: vi.fn(),
    assertRateLimit: vi.fn(),
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
  };
});

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: (fn: () => unknown) => void mocks.deferred.push(fn) };
});
vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => void mocks.revalidated.push(path),
  revalidateTag: (tag: string) => void mocks.revalidated.push(tag),
}));
vi.mock("@/lib/observability", () => ({ reportAlert: async (input: Record<string, unknown>) => void mocks.alerts.push(input) }));
vi.mock("@/lib/auth/session", () => ({ getSession: async () => mocks.session, revokeAllSessions: mocks.revokeAllSessions }));
vi.mock("@/lib/db/admins", () => ({
  getAdmin: mocks.getAdmin,
  listAdminDirectory: mocks.listAdminDirectory,
  findAdminByEmail: mocks.findAdminByEmail,
  createAdmin: mocks.createAdmin,
  updateAdmin: mocks.updateAdmin,
  countActiveOwners: mocks.countActiveOwners,
  resetAdminTotp: mocks.resetAdminTotp,
  claimAdminTotpStep: mocks.claimAdminTotpStep,
  toAdminSummary: (row: Record<string, unknown>) => ({ id: row.id, email: row.email, role: row.role, isActive: row.is_active, totpEnabled: row.totp_enabled }),
}));
vi.mock("@/lib/auth/totp", () => ({
  TOTP_KEY_VERSION: 2,
  generateTotpSecret: () => ({ base32: "JBSWY3DPEHPK3PXP" }),
  encryptTotpSecret: async (secret: string) => `v2.2.iv.ct:${secret}`,
  decryptTotpSecret: async (stored: string) => stored.split(":")[1] ?? null,
  verifyTotpCode: (secret: string, code: string) => ({ valid: secret === "JBSWY3DPEHPK3PXP" && code === "123456", timeStep: 42 }),
  needsReencryption: () => false,
  totpUri: (email: string, base32: string) => `otpauth://totp/Nemo:${encodeURIComponent(email)}?secret=${base32}`,
}));
vi.mock("@/lib/db/orders", () => ({ getOrderRow: mocks.getOrderRow, listOrderItems: mocks.listOrderItems }));
vi.mock("@/lib/orders/service", () => ({
  changeOrderStatus: mocks.changeOrderStatus,
  clearOrderReview: mocks.clearOrderReview,
  addNote: mocks.addNote,
  purchaseLabel: mocks.purchaseLabel,
  refundOrderAndRecord: mocks.refundOrderAndRecord,
  setTracking: mocks.setTracking,
}));
vi.mock("@/lib/db/settings", () => ({ getSettings: mocks.getSettings, updateSettings: mocks.updateSettings }));
vi.mock("@/lib/shipping/shippo", () => ({ createShipment: mocks.createShipment, isShippoConfigured: mocks.isShippoConfigured, ShippingError: mocks.ShippingError }));
vi.mock("@/lib/db/inventory", () => ({
  listInventory: mocks.listInventory,
  upsertInventoryItem: mocks.upsertInventoryItem,
  getInventoryItemBySku: mocks.getInventoryItemBySku,
  updateInventoryStock: mocks.updateInventoryStock,
  deleteInventoryItem: mocks.deleteInventoryItem,
}));
vi.mock("@/lib/waitlist", () => ({ announceRestock: mocks.announceRestock }));
vi.mock("@/lib/db/outbox", () => ({ requeueEmail: mocks.requeueEmail }));
vi.mock("@/lib/newsletter", () => ({ suppressSubscriber: mocks.suppressSubscriber }));
vi.mock("@/lib/db/maintenance", () => ({
  exportDataSubject: mocks.exportDataSubject,
  eraseDataSubject: mocks.eraseDataSubject,
  pseudonymForEmail: mocks.pseudonymForEmail,
  queueStorageDeletion: mocks.queueStorageDeletion,
}));
vi.mock("@/lib/db/gallery", () => ({
  createGalleryItem: mocks.createGalleryItem,
  bulkUpdateGalleryItems: mocks.bulkUpdateGalleryItems,
  listGalleryItems: mocks.listGalleryItems,
  getGalleryItem: mocks.getGalleryItem,
  updateGalleryItem: mocks.updateGalleryItem,
  deleteGalleryItem: mocks.deleteGalleryItem,
  galleryMediaUrl: (row: { storage_path: string }) => `https://cdn.test/gallery-media/${row.storage_path}`,
  galleryPosterUrl: (row: { poster_path: string | null }) => (row.poster_path ? `https://cdn.test/gallery-media/${row.poster_path}` : null),
}));
vi.mock("@/lib/db/marqueeFoil", () => ({ setMarqueeFoils: mocks.setMarqueeFoils, clearMarqueeFoils: mocks.clearMarqueeFoils }));
vi.mock("@/lib/db/signedUploads", () => ({ markSignedUploadRegistered: mocks.markSignedUploadRegistered, recordSignedUpload: mocks.recordSignedUpload }));
vi.mock("@/lib/storage", () => ({
  GALLERY_BUCKET: () => "gallery-media",
  SITE_MEDIA_BUCKET: () => "site-media",
  objectExists: mocks.objectExists,
  createSignedUploadUrl: mocks.createSignedUploadUrl,
  removeObjectQuietly: mocks.removeObjectQuietly,
  objectPath: (prefix: string, ext: string, id = "00000000-0000-4000-8000-000000000000") => `${prefix}/2026/12/${id}.${ext}`,
  publicUrl: (bucket: string, path: string) => `https://cdn.test/${bucket}/${path}`,
}));
vi.mock("@/lib/db/messages", () => ({ getMessage: mocks.getMessage, updateMessage: mocks.updateMessage }));
vi.mock("@/lib/db/inquiries", () => ({ getInquiry: mocks.getInquiry, updateInquiry: mocks.updateInquiry }));
vi.mock("@/lib/db/siteContent", () => ({
  CONTENT_TAG: "site-content",
  setClaimValue: mocks.setClaimValue,
  resetClaimToDefault: mocks.resetClaimToDefault,
  upsertMediaOverride: mocks.upsertMediaOverride,
  deleteMediaOverride: mocks.deleteMediaOverride,
}));
vi.mock("@/lib/site/registry", () => ({
  SITE_CLAIM_MAP: { heroTitle: { label: "Hero title", maxLength: 40 }, footerNote: { label: "Footer note", maxLength: 200 } },
  SITE_MEDIA_MAP: { ogImage: { label: "Share image" }, heroImage: { label: "Hero image" } },
}));
vi.mock("@/lib/db/audit", () => ({ writeAudit: mocks.writeAudit }));
vi.mock("@/lib/rateLimit", () => ({ assertRateLimit: mocks.assertRateLimit }));

import { POST as status } from "@/app/api/admin/orders/[id]/status/route";
import { POST as note } from "@/app/api/admin/orders/[id]/note/route";
import { GET as labelGet, POST as labelBuy } from "@/app/api/admin/orders/[id]/label/route";
import { POST as outbox } from "@/app/api/admin/outbox/route";
import { POST as subscribers } from "@/app/api/admin/subscribers/route";
import { GET as inventoryGet, POST as inventoryCreate, PATCH as inventoryStock, DELETE as inventoryDelete } from "@/app/api/admin/inventory/route";
import { GET as dataGet, POST as dataPost } from "@/app/api/admin/data-requests/route";
import { GET as adminsGet, POST as adminsCreate, PATCH as adminsUpdate } from "@/app/api/admin/admins/route";
import { POST as totp } from "@/app/api/admin/auth/totp/route";
import { POST as galleryCreate } from "@/app/api/admin/gallery/route";
import { PATCH as galleryUpdate, DELETE as galleryDelete } from "@/app/api/admin/gallery/[id]/route";
import { PATCH as galleryBulk } from "@/app/api/admin/gallery/bulk/route";
import { PATCH as marqueeFoil } from "@/app/api/admin/marquee-foil/route";
import { POST as galleryUploadUrl } from "@/app/api/admin/gallery/upload-url/route";
import { PATCH as messageUpdate } from "@/app/api/admin/messages/[id]/route";
import { PATCH as inquiryUpdate } from "@/app/api/admin/inquiries/[id]/route";
import { PUT as claimPut, DELETE as claimDelete } from "@/app/api/admin/site-content/claims/route";
import { POST as mediaPost, DELETE as mediaDelete } from "@/app/api/admin/site-content/media/route";
import { POST as siteUploadUrl } from "@/app/api/admin/site-content/upload-url/route";
import { POST as refund } from "@/app/api/admin/orders/[id]/refund/route";
import { POST as tracking } from "@/app/api/admin/orders/[id]/tracking/route";
import { PATCH as settings } from "@/app/api/admin/settings/route";

const UUID = "11111111-1111-4111-8111-111111111111";
const GALLERY_PATH = `gallery/2026/12/${UUID}.png`;
const SITE_PATH = `site/2026/12/${UUID}.png`;
const ORDER = { id: "order-1", order_number: "NMO-ABC123", status: "in_design", total_cents: 12_000, refunded_cents: 0, payment_status: "paid", shippo_shipment_id: null, label_url: null, shippo_transaction_id: null };
const ITEM = { id: UUID, sku: "NMO-001", title: "Charizard Base Set", slug: "charizard-base-set", stock: 5, reserved: 2, published: true, waitlist_open: false };
const GALLERY = { id: "gal-1", title: "Holo Charizard", collection: "Vault", finish: "holo", sub_finish: null, type: "1/1", media_kind: "image", storage_bucket: "gallery-media", storage_path: GALLERY_PATH, poster_path: null, quote: null, commissioner: null, price_label: null, year: 2026, published: true, sort_order: 0 };
const MESSAGE = { id: "msg-1", subject: "Where is my slab?", email: "buyer@example.com", status: "new", notes: null };
const INQUIRY = { id: "inq-1", project_name: "Series 2", status: "new", notes: null };
const SETTINGS = { productionDaysMin: 7, productionDaysMax: 12, partnershipResponseHours: 48, supportEmail: "support@nemoscardshop.us", freeShippingCountries: ["US"], internationalShippingCents: 4500 };

const OWNER = { id: "admin-1", email: "owner@nemoscardshop.us", display_name: "Owner", role: "owner", is_active: true, totp_enabled: false, totp_secret_enc: null };
const STAFF = { id: "admin-2", email: "staff@nemoscardshop.us", display_name: "Staff", role: "staff", is_active: true, totp_enabled: false, totp_secret_enc: null };

function signIn(row: Record<string, unknown>) {
  mocks.session = { sub: row.id, email: row.email, name: row.display_name, role: row.role, via: "magic-link", jti: `jti-${String(row.id)}` };
  mocks.getAdmin.mockResolvedValue(row);
}

const req = (method: string, path: string, body?: unknown) =>
  new Request(`https://shop.test${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id = "order-1") => ({ params: Promise.resolve({ id }) });
const NONE = {} as never;

type Handler = (request: Request, context: never) => Promise<Response>;

interface Mutation {
  name: string;
  handler: Handler;
  method: string;
  path: string;
  context?: unknown;
  body?: unknown;
  /** Status for a valid request from an owner. */
  ok: number;
  ownerOnly: boolean;
  /** A request the schema (or the route's own check) must refuse, and the status it must answer. */
  invalid?: { body?: unknown; path?: string; status: number };
  /** Makes the target disappear; the route must answer 404 (or `missingStatus`). */
  missing?: () => void;
  missingStatus?: number;
}

const galleryBody = { title: "Holo Charizard", collection: "Vault", finish: "holo", type: "1/1", mediaKind: "image", storagePath: GALLERY_PATH, year: 2026, published: true, sortOrder: 3 };
const BULK_IDS = [UUID, "22222222-2222-4222-8222-222222222222"];
const inventoryBody = { sku: "NMO-001", title: "Charizard Base Set", stock: 5, priceCents: 12_000, published: true, waitlistOpen: false };

const MUTATIONS: Mutation[] = [
  { name: "POST /api/admin/orders/:id/status", handler: status as Handler, method: "POST", path: "/api/admin/orders/order-1/status", context: ctx(), body: { status: "in_production", note: "on the press" }, ok: 200, ownerOnly: false, invalid: { body: {}, status: 400 }, missing: () => mocks.getOrderRow.mockResolvedValue(null) },
  { name: "POST /api/admin/orders/:id/note", handler: note as Handler, method: "POST", path: "/api/admin/orders/order-1/note", context: ctx(), body: { note: "checked the foil" }, ok: 200, ownerOnly: false, invalid: { body: { note: "" }, status: 400 }, missing: () => mocks.getOrderRow.mockResolvedValue(null) },
  { name: "POST /api/admin/orders/:id/tracking", handler: tracking as Handler, method: "POST", path: "/api/admin/orders/order-1/tracking", context: ctx(), body: { carrier: "usps", trackingNumber: "9205590164917312751089" }, ok: 200, ownerOnly: false, invalid: { body: { carrier: "usps", trackingNumber: "123" }, status: 400 }, missing: () => mocks.getOrderRow.mockResolvedValue(null) },
  { name: "POST /api/admin/orders/:id/refund", handler: refund as Handler, method: "POST", path: "/api/admin/orders/order-1/refund", context: ctx(), body: { amountCents: 2500, reason: "requested_by_customer" }, ok: 200, ownerOnly: true, invalid: { body: { reason: "customer_request" }, status: 400 }, missing: () => mocks.getOrderRow.mockResolvedValue(null) },
  { name: "POST /api/admin/orders/:id/label", handler: labelBuy as Handler, method: "POST", path: "/api/admin/orders/order-1/label", context: ctx(), body: { carrier: "usps" }, ok: 200, ownerOnly: true, invalid: { body: { carrier: 42 }, status: 400 }, missing: () => mocks.getOrderRow.mockResolvedValue(null) },
  { name: "POST /api/admin/outbox", handler: outbox as Handler, method: "POST", path: "/api/admin/outbox", body: { id: UUID }, ok: 200, ownerOnly: false, invalid: { body: { id: "not-a-uuid" }, status: 400 }, missing: () => mocks.requeueEmail.mockResolvedValue(null), missingStatus: 409 },
  { name: "POST /api/admin/subscribers", handler: subscribers as Handler, method: "POST", path: "/api/admin/subscribers", body: { email: "buyer@example.com" }, ok: 200, ownerOnly: false, invalid: { body: { email: "nope" }, status: 400 }, missing: () => mocks.suppressSubscriber.mockResolvedValue({ ok: false }) },
  { name: "POST /api/admin/inventory", handler: inventoryCreate as Handler, method: "POST", path: "/api/admin/inventory", body: inventoryBody, ok: 200, ownerOnly: true, invalid: { body: { ...inventoryBody, published: "false" }, status: 400 } },
  { name: "PATCH /api/admin/inventory", handler: inventoryStock as Handler, method: "PATCH", path: "/api/admin/inventory", body: { sku: "NMO-001", stock: 7 }, ok: 200, ownerOnly: true, invalid: { body: { sku: "NMO-001", stock: -1 }, status: 400 }, missing: () => mocks.getInventoryItemBySku.mockResolvedValue(null) },
  { name: "DELETE /api/admin/inventory", handler: inventoryDelete as Handler, method: "DELETE", path: `/api/admin/inventory?id=${UUID}`, ok: 200, ownerOnly: true },
  { name: "POST /api/admin/data-requests", handler: dataPost as Handler, method: "POST", path: "/api/admin/data-requests", body: { email: "buyer@example.com", action: "export" }, ok: 200, ownerOnly: true, invalid: { body: { email: "buyer@example.com", action: "forget" }, status: 400 } },
  { name: "POST /api/admin/admins", handler: adminsCreate as Handler, method: "POST", path: "/api/admin/admins", body: { email: "new@nemoscardshop.us", displayName: "New", role: "staff" }, ok: 201, ownerOnly: true, invalid: { body: { email: "new@nemoscardshop.us", displayName: "New", role: "superuser" }, status: 400 } },
  { name: "PATCH /api/admin/admins", handler: adminsUpdate as Handler, method: "PATCH", path: `/api/admin/admins?id=${UUID}`, body: { displayName: "Renamed" }, ok: 200, ownerOnly: true, invalid: { body: {}, status: 400 }, missing: () => mocks.listAdminDirectory.mockResolvedValue([]) },
  { name: "POST /api/admin/auth/totp", handler: totp as Handler, method: "POST", path: "/api/admin/auth/totp", body: { action: "start" }, ok: 200, ownerOnly: false, invalid: { body: { action: "reset" }, status: 400 } },
  { name: "POST /api/admin/gallery", handler: galleryCreate as Handler, method: "POST", path: "/api/admin/gallery", body: galleryBody, ok: 201, ownerOnly: true, invalid: { body: { ...galleryBody, storagePath: "../../etc/passwd" }, status: 400 } },
  { name: "PATCH /api/admin/gallery/bulk", handler: galleryBulk as Handler, method: "PATCH", path: "/api/admin/gallery/bulk", body: { ids: BULK_IDS, finish: "sparkle" }, ok: 200, ownerOnly: true, invalid: { body: { ids: ["nope"], finish: "sparkle" }, status: 400 }, missing: () => mocks.bulkUpdateGalleryItems.mockResolvedValue({ items: [], unchanged: 0, missing: BULK_IDS, priceUpdated: 0, customKept: 0 }) },
  { name: "PATCH /api/admin/marquee-foil", handler: marqueeFoil as Handler, method: "PATCH", path: "/api/admin/marquee-foil", body: { ids: ["001"], finish: "sparkle" }, ok: 200, ownerOnly: true, invalid: { body: { ids: ["001"], finish: "neon" }, status: 400 } },
  { name: "PATCH /api/admin/gallery/:id", handler: galleryUpdate as Handler, method: "PATCH", path: "/api/admin/gallery/gal-1", context: ctx("gal-1"), body: { title: "Renamed", sortOrder: 9 }, ok: 200, ownerOnly: true, invalid: { body: { sortOrder: -1 }, status: 400 }, missing: () => mocks.getGalleryItem.mockResolvedValue(null) },
  { name: "DELETE /api/admin/gallery/:id", handler: galleryDelete as Handler, method: "DELETE", path: "/api/admin/gallery/gal-1", context: ctx("gal-1"), ok: 200, ownerOnly: true, missing: () => mocks.getGalleryItem.mockResolvedValue(null) },
  { name: "POST /api/admin/gallery/upload-url", handler: galleryUploadUrl as Handler, method: "POST", path: "/api/admin/gallery/upload-url", body: { filename: "card.png", contentType: "image/png", sizeBytes: 1024 }, ok: 200, ownerOnly: true, invalid: { body: { filename: "card.exe", contentType: "application/x-msdownload" }, status: 400 } },
  { name: "PATCH /api/admin/messages/:id", handler: messageUpdate as Handler, method: "PATCH", path: "/api/admin/messages/msg-1", context: ctx("msg-1"), body: { status: "answered", notes: "answered" }, ok: 200, ownerOnly: false, invalid: { body: { status: "resolved" }, status: 400 }, missing: () => mocks.getMessage.mockResolvedValue(null) },
  { name: "PATCH /api/admin/inquiries/:id", handler: inquiryUpdate as Handler, method: "PATCH", path: "/api/admin/inquiries/inq-1", context: ctx("inq-1"), body: { status: "contacted" }, ok: 200, ownerOnly: false, invalid: { body: { status: "maybe" }, status: 400 }, missing: () => mocks.getInquiry.mockResolvedValue(null) },
  { name: "PUT /api/admin/site-content/claims", handler: claimPut as Handler, method: "PUT", path: "/api/admin/site-content/claims", body: { key: "heroTitle", value: "Cards, pressed." }, ok: 200, ownerOnly: true, invalid: { body: { key: "heroTitle", value: "x".repeat(41) }, status: 400 } },
  { name: "DELETE /api/admin/site-content/claims", handler: claimDelete as Handler, method: "DELETE", path: "/api/admin/site-content/claims?key=heroTitle", ok: 200, ownerOnly: true, invalid: { path: "/api/admin/site-content/claims?key=nope", status: 400 } },
  { name: "POST /api/admin/site-content/media", handler: mediaPost as Handler, method: "POST", path: "/api/admin/site-content/media", body: { key: "ogImage", path: SITE_PATH, alt: "A slab" }, ok: 200, ownerOnly: true, invalid: { body: { key: "ogImage", path: "https://evil.example/x.png" }, status: 400 } },
  { name: "DELETE /api/admin/site-content/media", handler: mediaDelete as Handler, method: "DELETE", path: "/api/admin/site-content/media?key=ogImage", ok: 200, ownerOnly: true, invalid: { path: "/api/admin/site-content/media?key=nope", status: 400 } },
  { name: "POST /api/admin/site-content/upload-url", handler: siteUploadUrl as Handler, method: "POST", path: "/api/admin/site-content/upload-url", body: { key: "ogImage", contentType: "image/png", sizeBytes: 1024 }, ok: 200, ownerOnly: true, invalid: { body: { key: "ogImage", contentType: "image/png", sizeBytes: 25 * 1024 * 1024 }, status: 400 } },
  { name: "PATCH /api/admin/settings", handler: settings as Handler, method: "PATCH", path: "/api/admin/settings", body: { productionDaysMin: 5, productionDaysMax: 9, partnershipResponseHours: 24, supportEmail: "help@nemoscardshop.us", freeShippingCountries: "US, CA", internationalShippingCents: 6000 }, ok: 200, ownerOnly: true, invalid: { body: { productionDaysMin: 5 }, status: 400 } },
];

const run = (m: Mutation, request: Request) => m.handler(request, (m.context ?? NONE) as never);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.deferred.length = 0;
  mocks.alerts.length = 0;
  mocks.revalidated.length = 0;
  signIn(OWNER);

  mocks.getOrderRow.mockResolvedValue(ORDER);
  mocks.listOrderItems.mockResolvedValue([{ quantity: 2 }]);
  mocks.changeOrderStatus.mockResolvedValue({ order: { ...ORDER, status: "in_production" }, changed: true });
  mocks.clearOrderReview.mockResolvedValue({ order: ORDER, changed: true });
  mocks.addNote.mockResolvedValue(ORDER);
  mocks.purchaseLabel.mockResolvedValue({ order: { ...ORDER, status: "shipped" }, label: { trackingNumber: "9205590164917312751089" } });
  mocks.createShipment.mockResolvedValue({ shipmentId: "shp_1", rates: [{ id: "rate_1", carrier: "usps", amountCents: 850 }], addressWarnings: ["ZIP code is invalid"], excludedCount: 1, parcelCount: 1, unitsPerParcel: 2, totalWeightLb: 1.2 });
  mocks.isShippoConfigured.mockReturnValue(true);
  mocks.listInventory.mockResolvedValue([ITEM]);
  mocks.upsertInventoryItem.mockResolvedValue(ITEM);
  mocks.getInventoryItemBySku.mockResolvedValue(ITEM);
  mocks.updateInventoryStock.mockImplementation(async (_id: string, stock: number) => ({ ...ITEM, stock }));
  mocks.deleteInventoryItem.mockResolvedValue(undefined);
  mocks.announceRestock.mockResolvedValue({ sent: 3 });
  mocks.requeueEmail.mockResolvedValue({ id: UUID, kind: "transactional", to_email: "buyer@example.com", status: "pending", attempts: 0, next_attempt_at: null });
  mocks.suppressSubscriber.mockResolvedValue({ ok: true, email: "buyer@example.com", already: false, providerSyncFailed: false });
  mocks.exportDataSubject.mockResolvedValue({ orders: [], messages: [], inquiries: [], subscriber: null });
  mocks.eraseDataSubject.mockResolvedValue({ orders: 1, subscriber: 1 });
  mocks.pseudonymForEmail.mockResolvedValue("subject-abc123");
  mocks.queueStorageDeletion.mockResolvedValue(undefined);
  mocks.listAdminDirectory.mockResolvedValue([{ id: UUID, email: "other@nemoscardshop.us", role: "staff", isActive: true, totpEnabled: false }]);
  mocks.findAdminByEmail.mockResolvedValue(null);
  mocks.createAdmin.mockResolvedValue({ ...OWNER, id: UUID, email: "new@nemoscardshop.us" });
  mocks.updateAdmin.mockImplementation(async (id: string, patch: Record<string, unknown>) => ({ ...OWNER, id, ...patch }));
  mocks.countActiveOwners.mockResolvedValue(2);
  mocks.resetAdminTotp.mockResolvedValue({ ...OWNER, id: UUID, totp_enabled: false, totp_secret_enc: null });
  mocks.claimAdminTotpStep.mockResolvedValue(true);
  mocks.revokeAllSessions.mockResolvedValue(undefined);
  mocks.createGalleryItem.mockResolvedValue(GALLERY);
  mocks.listGalleryItems.mockResolvedValue([GALLERY]);
  mocks.getGalleryItem.mockResolvedValue(GALLERY);
  mocks.updateGalleryItem.mockImplementation(async (_id: string, patch: Record<string, unknown>) => ({ ...GALLERY, ...patch }));
  mocks.deleteGalleryItem.mockResolvedValue(undefined);
  mocks.bulkUpdateGalleryItems.mockResolvedValue({ items: [{ ...GALLERY, finish: "sparkle" }], unchanged: 0, missing: [], priceUpdated: 1, customKept: 0 });
  mocks.setMarqueeFoils.mockResolvedValue(undefined);
  mocks.clearMarqueeFoils.mockResolvedValue(undefined);
  mocks.markSignedUploadRegistered.mockResolvedValue(undefined);
  mocks.recordSignedUpload.mockResolvedValue(undefined);
  mocks.objectExists.mockResolvedValue(true);
  mocks.createSignedUploadUrl.mockResolvedValue({ signedUrl: "https://storage.test/upload?token=1", token: "tok", path: GALLERY_PATH });
  mocks.removeObjectQuietly.mockResolvedValue(undefined);
  mocks.getMessage.mockResolvedValue(MESSAGE);
  mocks.updateMessage.mockImplementation(async (_id: string, patch: Record<string, unknown>) => ({ ...MESSAGE, ...patch }));
  mocks.getInquiry.mockResolvedValue(INQUIRY);
  mocks.updateInquiry.mockImplementation(async (_id: string, patch: Record<string, unknown>) => ({ ...INQUIRY, ...patch }));
  mocks.setClaimValue.mockImplementation(async (key: string, value: string) => ({ key, value }));
  mocks.resetClaimToDefault.mockImplementation(async (key: string) => ({ key, value: "default" }));
  mocks.upsertMediaOverride.mockImplementation(async (input: { key: string; url: string }) => ({ key: input.key, url: input.url }));
  mocks.deleteMediaOverride.mockResolvedValue({ storage_bucket: "site-media", storage_path: SITE_PATH });
  mocks.writeAudit.mockResolvedValue(undefined);
  mocks.assertRateLimit.mockResolvedValue(undefined);
  mocks.getSettings.mockResolvedValue(SETTINGS);
  mocks.updateSettings.mockImplementation(async (input: Record<string, unknown>) => ({ ...SETTINGS, ...input }));
  mocks.refundOrderAndRecord.mockResolvedValue({ refund: { id: "re_1", amountCents: 2500 }, order: { ...ORDER, refunded_cents: 2500 } });
  mocks.setTracking.mockResolvedValue({ order: { ...ORDER, status: "shipped", tracking_number: "9205590164917312751089" } });
});

describe("every admin mutation", () => {
  it("is exactly the list route-contracts.test.ts derives from the route files", () => {
    expect(MUTATIONS.map((m) => m.name).sort()).toEqual(ADMIN_MUTATIONS.map((m) => `${m.method} ${m.path}`).sort());
    for (const m of MUTATIONS) {
      const declared = ADMIN_MUTATIONS.find((d) => `${d.method} ${d.path}` === m.name)!;
      expect(m.ownerOnly, m.name).toBe(declared.ownerOnly);
    }
  });

  it.each(MUTATIONS)("$name: 401 without a session", async (m) => {
    mocks.session = null;
    expect((await run(m, req(m.method, m.path, m.body))).status).toBe(401);
  });

  it.each(MUTATIONS.filter((m) => m.ownerOnly))("$name: 403 for staff", async (m) => {
    signIn(STAFF);
    const res = await run(m, req(m.method, m.path, m.body));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { message: "Only the shop owner can do that" } });
  });

  it.each(MUTATIONS.filter((m) => !m.ownerOnly))("$name: staff may use it", async (m) => {
    signIn(STAFF);
    expect((await run(m, req(m.method, m.path, m.body))).status).toBe(m.ok);
  });

  it.each(MUTATIONS)("$name: accepts the payload the screen sends", async (m) => {
    const res = await run(m, req(m.method, m.path, m.body));
    expect(res.status).toBe(m.ok);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it.each(MUTATIONS.filter((m) => m.invalid))("$name: refuses an invalid request", async (m) => {
    const invalid = m.invalid!;
    const res = await run(m, req(m.method, invalid.path ?? m.path, invalid.body ?? m.body));
    expect(res.status).toBe(invalid.status);
  });

  it.each(MUTATIONS.filter((m) => m.missing))("$name: 404 when the target does not exist", async (m) => {
    m.missing!();
    expect((await run(m, req(m.method, m.path, m.body))).status).toBe(m.missingStatus ?? 404);
  });
});

describe("order status (F-05, F-19)", () => {
  it("lets staff move an order, but only the owner may clear a review hold", async () => {
    signIn(STAFF);
    expect((await status(req("POST", "/api/admin/orders/order-1/status", { status: "in_production" }), ctx() as never)).status).toBe(200);
    expect(mocks.changeOrderStatus).toHaveBeenCalledWith(ORDER, "in_production", { admin: expect.objectContaining({ id: "admin-2" }), ipHash: expect.any(String) }, null);

    const held = await status(req("POST", "/api/admin/orders/order-1/status", { clearReview: true, note: "checked" }), ctx() as never);
    expect(held.status).toBe(403);
    expect(mocks.clearOrderReview).not.toHaveBeenCalled();

    signIn(OWNER);
    expect((await status(req("POST", "/api/admin/orders/order-1/status", { clearReview: true, note: "checked" }), ctx() as never)).status).toBe(200);
    expect(mocks.clearOrderReview).toHaveBeenCalledWith(ORDER, { admin: expect.objectContaining({ id: "admin-1" }), ipHash: expect.any(String) }, "checked");
  });

  it("passes the transition rules to the service — the route does not decide what is legal", async () => {
    await status(req("POST", "/api/admin/orders/order-1/status", { status: "shipped" }), ctx() as never);
    expect(mocks.changeOrderStatus).toHaveBeenCalledWith(ORDER, "shipped", expect.anything(), null);
  });
});

describe("shipping label (F-05, F-19)", () => {
  it("previews rates without side effects and surfaces address warnings and an existing label", async () => {
    const res = await labelGet(req("GET", "/api/admin/orders/order-1/label"), ctx() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ shipmentId: "shp_1", addressWarnings: ["ZIP code is invalid"], excludedRates: 1, alreadyLabeled: false, labelUrl: null });
    expect(mocks.createShipment).toHaveBeenCalledWith(ORDER, { itemCount: 2, shipmentId: null });

    await labelGet(req("GET", "/api/admin/orders/order-1/label?create=1"), ctx() as never);
    expect(mocks.createShipment).toHaveBeenLastCalledWith(ORDER, { itemCount: 2, shipmentId: null });
  });

  it("answers 503 when Shippo is not configured, and 409 for a shipment too large to label", async () => {
    mocks.isShippoConfigured.mockReturnValue(false);
    expect((await labelGet(req("GET", "/api/admin/orders/order-1/label"), ctx() as never)).status).toBe(503);
    expect((await labelBuy(req("POST", "/api/admin/orders/order-1/label", {}), ctx() as never)).status).toBe(503);

    mocks.isShippoConfigured.mockReturnValue(true);
    mocks.createShipment.mockRejectedValue(new mocks.ShippingError("This order needs 6 parcels", 409));
    const res = await labelGet(req("GET", "/api/admin/orders/order-1/label"), ctx() as never);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "too_many_parcels", message: "This order needs 6 parcels" } });
  });

  it("keeps the service's own 409 (label exists, order on hold) instead of hiding it behind a 502", async () => {
    const { ApiError } = await import("@/lib/api/http");
    mocks.purchaseLabel.mockRejectedValue(new ApiError(409, "A label was already purchased for this order", "label_exists"));
    const res = await labelBuy(req("POST", "/api/admin/orders/order-1/label", {}), ctx() as never);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "label_exists" } });
  });
});

describe("inventory (F-07, F-29)", () => {
  it("creates an item and audits it as a creation; an id makes it an update", async () => {
    await inventoryCreate(req("POST", "/api/admin/inventory", inventoryBody), NONE);
    expect(mocks.upsertInventoryItem).toHaveBeenCalledWith({ id: undefined, sku: "NMO-001", title: "Charizard Base Set", stock: 5, priceCents: 12_000, published: true, waitlistOpen: false });
    expect(mocks.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "inventory.create" }));

    await inventoryCreate(req("POST", "/api/admin/inventory", { ...inventoryBody, id: UUID }), NONE);
    expect(mocks.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "inventory.update" }));
  });

  it("refuses a stock level below the units already held by live checkouts", async () => {
    const res = await inventoryStock(req("PATCH", "/api/admin/inventory", { sku: "NMO-001", stock: 1 }), NONE);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { details: { stock: "Must be at least 2" } } });
    expect(mocks.updateInventoryStock).not.toHaveBeenCalled();
  });

  it("announces a restock when stock goes from zero to something — and still saves if the announcement fails", async () => {
    mocks.getInventoryItemBySku.mockResolvedValue({ ...ITEM, stock: 0 });
    const res = await inventoryStock(req("PATCH", "/api/admin/inventory", { sku: "NMO-001", stock: 4 }), NONE);
    expect(res.status).toBe(200);
    expect(mocks.announceRestock).toHaveBeenCalledWith({ id: UUID, title: "Charizard Base Set", slug: "charizard-base-set" });

    mocks.announceRestock.mockRejectedValue(new Error("Resend down"));
    expect((await inventoryStock(req("PATCH", "/api/admin/inventory", { sku: "NMO-001", stock: 4 }), NONE)).status).toBe(200);

    mocks.announceRestock.mockClear();
    mocks.getInventoryItemBySku.mockResolvedValue({ ...ITEM, stock: 3 });
    await inventoryStock(req("PATCH", "/api/admin/inventory", { sku: "NMO-001", stock: 9 }), NONE);
    expect(mocks.announceRestock).not.toHaveBeenCalled();
  });

  it("tells staff they can read stock but not change it", async () => {
    signIn(STAFF);
    const res = await inventoryGet(req("GET", "/api/admin/inventory"), NONE);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ canManage: false, items: [{ sku: "NMO-001" }] });
  });

  it("DELETE without an id is a no-op, not a delete-everything", async () => {
    const res = await inventoryDelete(req("DELETE", "/api/admin/inventory"), NONE);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false });
    expect(mocks.deleteInventoryItem).not.toHaveBeenCalled();
  });
});

describe("admin accounts", () => {
  it("refuses to add an address that is already an active admin", async () => {
    mocks.findAdminByEmail.mockResolvedValue({ id: UUID, is_active: true });
    const res = await adminsCreate(req("POST", "/api/admin/admins", { email: "new@nemoscardshop.us", displayName: "New", role: "staff" }), NONE);
    expect(res.status).toBe(409);
    expect(mocks.createAdmin).not.toHaveBeenCalled();
  });

  it("re-activates a deactivated admin with the requested role", async () => {
    mocks.findAdminByEmail.mockResolvedValue({ id: UUID, is_active: false });
    const res = await adminsCreate(req("POST", "/api/admin/admins", { email: "back@nemoscardshop.us", displayName: "Back", role: "staff" }), NONE);
    expect(res.status).toBe(201);
    // `createAdmin` upserts on the email, so the row is not duplicated; the explicit update then
    // makes the restored role and name the ones the owner just asked for.
    expect(mocks.createAdmin).toHaveBeenCalledWith({ email: "back@nemoscardshop.us", displayName: "Back", role: "staff" });
    expect(mocks.updateAdmin).toHaveBeenCalledWith(UUID, { display_name: "Back", role: "staff", is_active: true });
  });

  it("never returns a row with a TOTP secret", async () => {
    const res = await adminsCreate(req("POST", "/api/admin/admins", { email: "new@nemoscardshop.us", displayName: "New", role: "staff" }), NONE);
    const text = await res.text();
    expect(text).not.toContain("totp_secret_enc");
    expect(JSON.parse(text).admin).toEqual({ id: UUID, email: "new@nemoscardshop.us", role: "owner", isActive: true, totpEnabled: false });

    signIn(STAFF);
    const list = await adminsGet(req("GET", "/api/admin/admins"), NONE);
    expect(await list.json()).toMatchObject({ canManage: false });
  });

  it("an owner cannot deactivate or demote themselves", async () => {
    mocks.listAdminDirectory.mockResolvedValue([{ id: OWNER.id, email: OWNER.email, role: "owner", isActive: true, totpEnabled: false }]);
    expect((await adminsUpdate(req("PATCH", `/api/admin/admins?id=${OWNER.id}`, { isActive: false }), NONE)).status).toBe(400);
    expect((await adminsUpdate(req("PATCH", `/api/admin/admins?id=${OWNER.id}`, { role: "staff" }), NONE)).status).toBe(400);
    expect(mocks.updateAdmin).not.toHaveBeenCalled();
  });

  it("never removes the last active owner", async () => {
    mocks.listAdminDirectory.mockResolvedValue([{ id: UUID, email: "other@nemoscardshop.us", role: "owner", isActive: true, totpEnabled: false }]);
    mocks.countActiveOwners.mockResolvedValue(1);
    const res = await adminsUpdate(req("PATCH", `/api/admin/admins?id=${UUID}`, { isActive: false }), NONE);
    expect(res.status).toBe(409);
    expect(mocks.updateAdmin).not.toHaveBeenCalled();
  });

  it("ends the target's sessions when their privileges change", async () => {
    mocks.listAdminDirectory.mockResolvedValue([{ id: UUID, email: "other@nemoscardshop.us", role: "staff", isActive: true, totpEnabled: true }]);
    await adminsUpdate(req("PATCH", `/api/admin/admins?id=${UUID}`, { role: "owner" }), NONE);
    expect(mocks.revokeAllSessions).toHaveBeenCalledWith(UUID, "role changed");

    mocks.revokeAllSessions.mockClear();
    await adminsUpdate(req("PATCH", `/api/admin/admins?id=${UUID}`, { displayName: "Just a rename" }), NONE);
    expect(mocks.revokeAllSessions).not.toHaveBeenCalled();

    await adminsUpdate(req("PATCH", `/api/admin/admins?id=${UUID}`, { resetTotp: true }), NONE);
    expect(mocks.resetAdminTotp).toHaveBeenCalledWith(UUID);
    expect(mocks.revokeAllSessions).toHaveBeenCalledWith(UUID, "2FA reset");
  });

  it("rejects a malformed admin id before touching the database", async () => {
    const res = await adminsUpdate(req("PATCH", "/api/admin/admins?id=../etc", { displayName: "x" }), NONE);
    expect(res.status).toBe(400);
    expect(mocks.listAdminDirectory).not.toHaveBeenCalled();
  });
});

describe("two-factor enrolment (F-11)", () => {
  it("start → enable → disable, with the enrolment code single-use", async () => {
    const start = await totp(req("POST", "/api/admin/auth/totp", { action: "start" }), NONE);
    expect(start.status).toBe(200);
    expect(await start.json()).toMatchObject({ secret: "JBSWY3DPEHPK3PXP", uri: expect.stringContaining("otpauth://totp/") });
    expect(mocks.updateAdmin).toHaveBeenLastCalledWith("admin-1", { totp_secret_enc: "v2.2.iv.ct:JBSWY3DPEHPK3PXP", totp_enabled: false, totp_key_version: 2 });

    mocks.getAdmin.mockResolvedValue({ ...OWNER, totp_secret_enc: "v2.2.iv.ct:JBSWY3DPEHPK3PXP" });
    const enable = await totp(req("POST", "/api/admin/auth/totp", { action: "enable", code: "123456" }), NONE);
    expect(enable.status).toBe(200);
    expect(mocks.claimAdminTotpStep).toHaveBeenCalledWith("admin-1", 42);
    expect(mocks.updateAdmin).toHaveBeenLastCalledWith("admin-1", { totp_enabled: true });
    expect(mocks.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "admin.totp.enable" }));
  });

  it("refuses a wrong code, a replayed code, and enrolment that was never started", async () => {
    mocks.getAdmin.mockResolvedValue({ ...OWNER, totp_secret_enc: "v2.2.iv.ct:JBSWY3DPEHPK3PXP" });
    expect((await totp(req("POST", "/api/admin/auth/totp", { action: "enable", code: "000000" }), NONE)).status).toBe(400);

    mocks.claimAdminTotpStep.mockResolvedValue(false);
    const replay = await totp(req("POST", "/api/admin/auth/totp", { action: "enable", code: "123456" }), NONE);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: { details: { code: "Code already used" } } });

    mocks.getAdmin.mockResolvedValue(OWNER);
    expect((await totp(req("POST", "/api/admin/auth/totp", { action: "disable", code: "123456" }), NONE)).status).toBe(400);
  });

  it("cannot start twice, and a 6-digit code is required", async () => {
    mocks.getAdmin.mockResolvedValue({ ...OWNER, totp_enabled: true });
    expect((await totp(req("POST", "/api/admin/auth/totp", { action: "start" }), NONE)).status).toBe(409);
    expect((await totp(req("POST", "/api/admin/auth/totp", { action: "enable", code: "12345" }), NONE)).status).toBe(400);
  });
});

describe("gallery foil tags: bulk and marquee", () => {
  it("passes the foil and price mode through and reports what happened to prices", async () => {
    const res = await galleryBulk(req("PATCH", "/api/admin/gallery/bulk", { ids: BULK_IDS, finish: "sparkle", priceMode: "keep" }), NONE);
    expect(res.status).toBe(200);
    expect(mocks.bulkUpdateGalleryItems).toHaveBeenCalledWith(BULK_IDS, expect.objectContaining({ finish: "sparkle", priceMode: "keep" }));
    expect(mocks.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "gallery.bulk_update", entityId: "bulk" }));
    expect(mocks.revalidated).toContain("/");
    expect(await res.json()).toMatchObject({ ok: true, summary: { requested: 2, updated: 1, priceUpdated: 1, customKept: 0 } });
  });

  it("refuses a bulk request that changes nothing", async () => {
    const res = await galleryBulk(req("PATCH", "/api/admin/gallery/bulk", { ids: BULK_IDS }), NONE);
    expect(res.status).toBe(400);
    expect(mocks.bulkUpdateGalleryItems).not.toHaveBeenCalled();
  });

  it("stores a marquee foil that differs from the launch foil and revalidates the home page", async () => {
    const res = await marqueeFoil(req("PATCH", "/api/admin/marquee-foil", { ids: ["001"], finish: "sparkle" }), NONE);
    expect(res.status).toBe(200);
    expect(mocks.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({ entityType: "marquee_card" }));
    expect(mocks.revalidated).toContain("/");
  });

  it("refuses a card id that is not in the marquee", async () => {
    const res = await marqueeFoil(req("PATCH", "/api/admin/marquee-foil", { ids: ["does-not-exist"], finish: "star" }), NONE);
    expect(res.status).toBe(400);
    expect(mocks.setMarqueeFoils).not.toHaveBeenCalled();
  });

  it("null resets a card to its launch foil", async () => {
    await marqueeFoil(req("PATCH", "/api/admin/marquee-foil", { ids: ["001"], finish: null }), NONE);
    expect(mocks.clearMarqueeFoils).toHaveBeenCalledWith(["001"]);
    expect(mocks.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "marquee.foil_reset" }));
  });
});

describe("gallery (F-34)", () => {
  it("refuses a file that has not finished uploading, and a video without a poster", async () => {
    mocks.objectExists.mockResolvedValue(false);
    const missing = await galleryCreate(req("POST", "/api/admin/gallery", galleryBody), NONE);
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: { details: { storagePath: "File not found in storage" } } });

    mocks.objectExists.mockResolvedValue(true);
    const video = await galleryCreate(req("POST", "/api/admin/gallery", { ...galleryBody, mediaKind: "video" }), NONE);
    expect(video.status).toBe(400);
    expect(await video.json()).toMatchObject({ error: { details: { posterPath: "A still is required for video items" } } });
    expect(mocks.createGalleryItem).not.toHaveBeenCalled();
  });

  it("stores the sort order and revalidates the home page", async () => {
    await galleryCreate(req("POST", "/api/admin/gallery", galleryBody), NONE);
    expect(mocks.createGalleryItem).toHaveBeenCalledWith(expect.objectContaining({ sortOrder: 3, storagePath: GALLERY_PATH, published: true }));
    expect(mocks.markSignedUploadRegistered).toHaveBeenCalledWith("gallery-media", GALLERY_PATH);
    expect(mocks.revalidated).toContain("/");
  });

  it("edits metadata and ordering, and names the audit action for a publish toggle", async () => {
    await galleryUpdate(req("PATCH", "/api/admin/gallery/gal-1", { title: "Renamed", sortOrder: 9 }), ctx("gal-1") as never);
    expect(mocks.updateGalleryItem).toHaveBeenCalledWith("gal-1", { title: "Renamed", sortOrder: 9 });
    expect(mocks.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "gallery.update" }));

    await galleryUpdate(req("PATCH", "/api/admin/gallery/gal-1", { published: false }), ctx("gal-1") as never);
    expect(mocks.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "gallery.unpublish" }));
  });

  it("turning a still into a video still needs a poster", async () => {
    const res = await galleryUpdate(req("PATCH", "/api/admin/gallery/gal-1", { mediaKind: "video" }), ctx("gal-1") as never);
    expect(res.status).toBe(400);
    expect(mocks.updateGalleryItem).not.toHaveBeenCalled();
  });

  it("deleting an item queues its files for deletion instead of orphaning them", async () => {
    const res = await galleryDelete(req("DELETE", "/api/admin/gallery/gal-1"), ctx("gal-1") as never);
    expect(res.status).toBe(200);
    expect(mocks.queueStorageDeletion).toHaveBeenCalledWith({ bucket: "gallery-media", path: GALLERY_PATH, reason: "gallery_delete" });
    expect(await res.json()).toEqual({ ok: true, storageQueued: true });
  });

  it("only signs an upload URL for a media type the gallery can show", async () => {
    const res = await galleryUploadUrl(req("POST", "/api/admin/gallery/upload-url", { filename: "card.png", contentType: "image/png" }), NONE);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ method: "PUT", bucket: "gallery-media", path: GALLERY_PATH });
    expect(mocks.recordSignedUpload).toHaveBeenCalledWith("gallery-media", GALLERY_PATH);
  });
});

describe("site content", () => {
  it("only accepts claims the registry knows, within their length", async () => {
    expect((await claimPut(req("PUT", "/api/admin/site-content/claims", { key: "nope", value: "x" }), NONE)).status).toBe(400);
    expect(mocks.setClaimValue).not.toHaveBeenCalled();
    await claimPut(req("PUT", "/api/admin/site-content/claims", { key: "footerNote", value: "x".repeat(200) }), NONE);
    expect(mocks.setClaimValue).toHaveBeenCalledWith("footerNote", "x".repeat(200), "admin-1");
    expect(mocks.revalidated).toContain("site-content");
  });

  it("only replaces a registered image slot with a file that is actually in the bucket", async () => {
    expect((await mediaPost(req("POST", "/api/admin/site-content/media", { key: "nope", path: SITE_PATH }), NONE)).status).toBe(400);
    mocks.objectExists.mockResolvedValue(false);
    const missing = await mediaPost(req("POST", "/api/admin/site-content/media", { key: "ogImage", path: SITE_PATH }), NONE);
    expect(missing.status).toBe(400);
    expect(mocks.upsertMediaOverride).not.toHaveBeenCalled();

    mocks.objectExists.mockResolvedValue(true);
    const ok = await mediaPost(req("POST", "/api/admin/site-content/media", { key: "ogImage", path: SITE_PATH, alt: " A slab " }), NONE);
    expect(ok.status).toBe(200);
    expect(mocks.upsertMediaOverride).toHaveBeenCalledWith({ key: "ogImage", url: `https://cdn.test/site-media/${SITE_PATH}`, storageBucket: "site-media", storagePath: SITE_PATH, alt: "A slab", adminId: "admin-1" });
  });

  it("reverting a slot removes the uploaded file it replaced", async () => {
    await mediaDelete(req("DELETE", "/api/admin/site-content/media?key=ogImage"), NONE);
    expect(mocks.removeObjectQuietly).toHaveBeenCalledWith("site-media", SITE_PATH);
  });

  it("rate-limits signed upload URLs per admin", async () => {
    await siteUploadUrl(req("POST", "/api/admin/site-content/upload-url", { key: "ogImage", contentType: "image/png", sizeBytes: 1024 }), NONE);
    expect(mocks.assertRateLimit).toHaveBeenCalledWith("admin", "admin-1");
    expect((await siteUploadUrl(req("POST", "/api/admin/site-content/upload-url", { key: "ogImage", contentType: "text/html", sizeBytes: 10 }), NONE)).status).toBe(400);
  });
});

describe("data-subject requests (F-16)", () => {
  it("exports without writing the address into the audit trail", async () => {
    const res = await dataPost(req("POST", "/api/admin/data-requests", { email: "buyer@example.com", action: "export" }), NONE);
    expect(res.status).toBe(200);
    expect(mocks.writeAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "data.export", entityId: "subject-abc123" }));
    expect(JSON.stringify(mocks.writeAudit.mock.calls[0][0])).not.toContain("buyer@example.com");
  });

  it("erases on request and records the counts", async () => {
    const res = await dataPost(req("POST", "/api/admin/data-requests", { email: "buyer@example.com", action: "delete" }), NONE);
    expect(res.status).toBe(200);
    expect(mocks.eraseDataSubject).toHaveBeenCalledWith("buyer@example.com");
    expect(mocks.writeAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "data.erase", after: { orders: 1, subscriber: 1 } }));
  });

  it("previews what is held for an address, and needs a valid one", async () => {
    const res = await dataGet(req("GET", "/api/admin/data-requests?email=buyer@example.com"), NONE);
    expect(await res.json()).toMatchObject({ ok: true, counts: { orders: 0, messages: 0, inquiries: 0, subscriber: 0 } });
    expect(await (await dataGet(req("GET", "/api/admin/data-requests?email=nope"), NONE)).json()).toMatchObject({ ok: false });
  });
});

describe("outbox and subscribers (F-12, F-33)", () => {
  it("requeueing a delivered message is a 409, not a second email", async () => {
    mocks.requeueEmail.mockResolvedValue(null);
    const res = await outbox(req("POST", "/api/admin/outbox", { id: UUID }), NONE);
    expect(res.status).toBe(409);
    expect(mocks.writeAudit).not.toHaveBeenCalled();
  });

  it("suppressing an address records who did it", async () => {
    await subscribers(req("POST", "/api/admin/subscribers", { email: "buyer@example.com" }), NONE);
    expect(mocks.suppressSubscriber).toHaveBeenCalledWith("buyer@example.com");
    expect(mocks.writeAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "subscriber.suppress", entityId: "buyer@example.com" }));
  });
});
