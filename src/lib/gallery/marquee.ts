import { galleryData } from "@/data/gallery";
import { isFinishId, type FinishId, type MarqueeFoilEntry } from "@/lib/gallery/foil";

/**
 * The marquee's cards are the launch set in `src/data/gallery.ts`; an admin can change each card's
 * foil type (stored in `marquee_foil_tags`, see lib/db/marqueeFoil.ts). Pure helpers, shared by the
 * admin page, the API route and the tests.
 */

const LAUNCH_FOIL = new Map<string, FinishId>(galleryData.map((card) => [card.id, card.style]));

/** True for the id of a card that exists in the launch data. */
export const isMarqueeCardId = (id: string): boolean => LAUNCH_FOIL.has(id);

/** The foil baked into the launch data for a card, or `null` for an unknown id. */
export const launchFoilOf = (id: string): FinishId | null => LAUNCH_FOIL.get(id) ?? null;

/**
 * Every launch card with its current foil, in marquee order.
 *
 * @param foils        card id → foil the admin chose (rows of `marquee_foil_tags`)
 * @param mediaByPath  default image path → replacement URL (Content → Images), so the thumbnail
 *                     matches what the marquee actually shows
 */
export function buildMarqueeEntries(
  foils: Readonly<Record<string, string>> = {},
  mediaByPath: Readonly<Record<string, string>> = {},
): MarqueeFoilEntry[] {
  return galleryData.map((card) => {
    const chosen = foils[card.id];
    const finish = isFinishId(chosen) ? chosen : card.style;
    return {
      id: card.id,
      name: card.name,
      collection: card.collection,
      image: mediaByPath[card.image] ?? card.image,
      defaultFinish: card.style,
      finish,
      overridden: finish !== card.style,
    };
  });
}
