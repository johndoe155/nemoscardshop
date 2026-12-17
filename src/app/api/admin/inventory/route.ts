import { z } from "zod";
import { deleteInventoryItem, getInventoryItemBySku, listInventory, updateInventoryStock, upsertInventoryItem } from "@/lib/db/inventory";
import { writeAudit } from "@/lib/db/audit";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { badRequest, notFound, ok, parse, readJson } from "@/lib/api/http";
import { inventoryItemSchema } from "@/lib/validators";
import { announceRestock } from "@/lib/waitlist";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/admin/inventory — stock counts for drops / shop items. */
export const GET = adminRoute(async (_req, _ctx, authed) => {
  // Reading stock is harmless, but it exposes supplier cost + availability data the public catalog
  // doesn't show, so it stays an owner/staff-internal read. Writes below are owner-only.
  return ok({ items: await listInventory(), canManage: authed.admin.role === "owner" });
});

/** POST /api/admin/inventory — create or update an item (`id` present = update). */
export const POST = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const body = parse(inventoryItemSchema, await readJson(req));
  const item = await upsertInventoryItem({
    id: body.id,
    sku: body.sku,
    title: body.title,
    stock: body.stock,
    priceCents: body.priceCents,
    published: body.published,
    waitlistOpen: body.waitlistOpen,
  });
  await writeAudit({ actor: authed.admin, action: body.id ? "inventory.update" : "inventory.create", entityType: "inventory_item", entityId: item.id, entityLabel: `${item.sku} • ${item.title}`, after: { stock: item.stock, published: item.published, waitlist_open: item.waitlist_open }, ipHash });
  return ok({ ok: true, item });
});

/**
 * The admin stock stepper's payload. Deliberately tiny: SKU + the new on-hand count.
 *
 * It is NOT a general item editor (that is POST with an `id`). Stock is adjusted from the inventory
 * table dozens of times a session, and sending the whole record from that table risked clobbering a
 * concurrent price/publish edit with stale values.
 */
const stockAdjustSchema = z.object({
  sku: z.string().trim().min(2).max(40),
  stock: z.coerce.number().int("Stock must be a whole number").min(0, "Stock cannot be negative").max(100000),
});

/**
 * PATCH /api/admin/inventory — set an item's on-hand count by SKU.
 *
 * The inventory table has always PATCHed here (`{ sku, stock }`) but the route only implemented GET,
 * POST and DELETE, so every −10/+10/+50 press in the admin returned 405: the one control an owner
 * has for correcting stock mid-drop did not work, and the UI rolled the number back.
 */
export const PATCH = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const body = parse(stockAdjustSchema, await readJson(req));

  const existing = await getInventoryItemBySku(body.sku);
  if (!existing) throw notFound("No inventory item with that SKU");

  // `stock` is total on-hand; `reserved` is the slice already held by live checkouts. Setting stock
  // below the reserved count would declare units sold that are, in fact, gone — the oversell the
  // reserve RPC exists to prevent. Reject it with the number the owner needs to type.
  if (body.stock < existing.reserved) {
    throw badRequest(
      `${existing.reserved} unit(s) are already held by open checkouts, so on-hand stock cannot be lower than that`,
      { stock: `Must be at least ${existing.reserved}` }
    );
  }

  const item = await updateInventoryStock(existing.id, body.stock);
  await writeAudit({
    actor: authed.admin,
    action: "inventory.stock",
    entityType: "inventory_item",
    entityId: item.id,
    entityLabel: `${item.sku} • ${item.title}`,
    before: { stock: existing.stock, reserved: existing.reserved },
    after: { stock: item.stock, reserved: item.reserved },
    ipHash,
  });

  /*
   * 0 → in stock is a RESTOCK, and the waitlist was promised an email.
   *
   * Debounced by the announcement itself (`notified_at` + `notified_kind` + a dedupe key that
   * includes the sell-out timestamp), so pressing +10 twice cannot send twice. A failure here must
   * not fail the stock write — the shelf is the important half.
   */
  let restock: Awaited<ReturnType<typeof announceRestock>> | null = null;
  if (existing.stock === 0 && item.stock > 0) {
    restock = await announceRestock({ id: item.id, title: item.title, slug: item.slug }).catch((err: unknown) => {
      console.error("[admin/inventory] restock announcement failed", err);
      return null;
    });
  }

  return ok({ ok: true, item, restock });
});

/** DELETE /api/admin/inventory?id=<uuid> */
export const DELETE = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return ok({ ok: false });
  await deleteInventoryItem(id);
  await writeAudit({ actor: authed.admin, action: "inventory.delete", entityType: "inventory_item", entityId: id, ipHash });
  return ok({ ok: true });
});
