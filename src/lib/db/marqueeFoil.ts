import "server-only";
import { db, DbError } from "./client";
import type { FoilOverrides } from "@/data/gallery";
import { isMarqueeCardId } from "@/lib/gallery/marquee";
import { isFinishId, type FinishId } from "@/lib/pricing/catalog";

/**
 * Foil-type edits for the home marquee's launch cards (table `marquee_foil_tags`).
 * No row for a card means "show the foil from the launch data", so an empty table is a no-op.
 */

export interface MarqueeFoilRow {
  card_id: string;
  finish: string;
  updated_at: string;
  updated_by: string | null;
}

export async function listMarqueeFoilRows(): Promise<MarqueeFoilRow[]> {
  const { data, error } = await db().from("marquee_foil_tags").select("*");
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data ?? [];
}

/** Public read: card id → foil, only for cards that were edited, and only for foils the site knows. */
export async function getMarqueeFoilOverrides(): Promise<FoilOverrides> {
  const out: Record<string, FinishId> = {};
  for (const row of await listMarqueeFoilRows()) {
    if (isMarqueeCardId(row.card_id) && isFinishId(row.finish)) out[row.card_id] = row.finish;
  }
  return out;
}

/** Sets the foil of many launch cards at once (one statement). Returns the stored rows. */
export async function setMarqueeFoils(cardIds: readonly string[], finish: FinishId, adminId: string): Promise<MarqueeFoilRow[]> {
  const now = new Date().toISOString();
  const { data, error } = await db()
    .from("marquee_foil_tags")
    .upsert(
      cardIds.map((card_id) => ({ card_id, finish, updated_by: adminId, updated_at: now })),
      { onConflict: "card_id" },
    )
    .select("*");
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data ?? [];
}

/** Puts cards back on the foil from the launch data (deletes their override rows). */
export async function clearMarqueeFoils(cardIds: readonly string[]): Promise<string[]> {
  const { data, error } = await db().from("marquee_foil_tags").delete().in("card_id", [...cardIds]).select("card_id");
  if (error) throw new DbError(error.message, error.code, error.hint);
  return (data ?? []).map((row) => row.card_id);
}
