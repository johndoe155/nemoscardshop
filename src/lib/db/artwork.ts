import "server-only";
import { db, DbError } from "./client";
import type { ArtworkRow } from "./database.types";

export interface CreateArtworkInput {
  storageBucket: string;
  storagePath: string;
  originalFilename: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  width?: number | null;
  height?: number | null;
  sourceKind: "upload" | "nft";
  sourceUrl?: string | null;
  nft?: {
    chain: string;
    contract: string;
    tokenId: string;
    collection: string | null;
    name: string | null;
    /** Full raw metadata payload as seen at lookup time — the permanent provenance record. */
    metadata: Record<string, unknown> | null;
    lookupAt: string | null;
  } | null;
}

export async function createArtworkAsset(input: CreateArtworkInput): Promise<ArtworkRow> {
  const { data, error } = await db()
    .from("artwork_assets")
    .insert({
      storage_bucket: input.storageBucket,
      storage_path: input.storagePath,
      original_filename: input.originalFilename,
      content_type: input.contentType,
      size_bytes: input.sizeBytes,
      width: input.width ?? null,
      height: input.height ?? null,
      source_kind: input.sourceKind,
      source_url: input.sourceUrl ?? null,
      nft_contract: input.nft?.contract ?? null,
      nft_token_id: input.nft?.tokenId ?? null,
      nft_collection: input.nft?.collection ?? null,
      nft_name: input.nft?.name ?? null,
      nft_chain: input.nft?.chain ?? null,
      nft_metadata: (input.nft?.metadata ?? null) as never,
      nft_lookup_at: input.nft?.lookupAt ?? null,
      status: "pending",
    })
    .select("*")
    .single();

  if (error) {
    // The same object path can only ever be registered once. A retry after a flaky response used to
    // surface as a 500; the existing row is the correct answer.
    if (error.code === "23505") {
      const existing = await findArtworkByPath(input.storageBucket, input.storagePath);
      if (existing) return existing;
    }
    throw new DbError(error.message, error.code, error.hint, error.details);
  }
  return data;
}

export async function findArtworkByPath(bucket: string, path: string): Promise<ArtworkRow | null> {
  const { data, error } = await db()
    .from("artwork_assets")
    .select("*")
    .eq("storage_bucket", bucket)
    .eq("storage_path", path)
    .maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  return data;
}

export async function getArtworkAsset(id: string): Promise<ArtworkRow | null> {
  const { data, error } = await db().from("artwork_assets").select("*").eq("id", id).maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  return data;
}

/** Every artwork asset attached to an order (full-resolution originals live in private storage). */
export async function listArtworkForOrder(orderId: string): Promise<ArtworkRow[]> {
  const { data, error } = await db().from("artwork_assets").select("*").eq("order_id", orderId).order("created_at", { ascending: true });
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  return data ?? [];
}

/**
 * Claims an artwork for a checkout session, so ONE asset can only ever feed one checkout.
 *
 * Two browser tabs (or two customers sharing a link) could previously check out the same artwork
 * id twice; the second order then inherited an asset already attached to the first.
 *
 * This is ONE conditional UPDATE inside `reserve_artwork_for_session` (migration
 * 20261205000000_launch_blockers_round2), taken under an advisory lock on the asset id. The old
 * version did a read, decided in JavaScript, and then updated with a WHERE clause that did not
 * mention the reservation at all — so two callers could both believe they had won, and the loser's
 * UPDATE simply matched nothing, which the follow-up read reported as "reserved elsewhere" even
 * when the row was still free. The claim also now EXPIRES: a reservation older than `ttlMinutes`
 * is treated as abandoned, so a checkout whose `checkout.session.expired` webhook never arrived
 * cannot pin an artwork for ever.
 *
 * Re-claiming for the same session is a no-op (so a customer retrying their own checkout is never
 * punished).
 */
export async function reserveArtworkForSession(
  artworkId: string,
  sessionId: string,
  ttlMinutes = 60
): Promise<{ ok: true } | { ok: false; reason: "attached" | "reserved_elsewhere" | "missing" }> {
  const { data, error } = await db().rpc("reserve_artwork_for_session", {
    p_artwork_id: artworkId,
    p_session_key: sessionId,
    p_ttl_minutes: ttlMinutes,
  });
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);

  switch (data) {
    case "reserved":
      return { ok: true };
    case "attached":
      return { ok: false, reason: "attached" };
    case "missing":
      return { ok: false, reason: "missing" };
    default:
      return { ok: false, reason: "reserved_elsewhere" };
  }
}

/** Drops a hold (expired/cancelled checkout) so the artwork can be used again. */
export async function releaseArtworkReservation(sessionId: string): Promise<void> {
  const { error } = await db()
    .from("artwork_assets")
    .update({ reserved_session_id: null, reserved_at: null })
    .eq("reserved_session_id", sessionId)
    .eq("status", "pending")
    .is("order_id", null);
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
}

/** Marks assets recorded against a purged order as released from storage. */
export async function markArtworkOrphaned(orderId: string): Promise<void> {
  const { error } = await db().from("artwork_assets").update({ status: "orphaned" }).eq("order_id", orderId);
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
}
