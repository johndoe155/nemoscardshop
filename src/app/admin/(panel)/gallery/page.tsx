import type { GalleryItemRow } from "@/lib/db/database.types";
import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { listGalleryItems, galleryMediaUrl, galleryPosterUrl } from "@/lib/db/gallery";
import { listMarqueeFoilRows } from "@/lib/db/marqueeFoil";
import { listMediaOverrideRows } from "@/lib/db/siteContent";
import { buildMarqueeEntries } from "@/lib/gallery/marquee";
import type { MarqueeFoilEntry } from "@/lib/gallery/foil";
import { GalleryAdminManager } from "./GalleryAdminManager";

export default async function AdminGalleryPage() {
  await requireAdminPage();

  let items: GalleryItemRow[] = [];
  try {
    items = (await listGalleryItems(true)).map((row) => ({ ...row, media_url: galleryMediaUrl(row), poster_url: galleryPosterUrl(row) }));
  } catch (err) {
    console.error("[admin-gallery] DB error:", err);
  }

  // Marquee images: the launch cards with the admin's foil edits applied. If the edits table is not
  // there yet (migration pending) the list still renders from the launch data, read-only in effect.
  let marquee: MarqueeFoilEntry[] = buildMarqueeEntries();
  let marqueeReady = true;
  try {
    const [foilRows, mediaRows] = await Promise.all([listMarqueeFoilRows(), listMediaOverrideRows()]);
    marquee = buildMarqueeEntries(
      Object.fromEntries(foilRows.map((row) => [row.card_id, row.finish])),
      Object.fromEntries(mediaRows.map((row) => [row.key, row.url])),
    );
  } catch (err) {
    marqueeReady = false;
    console.error("[admin-gallery] marquee foil tags unavailable:", err);
  }

  return (
    <div className="space-y-8">
      <div>
        <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">
          CURATION
        </div>
        <h1 className="font-display font-black text-[28px] uppercase tracking-tight">
          Vault Gallery Showcase
        </h1>
      </div>

      <GalleryAdminManager initialItems={items} initialMarquee={marquee} marqueeReady={marqueeReady} />
    </div>
  );
}
