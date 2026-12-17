import "server-only";
import { timingSafeEqual } from "node:crypto";
import { db, DbError } from "./client";
import type { ArtworkSnapshot, CheckoutCartRow } from "./database.types";
import { randomToken, sha256Hex } from "@/lib/tokens";
import { openSecret, sealSecret } from "@/lib/crypto/secretBox";

/**
 * Server-side cart for a Stripe Checkout Session.
 *
 * The cart used to travel in `session.metadata.cart` as one JSON string. Stripe caps every metadata
 * VALUE at 500 characters, and a cart line carries an artwork snapshot (name, collection, storage
 * path, dimensions), so two lines — or one long NFT name — pushed the value over the limit. Stripe
 * then rejected the whole `sessions.create` call with an `invalid_request_error` and the customer
 * saw "We couldn't start checkout" (a 502) for a cart that was perfectly valid.
 *
 * The cart now lives here, keyed by the checkout attempt, and Stripe carries only short mirrors
 * (`cart_id`, the legacy single-line fields and a line count) that are individually well under 500
 * characters. `return_token_hash` is the second factor that lets `/api/checkout/status` disclose an
 * order: a leaked `cs_…` session id on its own is no longer enough.
 */

export interface CheckoutCartLine {
  /**
   * The artwork this line prints, or `null` for a READY-MADE piece.
   *
   * A `/shop` item is already finished, so there is nothing to upload — "Buy now" used to dump the
   * buyer on the forge, which refuses to check out without an artwork, making every stock item
   * unbuyable. Stock lines carry the piece's own image path in `artwork` instead.
   */
  artwork_id: string | null;
  name: string | null;
  title: string;
  collection: string | null;
  finish: string;
  sub_finish: string;
  slab: string;
  quantity: number;
  unit_price_cents: number;
  artwork: ArtworkSnapshot;
  /** Set on a ready-made piece: the `inventory_items` row this line sells. */
  inventory_item_id?: string | null;
}

export interface CheckoutCartHold {
  item_id: string;
  quantity: number;
}

export interface SaveCheckoutCartInput {
  attemptKey: string;
  fingerprint: string;
  email: string;
  country: string;
  /**
   * The phone the buyer typed on OUR form.
   *
   * It is written to the Stripe Customer as well, but the order is built in the webhook from the
   * Stripe Session — and a session can come back without `customer_details.phone` (the field was
   * disabled for a while, and a buyer can still leave it empty in a future flow). Keeping the form
   * value here means the order and the shipping label always have the number the customer gave us.
   */
  phone: string | null;
  quotedTotalCents: number;
  cart: CheckoutCartLine[];
  inventory: CheckoutCartHold[];
  policyVersion: string;
  consent: { acceptedAt: string; ipHash: string | null };
  /** When the Stripe session (and therefore the stock hold) expires. */
  expiresAt: string;
}

export interface SavedCheckoutCart {
  id: string;
  /**
   * The raw token to hand to the buyer's browser as an httpOnly cookie. The database keeps its
   * SHA-256 (what the return page compares) and a sealed copy (so a replay can re-issue it); the
   * plaintext is never stored.
   *
   * Empty when the row already holds a token this server can no longer re-issue — in that case the
   * buyer's existing cookie stays valid and the caller must not overwrite it.
   */
  returnToken: string;
  /**
   * The Stripe session this cart already created, if any. A retry of the same attempt must replay
   * it instead of creating a second payment page for one hold.
   */
  stripeSessionId: string | null;
}

function sameToken(a: string | null, b: string | null): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const CART_REFRESH_COLUMNS = "id, return_token_hash, return_token_sealed, stripe_session_id";

/**
 * Creates (or refreshes) the cart row for this checkout attempt.
 *
 * The return token belongs to the ROW, not to the call. It used to be minted again on every upsert,
 * so anything that replayed the attempt — a retry after a lost response, a second tab, a double
 * submit — silently invalidated the cookie the buyer's browser already held, and the return page
 * could no longer confirm the order it had just paid for.
 *
 *   • new row            → a fresh token is minted and stored (hash + sealed copy);
 *   • existing row       → the stored token is re-issued from its sealed copy, so the cookie already
 *                          in the browser keeps working and a lost response is still recoverable;
 *   • sealed copy lost   → the token is NOT rotated (that would strand a browser that holds the
 *                          current one); the caller gets `""` and leaves the existing cookie alone.
 *
 * The fingerprint is part of the conflict key, so an edited cart is a different row with its own
 * token and its own session.
 */
export async function saveCheckoutCart(input: SaveCheckoutCartInput): Promise<SavedCheckoutCart> {
  const returnToken = randomToken(32);
  const returnTokenHash = await sha256Hex(returnToken);
  const now = new Date().toISOString();

  const record = {
    attempt_key: input.attemptKey,
    fingerprint: input.fingerprint,
    return_token_hash: returnTokenHash,
    return_token_sealed: await sealSecret(returnToken),
    email: input.email.toLowerCase(),
    country: input.country.toUpperCase(),
    phone: input.phone?.trim() ? input.phone.trim() : null,
    quoted_total_cents: input.quotedTotalCents,
    cart: input.cart as unknown as never,
    inventory: input.inventory as unknown as never,
    policy_version: input.policyVersion,
    consent: input.consent as unknown as never,
    expires_at: input.expiresAt,
    updated_at: now,
  };

  // INSERT first: the common case (a new attempt) is one round trip, and a concurrent insert for
  // the same (attempt, fingerprint) is reported as a unique violation instead of overwriting the
  // token the winner just stored.
  const inserted = await db().from("checkout_carts").insert(record).select(CART_REFRESH_COLUMNS).maybeSingle();
  if (inserted.error && inserted.error.code !== "23505") {
    throw new DbError(`saveCheckoutCart: ${inserted.error.message}`, inserted.error.code, inserted.error.hint, inserted.error.details);
  }
  if (inserted.data) return toSavedCart(inserted.data, returnToken);

  // The row already exists: refresh the mutable fields, never the token or the session id.
  const updated = await db()
    .from("checkout_carts")
    .update({
      email: record.email,
      country: record.country,
      phone: record.phone,
      quoted_total_cents: record.quoted_total_cents,
      cart: record.cart,
      inventory: record.inventory,
      policy_version: record.policy_version,
      consent: record.consent,
      expires_at: record.expires_at,
      updated_at: now,
    })
    .eq("attempt_key", input.attemptKey)
    .eq("fingerprint", input.fingerprint)
    .select(CART_REFRESH_COLUMNS)
    .maybeSingle();
  if (updated.error) throw new DbError(`saveCheckoutCart: ${updated.error.message}`, updated.error.code, updated.error.hint, updated.error.details);
  if (!updated.data) throw new DbError("saveCheckoutCart: the cart row disappeared while it was being refreshed");
  return toSavedCart(updated.data, null);
}

async function toSavedCart(
  row: { id: unknown; return_token_hash: unknown; return_token_sealed?: unknown; stripe_session_id: unknown },
  minted: string | null
): Promise<SavedCheckoutCart> {
  const storedHash = typeof row.return_token_hash === "string" ? row.return_token_hash : null;
  const sealed = typeof row.return_token_sealed === "string" ? row.return_token_sealed : null;
  let returnToken = "";
  if (minted !== null && sameToken(storedHash, await sha256Hex(minted))) returnToken = minted;
  else if (sealed) {
    const opened = await openSecret(sealed);
    // Only re-issue a token that still matches the hash the row authorises.
    if (opened && sameToken(storedHash, await sha256Hex(opened))) returnToken = opened;
  }
  return {
    id: row.id as string,
    returnToken,
    stripeSessionId: (row.stripe_session_id as string | null) ?? null,
  };
}

/**
 * The Stripe session this attempt already created, if any.
 *
 * The checkout route uses this on its failure path: stock may only be released for an attempt that
 * has no session, because a session that exists is still selling the stock it was created for.
 */
export async function findAttemptSessionId(attemptKey: string): Promise<string | null> {
  const { data, error } = await db()
    .from("checkout_carts")
    .select("stripe_session_id")
    .eq("attempt_key", attemptKey)
    .not("stripe_session_id", "is", null)
    .limit(1)
    .maybeSingle();
  if (error) throw new DbError(`findAttemptSessionId: ${error.message}`, error.code, error.hint, error.details);
  return (data?.stripe_session_id as string | null) ?? null;
}

/** Stamps the Stripe session id onto the cart once Stripe has handed one back. */
export async function attachStripeSession(cartId: string, stripeSessionId: string, expiresAt?: string): Promise<void> {
  const { error } = await db()
    .from("checkout_carts")
    .update({
      stripe_session_id: stripeSessionId,
      // The expiry that was actually sent to Stripe, so the row never claims a different lifetime.
      ...(expiresAt ? { expires_at: expiresAt } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", cartId);
  // A cart can only ever belong to one session, and the id is unique, so a conflict means a retry
  // raced us to the same answer. Anything else is a real failure.
  if (error && error.code !== "23505") throw new DbError(`attachStripeSession: ${error.message}`, error.code, error.hint, error.details);
}

export interface LoadedCheckoutCart {
  id: string;
  cart: CheckoutCartLine[];
  inventory: CheckoutCartHold[];
  policyVersion: string;
  /** The destination quoted on our form — the shipping rate was computed for this country alone. */
  country: string;
  /** The phone typed on our form, if any (the webhook's fallback for `customer_details.phone`). */
  phone: string | null;
  consent: { acceptedAt: string; ipHash: string | null };
  quotedTotalCents: number;
  attemptKey: string;
  /**
   * When the cart was closed by a completed order.
   *
   * This is the webhook's "settlement already ran" marker: stock settlement commits the inventory
   * holds (which RELEASES the reservation rows), so re-running it on a later duplicate delivery
   * would reserve the units a second time and decrement stock twice. A completed cart means the
   * order behind it was settled exactly once.
   */
  completedAt: string | null;
}

/** Exposed for tests: the cart JSONB is read by the webhook and must tolerate every legacy shape. */
export function parseCartLinesForTest(raw: unknown): CheckoutCartLine[] {
  return parseLines(raw);
}

function parseLines(raw: unknown): CheckoutCartLine[] {
  if (!Array.isArray(raw)) return [];
  const lines: CheckoutCartLine[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    /*
     * A line is valid with EITHER an artwork id (a forged slab) OR an inventory item id (a
     * ready-made piece — nothing to print). Requiring `artwork_id` here silently dropped every
     * stock line from the cart the webhook turns into order_items, so the piece sold, shipped
     * nothing, and only the inventory hold remembered it existed.
     */
    const artworkId = typeof e.artwork_id === "string" ? e.artwork_id : null;
    const stockItemId = typeof e.inventory_item_id === "string" ? e.inventory_item_id : null;
    if (!artworkId && !stockItemId) continue;
    const quantity = Number(e.quantity);
    const unit = Number(e.unit_price_cents);
    lines.push({
      artwork_id: artworkId,
      inventory_item_id: stockItemId,
      name: typeof e.name === "string" ? e.name : null,
      title: typeof e.title === "string" ? e.title : "Custom slab",
      collection: typeof e.collection === "string" ? e.collection : null,
      finish: typeof e.finish === "string" ? e.finish : "holo",
      sub_finish: typeof e.sub_finish === "string" ? e.sub_finish : "plain",
      slab: typeof e.slab === "string" ? e.slab : "standard",
      quantity: Number.isFinite(quantity) ? Math.min(500, Math.max(1, Math.trunc(quantity))) : 1,
      unit_price_cents: Number.isFinite(unit) && unit >= 0 ? Math.round(unit) : 0,
      artwork: (e.artwork ?? null) as ArtworkSnapshot,
    });
  }
  return lines;
}

function parseHolds(raw: unknown): CheckoutCartHold[] {
  if (!Array.isArray(raw)) return [];
  const holds: CheckoutCartHold[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const quantity = Number(e.quantity);
    if (typeof e.item_id !== "string" || !Number.isFinite(quantity) || quantity <= 0) continue;
    holds.push({ item_id: e.item_id, quantity: Math.trunc(quantity) });
  }
  return holds;
}

function toLoaded(row: CheckoutCartRow): LoadedCheckoutCart {
  const consent = (row.consent ?? {}) as { acceptedAt?: unknown; ipHash?: unknown };
  return {
    id: row.id,
    cart: parseLines(row.cart),
    inventory: parseHolds(row.inventory),
    policyVersion: row.policy_version,
    consent: {
      acceptedAt: typeof consent.acceptedAt === "string" ? consent.acceptedAt : "",
      ipHash: typeof consent.ipHash === "string" ? consent.ipHash : null,
    },
    quotedTotalCents: row.quoted_total_cents,
    attemptKey: row.attempt_key,
    completedAt: row.completed_at ?? null,
    country: (row.country ?? "").toUpperCase(),
    phone: typeof row.phone === "string" && row.phone.trim() !== "" ? row.phone.trim() : null,
  };
}

/** The authoritative cart for a session, read by the webhook. Null when the session predates this table. */
export async function loadCartById(cartId: string): Promise<LoadedCheckoutCart | null> {
  const { data, error } = await db().from("checkout_carts").select("*").eq("id", cartId).maybeSingle();
  if (error) throw new DbError(`loadCartById: ${error.message}`, error.code, error.hint, error.details);
  return data ? toLoaded(data as CheckoutCartRow) : null;
}

export interface CartReturnAuth {
  /** False when no cart row exists for this session, or the caller did not present its token. */
  ok: boolean;
}

/**
 * Decides whether a browser may be told about the order behind `stripeSessionId`.
 *
 * A cart row means the session was created by the current checkout, which handed the buyer a
 * one-time token in an httpOnly cookie. Without that token the answer is "not yet" — identical to a
 * payment that is still settling — so the endpoint cannot be used to confirm whether a session id
 * exists, let alone read the order number, email and tracking key behind it.
 */
export async function authoriseCheckoutReturn(stripeSessionId: string, presentedToken: string | null): Promise<CartReturnAuth> {
  const { data, error } = await db().from("checkout_carts").select("return_token_hash").eq("stripe_session_id", stripeSessionId).maybeSingle();
  if (error) throw new DbError(`authoriseCheckoutReturn: ${error.message}`, error.code, error.hint, error.details);
  // No cart row: we cannot prove this caller is the buyer, so we do not disclose anything. This used
  // to answer `legacy: true` and hand out the order for any session id that predated the table —
  // an "is this session real?" oracle plus a way to read someone else's order number, email and
  // tracking key from a leaked `cs_…`. Every session this code creates has a cart row, and a session
  // without one is indistinguishable from a guess, so both get the same "not yet".
  if (!data) return { ok: false };
  if (!presentedToken) return { ok: false };
  const presentedHash = await sha256Hex(presentedToken);
  return { ok: sameToken(presentedHash, (data.return_token_hash as string) ?? null) };
}

/**
 * Takes a cart off the reconciliation work list: its session is settled, or Stripe reports it as
 * expired and therefore no longer payable. Never called for a session that could still be paid.
 */
export async function markCartReconciled(cartId: string): Promise<void> {
  const { error } = await db().from("checkout_carts").update({ reconciled_at: new Date().toISOString() }).eq("id", cartId);
  if (error) throw new DbError(`markCartReconciled: ${error.message}`, error.code, error.hint, error.details);
}

export async function markCartCompleted(cartId: string): Promise<void> {
  const { error } = await db().from("checkout_carts").update({ completed_at: new Date().toISOString() }).eq("id", cartId);
  if (error) throw new DbError(`markCartCompleted: ${error.message}`, error.code, error.hint, error.details);
}

/**
 * A cart whose Stripe session has not been turned into an order yet.
 *
 * This is the work list for the payment reconciliation sweep (`src/lib/jobs/reconcile.ts`): a
 * session exists, the cart was never closed by a completed order, and it was created recently
 * enough that the money (if any) can still be recovered. `completed_at` is set only when settlement
 * ran for a real order, so every row returned here is either abandoned or a paid session whose
 * webhook never landed — the two cases the sweep tells apart by asking Stripe.
 */
export interface UnreconciledCart {
  /** The cart row (used to correlate anything the sweep reports). */
  id: string;
  stripeSessionId: string;
}

/**
 * Bounded, indexed read of the carts the reconciliation sweep has to ask Stripe about (see
 * `checkout_carts_reconcile_idx` in 20261217000000_checkout_phone_and_reconcile.sql).
 *
 * Oldest first, so a stuck session cannot be starved by a steady trickle of fresh ones, and
 * `reconciled_at` keeps resolved carts out of the batch — without that marker every abandoned
 * checkout would be re-asked about Stripe every day for the week it survives, and could push a
 * genuinely paid, order-less session past the batch limit.
 */
export async function listCartsAwaitingReconciliation(options: { withinDays?: number; limit?: number } = {}): Promise<UnreconciledCart[]> {
  const withinDays = Math.min(30, Math.max(1, Math.trunc(options.withinDays ?? 14)));
  const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 25)));
  const cutoff = new Date(Date.now() - withinDays * 86_400_000).toISOString();
  const { data, error } = await db()
    .from("checkout_carts")
    .select("id, stripe_session_id")
    .not("stripe_session_id", "is", null)
    .is("completed_at", null)
    .is("reconciled_at", null)
    .gte("created_at", cutoff)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) throw new DbError(`listCartsAwaitingReconciliation: ${error.message}`, error.code, error.hint, error.details);
  const rows = (data ?? []) as Array<{ id: string; stripe_session_id: string | null }>;
  return rows
    .filter((row): row is { id: string; stripe_session_id: string } => typeof row.stripe_session_id === "string")
    .map((row) => ({ id: row.id, stripeSessionId: row.stripe_session_id }));
}

/** Abandoned carts are PII (email, phone, country) with no purpose once the session is long gone. */
export async function pruneCheckoutCarts(olderThanDays = 7): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanDays * 86_400_000).toISOString();
  const { data, error } = await db().from("checkout_carts").delete().lt("expires_at", cutoff).select("id");
  if (error) throw new DbError(`pruneCheckoutCarts: ${error.message}`, error.code, error.hint, error.details);
  return (data ?? []).length;
}

/** Every cart an email address ever started — for a subject access request. */
export async function listCartsForEmail(email: string): Promise<Record<string, unknown>[]> {
  const { data, error } = await db()
    .from("checkout_carts")
    .select("email, country, phone, quoted_total_cents, policy_version, created_at, expires_at, completed_at")
    .eq("email", email.trim().toLowerCase())
    .order("created_at", { ascending: false });
  if (error) throw new DbError(`listCartsForEmail: ${error.message}`, error.code, error.hint, error.details);
  return (data ?? []) as Record<string, unknown>[];
}

/** Erasure: carts hold an email and country we have no legal reason to keep. */
export async function deleteCartsForEmail(email: string): Promise<number> {
  const { data, error } = await db().from("checkout_carts").delete().eq("email", email.trim().toLowerCase()).select("id");
  if (error) throw new DbError(`deleteCartsForEmail: ${error.message}`, error.code, error.hint, error.details);
  return (data ?? []).length;
}
