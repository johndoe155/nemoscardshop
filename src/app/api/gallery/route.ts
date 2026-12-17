import { listPublishedGalleryCards } from "@/lib/db/gallery";
import { ok, route } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/gallery — published finished-card entries managed from /admin/gallery. */
export const GET = route(async () => {
  const items = await listPublishedGalleryCards();
  return ok({ items });
});
