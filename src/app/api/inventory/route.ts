import { listPublishedInventoryWithAvailability, toPublicInventoryItem } from "@/lib/db/inventory";
import { publicUrl, GALLERY_BUCKET } from "@/lib/storage";
import { getSettings } from "@/lib/db/settings";
import { ok, route } from "@/lib/api/http";

export const runtime = "nodejs";
// Inventory changes when an order is paid, so it is cached briefly rather than per request.
export const revalidate = 30;

/**
 * GET /api/inventory — published drop/shop stock for the storefront.
 *
 * This is the read side that never existed: `inventory_items` was written by the admin and read by
 * nothing, so a "sold out" item kept accepting orders. Each item reports `available`, `soldOut`,
 * `lowStock` and whether its waitlist is open.
 *
 * Availability is `stock - reserved` MINUS holds whose checkout session has already expired: the
 * row still counts as reserved until something sweeps it, and a storefront that says "sold out"
 * because of a hold that lapsed an hour ago is a lost sale. (Checkout still takes the real hold
 * under a row lock, so this figure is for display only.)
 */
export const GET = route(async () => {
  const [items, settings] = await Promise.all([listPublishedInventoryWithAvailability(), getSettings().catch(() => null)]);
  const cards = items.map(({ item, available }) =>
    toPublicInventoryItem(item, item.image_path ? publicUrl(GALLERY_BUCKET(), item.image_path) : null, available)
  );
  return ok({
    items: cards,
    // The forge catalog prices live in code; these are the additional ready-made pieces.
    productionDaysMin: settings?.productionDaysMin ?? null,
    productionDaysMax: settings?.productionDaysMax ?? null,
  });
});
