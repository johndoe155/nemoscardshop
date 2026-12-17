import { revalidatePath } from "next/cache";
import { bulkUpdateGalleryItems, galleryMediaUrl, galleryPosterUrl } from "@/lib/db/gallery";
import { writeAudit } from "@/lib/db/audit";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { notFound, ok, parse, readJson } from "@/lib/api/http";
import { galleryBulkSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PATCH /api/admin/gallery/bulk — apply one change (foil type, publish state) to many gallery
 * items in a single request.
 *
 * Price tags follow the foil according to `priceMode` (see `galleryBulkSchema`). The default,
 * `sync`, moves an item's price to the new foil's default only when the price is empty or is still
 * the old foil's default, so an admin's hand-set price is never overwritten by a bulk action.
 */
export const PATCH = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const body = parse(galleryBulkSchema, await readJson(req));
  const requested = new Set(body.ids).size;

  const result = await bulkUpdateGalleryItems(body.ids, { finish: body.finish, priceMode: body.priceMode, published: body.published });
  if (result.missing.length === requested) throw notFound("Those images no longer exist. Reload the page");

  if (result.items.length > 0) {
    await writeAudit({
      actor: authed.admin,
      action: "gallery.bulk_update",
      entityType: "gallery_item",
      entityId: "bulk",
      entityLabel: `${result.items.length} image${result.items.length === 1 ? "" : "s"}`,
      after: {
        ...(body.finish !== undefined ? { finish: body.finish, priceMode: body.priceMode ?? "sync" } : {}),
        ...(body.published !== undefined ? { published: body.published } : {}),
        ids: result.items.slice(0, 50).map((row) => row.id),
        priceUpdated: result.priceUpdated,
        customKept: result.customKept,
      },
      ipHash,
    });
    // The live gallery is ISR (revalidate = 60); a change made here should show at once.
    revalidatePath("/");
  }

  return ok({
    ok: true,
    items: result.items.map((row) => ({ ...row, media_url: galleryMediaUrl(row), poster_url: galleryPosterUrl(row) })),
    summary: {
      requested,
      updated: result.items.length,
      unchanged: result.unchanged,
      missing: result.missing.length,
      priceUpdated: result.priceUpdated,
      customKept: result.customKept,
    },
  });
});
