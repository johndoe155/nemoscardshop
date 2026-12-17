import { Home } from "@/components/Home";
import { listPublishedGalleryCards } from "@/lib/db/gallery";
import { getMarqueeFoilOverrides } from "@/lib/db/marqueeFoil";
import type { FoilOverrides, GalleryCard } from "@/data/gallery";

// ISR: the published gallery is re-read at most once a minute; everything else on the page is
// client-rendered exactly as before. Admin saves call revalidatePath("/") so edits show at once.
export const revalidate = 60;

export default async function HomePage() {
  let initialGallery: GalleryCard[] = [];
  let marqueeFoils: FoilOverrides = {};
  try {
    initialGallery = await listPublishedGalleryCards();
  } catch (err) {
    // Database not reachable (fresh install / build without env): the Gallery uses its static set.
    console.warn("[home] published gallery unavailable, using static dataset:", (err as Error).message);
  }
  try {
    marqueeFoils = await getMarqueeFoilOverrides();
  } catch (err) {
    // Also covers "migration not applied yet": the marquee keeps the foil types from the launch data.
    console.warn("[home] marquee foil edits unavailable, using launch foil types:", (err as Error).message);
  }
  return <Home initialGallery={initialGallery} marqueeFoils={marqueeFoils} />;
}
