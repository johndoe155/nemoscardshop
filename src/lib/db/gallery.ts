export type { GalleryItemRow } from "./database.types";
import "server-only";
import { db, unwrap, DbError } from "./client";
import type { Database, GalleryItemRow } from "./database.types";
import { env } from "@/lib/env";
import type { GalleryCard } from "@/data/gallery";
import { priceAfterFoilChange, type FinishId, type PriceChangeMode } from "@/lib/gallery/foil";

export interface CreateGalleryItemInput {
  title: string;
  collection: string;
  finish: string;
  subFinish: string | null;
  type: "1/1" | "batch";
  mediaKind: "image" | "video";
  storagePath: string;
  posterPath: string | null;
  quote: string | null;
  commissioner: string | null;
  priceLabel: string | null;
  year: number | null;
  published: boolean;
  mediaUrl?: string | null;
  /** Explicit position; omitted means "after everything else". */
  sortOrder?: number | null;
}

/** Public URL for an object in the public gallery bucket. */
export function galleryMediaUrl(row: Pick<GalleryItemRow, "media_url" | "storage_bucket" | "storage_path">): string {
  if (row.media_url) return row.media_url;
  const base = env().SUPABASE_URL;
  if (!base || !row.storage_path) return "";
  const bucket = row.storage_bucket ?? env().SUPABASE_GALLERY_BUCKET;
  return `${base}/storage/v1/object/public/${bucket}/${row.storage_path}`;
}

export function galleryPosterUrl(row: GalleryItemRow): string | null {
  if (!row.poster_path) return null;
  const base = env().SUPABASE_URL;
  if (!base) return null;
  const bucket = row.storage_bucket ?? env().SUPABASE_GALLERY_BUCKET;
  return `${base}/storage/v1/object/public/${bucket}/${row.poster_path}`;
}

export function toGalleryCard(row: GalleryItemRow): GalleryCard {
  return {
    id: row.id,
    name: row.title,
    collection: row.collection,
    style: row.finish as GalleryCard["style"],
    type: row.type,
    image: galleryMediaUrl(row),
    quote: row.quote ?? undefined,
    commissioner: row.commissioner ?? undefined,
    price: row.price_label ?? "",
    year: String(row.year ?? new Date().getFullYear()),
    // Without these a video item published from the admin loses its kind and its poster frame and
    // renders as an empty tile with a <img> pointing at an .mp4.
    mediaKind: row.media_kind,
    poster: galleryPosterUrl(row) ?? undefined,
  };
}

export async function getGalleryItem(id: string): Promise<GalleryItemRow | null> {
  const { data, error } = await db().from("gallery_items").select("*").eq("id", id).maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data;
}

export async function listGalleryItems(includeUnpublished = true): Promise<GalleryItemRow[]> {
  let query = db().from("gallery_items").select("*");
  if (!includeUnpublished) query = query.eq("published", true);
  const { data, error } = await query.order("sort_order", { ascending: true }).order("created_at", { ascending: true });
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data ?? [];
}

/** Published items mapped onto the public gallery's card shape (newest uploads first). */
export async function listPublishedGalleryCards(): Promise<GalleryCard[]> {
  const rows = await listGalleryItems(false);
  return rows.map(toGalleryCard);
}

/** Gap left between auto-assigned positions so an admin can slot an item in between by hand. */
const SORT_STEP = 10;
/** `sort_order` is a Postgres `integer`; stay well inside its range. */
const SORT_CEILING = 2_000_000_000;

export async function createGalleryItem(input: CreateGalleryItemInput): Promise<GalleryItemRow> {
  // The same uploaded object can only ever be one gallery item. A client that retries "register"
  // after a dropped response (the batch uploader does) gets the item it already created back
  // instead of a duplicate tile.
  if (!input.mediaUrl && input.storagePath) {
    const { data: existing } = await db().from("gallery_items").select("*").eq("storage_path", input.storagePath).limit(1);
    if (existing?.[0]) return existing[0];
  }

  const { data: maxRow } = await db().from("gallery_items").select("sort_order").order("sort_order", { ascending: false }).limit(1);
  // "After everything else". This used to be `(max + 1) * 10`, which multiplies by ten on every
  // upload (10, 110, 1110, …) and overflows the integer column on the tenth item.
  const nextOrder = Math.min((maxRow?.[0]?.sort_order ?? 0) + SORT_STEP, SORT_CEILING);
  const sortOrder = input.sortOrder ?? nextOrder;

  const { data, error } = await db()
    .from("gallery_items")
    .insert({
      title: input.title,
      collection: input.collection,
      finish: input.finish,
      sub_finish: input.subFinish,
      type: input.type,
      media_kind: input.mediaKind,
      storage_bucket: input.mediaUrl ? null : env().SUPABASE_GALLERY_BUCKET,
      storage_path: input.mediaUrl ? null : input.storagePath,
      media_url: input.mediaUrl ?? null,
      poster_path: input.posterPath,
      quote: input.quote,
      commissioner: input.commissioner,
      price_label: input.priceLabel,
      year: input.year,
      published: input.published,
      sort_order: sortOrder,
    })
    .select("*")
    .single();
  return unwrap({ data, error }, "createGalleryItem") as GalleryItemRow;
}

export async function updateGalleryItem(id: string, input: Partial<CreateGalleryItemInput>): Promise<GalleryItemRow> {
  const patch: Database["public"]["Tables"]["gallery_items"]["Update"] = { updated_at: new Date().toISOString() };
  if (input.title !== undefined) patch.title = input.title;
  if (input.collection !== undefined) patch.collection = input.collection;
  if (input.finish !== undefined) patch.finish = input.finish;
  if (input.subFinish !== undefined) patch.sub_finish = input.subFinish;
  if (input.type !== undefined) patch.type = input.type;
  if (input.mediaKind !== undefined) patch.media_kind = input.mediaKind;
  if (input.storagePath !== undefined) patch.storage_path = input.storagePath;
  if (input.posterPath !== undefined) patch.poster_path = input.posterPath;
  if (input.quote !== undefined) patch.quote = input.quote;
  if (input.commissioner !== undefined) patch.commissioner = input.commissioner;
  if (input.priceLabel !== undefined) patch.price_label = input.priceLabel;
  if (input.year !== undefined) patch.year = input.year;
  if (input.published !== undefined) patch.published = input.published;
  if (input.sortOrder !== undefined && input.sortOrder !== null) patch.sort_order = input.sortOrder;

  const { data, error } = await db().from("gallery_items").update(patch).eq("id", id).select("*").maybeSingle();
  return unwrap({ data, error }, "updateGalleryItem") as GalleryItemRow;
}

export async function deleteGalleryItem(id: string): Promise<void> {
  const { error } = await db().from("gallery_items").delete().eq("id", id);
  if (error) throw new DbError(error.message, error.code, error.hint);
}

export interface BulkGalleryChange {
  /** New foil type for every item. */
  finish?: FinishId;
  /** What happens to price tags when `finish` is set (see `priceAfterFoilChange`). Default `sync`. */
  priceMode?: PriceChangeMode;
  published?: boolean;
}

export interface BulkGalleryResult {
  /** Rows that actually changed, as stored. */
  items: GalleryItemRow[];
  /** Ids that were asked for but no longer exist. */
  missing: string[];
  /** Items that were already in the requested state. */
  unchanged: number;
  /** Items whose price tag was rewritten to the new foil's default. */
  priceUpdated: number;
  /** Items whose custom price tag was deliberately left alone. */
  customKept: number;
}

type GalleryUpdate = Database["public"]["Tables"]["gallery_items"]["Update"];

/**
 * Applies one change to many gallery items.
 *
 * Each item's patch is worked out from its CURRENT row (a custom price must be recognised as
 * custom), then items with an identical patch are written together, so a hundred-item selection
 * costs one read and one or two writes, not a hundred round trips.
 */
export async function bulkUpdateGalleryItems(ids: readonly string[], change: BulkGalleryChange): Promise<BulkGalleryResult> {
  const unique = [...new Set(ids)];
  const { data, error } = await db().from("gallery_items").select("*").in("id", unique);
  if (error) throw new DbError(error.message, error.code, error.hint);
  const rows = data ?? [];
  const found = new Set(rows.map((row) => row.id));
  const missing = unique.filter((id) => !found.has(id));

  const mode = change.priceMode ?? "sync";
  const groups = new Map<string, { patch: GalleryUpdate; ids: string[] }>();
  let unchanged = 0;
  let priceUpdated = 0;
  let customKept = 0;

  for (const row of rows) {
    const patch: GalleryUpdate = {};
    if (change.finish) {
      if (row.finish !== change.finish) patch.finish = change.finish;
      // A sub-finish (plain / silver / gold) only exists on Base; leaving it on another foil would be stale.
      if (change.finish !== "base" && row.sub_finish !== null) patch.sub_finish = null;
      const decision = priceAfterFoilChange(row.finish, change.finish, row.price_label, mode);
      if (decision.changed) {
        patch.price_label = decision.price;
        priceUpdated += 1;
      }
      if (decision.keptCustom && row.finish !== change.finish) customKept += 1;
    }
    if (change.published !== undefined && row.published !== change.published) patch.published = change.published;

    if (Object.keys(patch).length === 0) {
      unchanged += 1;
      continue;
    }
    const signature = JSON.stringify(Object.entries(patch).sort(([a], [b]) => a.localeCompare(b)));
    const group = groups.get(signature);
    if (group) group.ids.push(row.id);
    else groups.set(signature, { patch, ids: [row.id] });
  }

  const items: GalleryItemRow[] = [];
  const now = new Date().toISOString();
  for (const { patch, ids: groupIds } of groups.values()) {
    const { data: updated, error: updateError } = await db()
      .from("gallery_items")
      .update({ ...patch, updated_at: now })
      .in("id", groupIds)
      .select("*");
    if (updateError) throw new DbError(updateError.message, updateError.code, updateError.hint);
    items.push(...(updated ?? []));
  }
  return { items, missing, unchanged, priceUpdated, customKept };
}
