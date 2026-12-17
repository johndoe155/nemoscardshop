import { describe, expect, it } from "vitest";
import { galleryData, resolveGalleryCards, type GalleryCard } from "@/data/gallery";
import { slabCards } from "@/data/slabCards";

/**
 * The flat gallery's launch set.
 *
 * `Gallery({ cards = galleryData })` looked like a fallback but never was one: a default parameter
 * only applies to `undefined`, and the home page always passes an array. With nothing published in
 * /admin/gallery that array is empty, so the whole flat gallery rendered as "NOTHING HERE YET".
 * `resolveGalleryCards` is the single place the decision is made, so it is pinned here.
 */

function published(overrides: Partial<GalleryCard> = {}): GalleryCard {
  return {
    id: "6f1c2d3e-0000-4000-8000-000000000001",
    name: "Owner upload",
    collection: "Azuki",
    style: "holo",
    type: "1/1",
    image: "https://example.supabase.co/storage/v1/object/public/gallery/a.jpg",
    price: "$40",
    year: "2026",
    ...overrides,
  };
}

describe("resolveGalleryCards", () => {
  it("shows the launch set when nothing is published (undefined, null or empty)", () => {
    expect(resolveGalleryCards(undefined)).toBe(galleryData);
    expect(resolveGalleryCards(null)).toBe(galleryData);
    expect(resolveGalleryCards([])).toBe(galleryData);
    expect(galleryData).toHaveLength(42);
  });

  it("does not let published rows that cannot render blank the gallery", () => {
    expect(resolveGalleryCards([published({ image: "" }), published({ image: "   " })])).toBe(galleryData);
  });

  it("lets the owner's published items take over once at least one is usable, in order", () => {
    const first = published({ id: "1" });
    const second = published({ id: "2", mediaKind: "video", poster: "https://example.supabase.co/p.jpg" });
    const out = resolveGalleryCards([first, published({ id: "blank", image: "" }), second]);
    expect(out.map((c) => c.id)).toEqual(["1", "2"]);
  });

  it("returns a copy of the published list, never the caller's array", () => {
    const input = [published()];
    const out = resolveGalleryCards(input);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
  });
});

describe("launch data", () => {
  it("gives every gallery card a public /gallery image and a unique id", () => {
    expect(galleryData.every((card) => /^\/gallery\/.+\.jpe?g$/i.test(card.image))).toBe(true);
    expect(new Set(galleryData.map((card) => card.id)).size).toBe(galleryData.length);
  });

  it("keeps the vault on its own static list of 42 slabs, independent of anything published", () => {
    expect(slabCards).toHaveLength(42);
    expect(slabCards.every((card) => card.art.startsWith("/cards/"))).toBe(true);
  });
});
