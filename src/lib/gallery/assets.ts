import type { GalleryItemRow } from "@/lib/db/database.types";
import { FINISH_IDS, foilLabel, isFinishId, priceState, type FinishId, type MarqueeFoilEntry } from "@/lib/gallery/foil";

/**
 * The admin list shows two kinds of image side by side: items in the gallery (rows of
 * `gallery_items`, with a price tag and a publish state) and the marquee's launch cards (a foil
 * type only). This file turns both into one row shape and holds the list's filtering and sorting,
 * as pure functions so they can be tested without a browser.
 */

/** A gallery row as the admin receives it (the API adds the resolved media URLs). */
export type GalleryRow = GalleryItemRow & { poster_url?: string | null };

export type AssetSource = "gallery" | "marquee";

export interface AssetRow {
  /** `gallery:<uuid>` or `marquee:<card id>`: unique across both sources. */
  key: string;
  source: AssetSource;
  id: string;
  title: string;
  collection: string;
  thumb: string | null;
  isVideo: boolean;
  /** The foil type as stored. Anything that is not a known foil counts as "unset". */
  finish: string | null;
  /** Gallery only: the price tag. */
  price: string | null;
  /** Gallery: live or draft. Marquee cards are always live. */
  published: boolean;
  createdAt: string | null;
  sortOrder: number | null;
  /** Marquee only: the foil in the launch data, and whether the admin changed it. */
  launchFinish: FinishId | null;
  overridden: boolean;
  /** Position in its source list, for a stable sort. */
  index: number;
}

export const galleryKey = (id: string) => `gallery:${id}`;
export const marqueeKey = (id: string) => `marquee:${id}`;

export function rowsFromSources(items: readonly GalleryRow[], marquee: readonly MarqueeFoilEntry[]): AssetRow[] {
  const gallery: AssetRow[] = items.map((item, index) => ({
    key: galleryKey(item.id),
    source: "gallery",
    id: item.id,
    title: item.title,
    collection: item.collection,
    thumb: item.media_kind === "video" ? (item.poster_url ?? null) : (item.media_url ?? null),
    isVideo: item.media_kind === "video",
    finish: item.finish,
    price: item.price_label,
    published: item.published,
    createdAt: item.created_at,
    sortOrder: item.sort_order,
    launchFinish: null,
    overridden: false,
    index,
  }));
  const launch: AssetRow[] = marquee.map((card, index) => ({
    key: marqueeKey(card.id),
    source: "marquee",
    id: card.id,
    title: card.name,
    collection: card.collection,
    thumb: card.image,
    isVideo: false,
    finish: card.finish,
    price: null,
    published: true,
    createdAt: null,
    sortOrder: null,
    launchFinish: card.defaultFinish,
    overridden: card.overridden,
    index,
  }));
  return [...gallery, ...launch];
}

export type PlacementFilter = "all" | AssetSource;
export type FoilFilter = "all" | "unset" | FinishId;
export type PriceFilter = "all" | "missing" | "default" | "custom";
export type StatusFilter = "all" | "live" | "draft";
export type SortKey = "showcase" | "newest" | "title";

export interface AssetFilters {
  query: string;
  placement: PlacementFilter;
  foil: FoilFilter;
  price: PriceFilter;
  status: StatusFilter;
  sort: SortKey;
}

export const DEFAULT_FILTERS: AssetFilters = { query: "", placement: "all", foil: "all", price: "all", status: "all", sort: "showcase" };

/** Number of filters (not sort) that narrow the list, for the "Reset" affordance. */
export function activeFilterCount(f: AssetFilters): number {
  return [f.query.trim() !== "", f.placement !== "all", f.foil !== "all", f.price !== "all", f.status !== "all"].filter(Boolean).length;
}

export function matchesFilters(row: AssetRow, f: AssetFilters): boolean {
  if (f.placement !== "all" && row.source !== f.placement) return false;

  if (f.foil === "unset") {
    if (isFinishId(row.finish)) return false;
  } else if (f.foil !== "all" && row.finish !== f.foil) {
    return false;
  }

  // Price tags only exist on gallery images, so a price filter excludes marquee cards.
  if (f.price !== "all") {
    if (row.source !== "gallery") return false;
    const state = priceState(row.finish, row.price);
    const want = f.price === "missing" ? "empty" : f.price;
    if (state !== want) return false;
  }

  if (f.status === "live" && !row.published) return false;
  if (f.status === "draft" && row.published) return false;

  const q = f.query.trim().toLowerCase();
  if (q) {
    const haystack = `${row.title} ${row.collection} ${row.id} ${foilLabel(row.finish)} ${row.price ?? ""}`.toLowerCase();
    if (!q.split(/\s+/).every((word) => haystack.includes(word))) return false;
  }
  return true;
}

export function sortRows(rows: readonly AssetRow[], sort: SortKey): AssetRow[] {
  const out = [...rows];
  const gallerySpansFirst = (a: AssetRow, b: AssetRow) => (a.source === b.source ? 0 : a.source === "gallery" ? -1 : 1);
  if (sort === "title") {
    return out.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }) || a.index - b.index);
  }
  if (sort === "newest") {
    return out.sort((a, b) => gallerySpansFirst(a, b) || (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || a.index - b.index);
  }
  return out.sort(
    (a, b) => gallerySpansFirst(a, b) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.index - b.index,
  );
}

export function filterAndSort(rows: readonly AssetRow[], f: AssetFilters): AssetRow[] {
  return sortRows(rows.filter((row) => matchesFilters(row, f)), f.sort);
}

/** How many rows carry each foil (and how many are unset), for the counts in the foil filter. */
export function countByFoil(rows: readonly AssetRow[]): Record<"unset" | FinishId, number> {
  const counts = { unset: 0 } as Record<"unset" | FinishId, number>;
  for (const id of FINISH_IDS) counts[id] = 0;
  for (const row of rows) {
    if (isFinishId(row.finish)) counts[row.finish] += 1;
    else counts.unset += 1;
  }
  return counts;
}
