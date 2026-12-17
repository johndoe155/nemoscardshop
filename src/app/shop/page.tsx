import type { Metadata } from "next";
import { Shop, type ShopItem } from "@/components/Shop";
import { listPublishedInventory, toPublicInventoryItem } from "@/lib/db/inventory";
import { publicUrl, GALLERY_BUCKET } from "@/lib/storage";

// Stock moves when an order is paid. 30s matches the cache on /api/inventory so the server-rendered
// first paint and the client refresh can't disagree for long.
export const revalidate = 30;

export const metadata: Metadata = {
  title: "Shop: ready to ship",
  description: "Finished slabs and graded pieces from the bench. Sold-out runs take waitlist signups.",
};

/**
 * /shop — the storefront for `inventory_items`.
 *
 * Server-renders the first paint from the same rows the API serves (so the page is useful without
 * JS and shows real stock on first byte), then `Shop` takes over and refreshes against
 * `/api/inventory`. A DB failure degrades to an empty list rather than a 500 — the empty state
 * points people at the forge, which still works.
 */
export default async function ShopPage() {
  let items: ShopItem[] = [];
  try {
    const rows = await listPublishedInventory();
    items = rows.map((row) =>
      toPublicInventoryItem(row, row.image_path ? publicUrl(GALLERY_BUCKET(), row.image_path) : null)
    );
  } catch (err) {
    console.warn("[shop] inventory unavailable:", (err as Error).message);
  }

  return <Shop initialItems={items} />;
}
