export type { InventoryItemRow } from "./database.types";
import "server-only";
import { db, unwrap, DbError } from "./client";
import type { InventoryItemRow } from "./database.types";
import { env } from "@/lib/env";
import { randomToken, sha256Hex } from "@/lib/tokens";
import { sealSecret } from "@/lib/crypto/secretBox";

/**
 * Drop / shop stock.
 *
 * Before this, `inventory_items` was write-only: the admin could create items, and nothing in the
 * storefront or the checkout path ever read them. `reserved`, `waitlist_open` and `waitlist_count`
 * were dead columns and the waitlist table didn't exist. Now:
 *
 *   • the public catalog reads published items with their real availability (`/api/inventory`),
 *   • checkout HOLDS units the moment the customer presses Pay, against a conditional UPDATE that
 *     cannot oversell, and the hold is keyed by the checkout attempt so a retry is idempotent,
 *   • a paid order converts the hold into a stock movement, a cancelled/expired one releases it,
 *   • "sold out" items take waitlist signups, and the admin sees the count.
 *
 * `available` is deliberately computed rather than stored: `stock - reserved - open_holds`.
 */

export interface InventoryInput {
  id?: string;
  sku: string;
  title: string;
  stock: number;
  priceCents: number;
  published: boolean;
  waitlistOpen: boolean;
  slug?: string;
  description?: string | null;
  imagePath?: string | null;
  lowStockThreshold?: number;
}

/** Public view of an item. No supplier cost, no internal notes — just what the storefront shows. */
export interface PublicInventoryItem {
  id: string;
  slug: string;
  sku: string;
  title: string;
  description: string | null;
  imageUrl: string | null;
  priceCents: number;
  available: number;
  soldOut: boolean;
  waitlistOpen: boolean;
  lowStock: boolean;
}

export function slugifyInventorySku(sku: string): string {
  return sku
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export async function listInventory(): Promise<InventoryItemRow[]> {
  const { data, error } = await db().from("inventory_items").select("*").order("created_at", { ascending: true });
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data ?? [];
}

/** Published items for the storefront, with the availability figure the UI needs. */
export async function listPublishedInventory(): Promise<InventoryItemRow[]> {
  const { data, error } = await db().from("inventory_items").select("*").eq("published", true).order("created_at", { ascending: true });
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data ?? [];
}

export async function getInventoryItem(id: string): Promise<InventoryItemRow | null> {
  const { data, error } = await db().from("inventory_items").select("*").eq("id", id).maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data;
}

export async function getInventoryItemBySku(sku: string): Promise<InventoryItemRow | null> {
  const { data, error } = await db().from("inventory_items").select("*").eq("sku", sku.trim().toUpperCase()).maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data;
}

export async function upsertInventoryItem(input: InventoryInput): Promise<InventoryItemRow> {
  const record = {
    sku: input.sku.toUpperCase(),
    title: input.title,
    stock: input.stock,
    price_cents: input.priceCents,
    published: input.published,
    waitlist_open: input.waitlistOpen,
    // The SKU is the human reference; the slug is the stable public URL segment. It is generated
    // once from the SKU and then PRESERVED: an update used to write `slugifyInventorySku(sku)` on
    // every save, so renaming an item (or fixing a typo in its SKU) silently changed its public URL
    // and every link anyone had shared to it 404'd. An explicit `slug` still wins.
    ...(input.slug ? { slug: input.slug } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.imagePath !== undefined ? { image_path: input.imagePath } : {}),
    ...(input.lowStockThreshold !== undefined ? { low_stock_threshold: input.lowStockThreshold } : {}),
    updated_at: new Date().toISOString(),
  };
  if (input.id) {
    const { data, error } = await db().from("inventory_items").update(record).eq("id", input.id).select("*").maybeSingle();
    return unwrap({ data, error }, "upsertInventoryItem") as InventoryItemRow;
  }
  const { data, error } = await db()
    .from("inventory_items")
    .insert({ ...record, slug: input.slug ?? slugifyInventorySku(input.sku) })
    .select("*")
    .single();
  return unwrap({ data, error }, "upsertInventoryItem") as InventoryItemRow;
}

/**
 * Sets ONLY the on-hand count (the admin stock stepper).
 *
 * Deliberately does not go through `upsertInventoryItem`: that writes sku/title/price/published from
 * its input, and the stepper only knows the current stock — a full write there could resurrect a
 * price edited in another tab. `reserved` is left alone; the caller has already checked the new
 * stock is not below it.
 */
export async function updateInventoryStock(id: string, stock: number): Promise<InventoryItemRow> {
  const { data, error } = await db()
    .from("inventory_items")
    .update({ stock, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  if (!data) throw new DbError("Inventory item disappeared while updating stock");
  return data;
}

export async function deleteInventoryItem(id: string): Promise<void> {
  const { error } = await db().from("inventory_items").delete().eq("id", id);
  if (error) throw new DbError(error.message, error.code, error.hint);
}

/* ── Availability ──────────────────────────────────────────────────────────── */

/**
 * Shelf figure minus everything still held.
 *
 * `expiredHoldQuantity` is the part of `reserved` that is held by checkouts whose TTL has already
 * run out but whose row has not been swept yet — those units are free in practice, so they are
 * added back. An order's own hold is never in that number: it belongs to a paid order and is
 * settled by commit/release, not by a clock.
 */
function availableFrom(item: Pick<InventoryItemRow, "stock" | "reserved">, expiredHoldQuantity: number): number {
  return Math.max(0, item.stock - Math.max(0, item.reserved - Math.max(0, expiredHoldQuantity)));
}

/**
 * Units a customer could actually buy right now.
 *
 * `stock - reserved` is the shelf figure; expired-but-unreleased checkout holds can still be sitting
 * in `reserved`, so anything older than its TTL is treated as free. (The sweep runs inside the
 * reservation RPC and on the daily cron; this keeps the count honest in between.)
 */
export async function availableUnits(item: Pick<InventoryItemRow, "id" | "stock" | "reserved">): Promise<number> {
  const { data, error } = await db()
    .from("inventory_reservations")
    .select("quantity")
    .eq("item_id", item.id)
    .is("released_at", null)
    .is("order_id", null)
    .lt("expires_at", new Date().toISOString());
  if (error) throw new DbError(error.message, error.code, error.hint);
  const expired = (data ?? []).reduce((sum, row) => sum + ((row.quantity as number) ?? 0), 0);
  return availableFrom(item, expired);
}

/**
 * Published items with the availability the storefront should show.
 *
 * The catalog used to report `stock - reserved` straight from the row, which is wrong for as long
 * as an expired hold has not been swept: an item whose last unit was held by an abandoned checkout
 * read "sold out" until the cron ran. One query for every expired hold keeps the whole list honest.
 */
export async function listPublishedInventoryWithAvailability(): Promise<{ item: InventoryItemRow; available: number }[]> {
  const items = await listPublishedInventory();
  if (items.length === 0) return [];
  const { data, error } = await db()
    .from("inventory_reservations")
    .select("item_id, quantity")
    .in(
      "item_id",
      items.map((item) => item.id)
    )
    .is("released_at", null)
    .is("order_id", null)
    .lt("expires_at", new Date().toISOString());
  if (error) throw new DbError(error.message, error.code, error.hint);

  const expiredByItem = new Map<string, number>();
  for (const row of data ?? []) {
    const id = row.item_id as string;
    expiredByItem.set(id, (expiredByItem.get(id) ?? 0) + ((row.quantity as number) ?? 0));
  }
  return items.map((item) => ({ item, available: availableFrom(item, expiredByItem.get(item.id) ?? 0) }));
}

export function toPublicInventoryItem(item: InventoryItemRow, imageUrl: string | null, available = Math.max(0, item.stock - item.reserved)): PublicInventoryItem {
  return {
    id: item.id,
    slug: item.slug,
    sku: item.sku,
    title: item.title,
    description: item.description,
    imageUrl,
    priceCents: item.price_cents,
    available,
    soldOut: available <= 0,
    waitlistOpen: item.waitlist_open,
    lowStock: available > 0 && available <= item.low_stock_threshold,
  };
}

/* ── Checkout holds ────────────────────────────────────────────────────────── */

export interface CartHoldResult {
  held: boolean;
  /** The line that could not be held (null when everything was held). */
  failedItemId: string | null;
  reason: "not_found" | "unpublished" | "insufficient_stock" | "bad_request" | null;
}

/**
 * Holds every ready-made line of ONE checkout attempt, or none of them.
 *
 * `reserve_inventory_for_cart` runs as a single transaction: the lines are taken in a stable order
 * under the attempt's advisory lock, and the first line that cannot be held raises, which rolls the
 * whole thing back. Before this, the route reserved line by line, so a two-line cart whose second
 * piece had just sold out left the first piece pinned until a catch-all release ran — and a process
 * that died between the calls pinned it for the full TTL. `reserveInventoryForCheckout` (one item)
 * was removed with the per-line SQL function it wrapped.
 */
export async function reserveInventoryForCart(
  sessionKey: string,
  items: { item_id: string; quantity: number }[],
  ttlMinutes = env().INVENTORY_RESERVATION_MINUTES
): Promise<CartHoldResult> {
  if (items.length === 0) return { held: true, failedItemId: null, reason: null };
  const { data, error } = await db().rpc("reserve_inventory_for_cart", {
    p_session_key: sessionKey,
    p_items: items as unknown as never,
    p_ttl_minutes: ttlMinutes,
  });
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  const result = (data ?? {}) as { held?: boolean; failed_item_id?: string | null; reason?: CartHoldResult["reason"] };
  return { held: result.held === true, failedItemId: result.failed_item_id ?? null, reason: result.reason ?? null };
}

/**
 * Drops the holds a checkout attempt took — every line, or just one item.
 *
 * Only call this for an attempt that has NO Stripe session: a session that exists is still selling
 * the stock it was created for, and its holds belong to the expiry webhook, not to an error path.
 */
export async function releaseInventoryHoldsForSession(sessionKey: string, itemId?: string): Promise<number> {
  const { data, error } = await db().rpc("release_inventory_holds_for_session", { p_session_key: sessionKey, p_item_id: itemId ?? null });
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  return (data as number) ?? 0;
}

/**
 * Moves a checkout attempt's holds onto the order that was just created. Returns how many were
 * attached; the caller commits them immediately afterwards. Holds that duplicate a payment-time
 * reservation for the same (order, item) are released by the function.
 */
export async function attachInventoryHoldsToOrder(sessionKey: string, orderId: string): Promise<number> {
  const { data, error } = await db().rpc("attach_inventory_holds_to_order", { p_session_key: sessionKey, p_order_id: orderId });
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  return (data as number) ?? 0;
}

/** Frees checkout holds whose TTL has passed. Never touches a hold that belongs to an order. */
export async function releaseExpiredInventoryHolds(itemId?: string): Promise<number> {
  const { data, error } = await db().rpc("release_expired_inventory_holds", { p_item_id: itemId ?? null, p_limit: 5000 });
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  return (data as number) ?? 0;
}

/**
 * Every stock line an order took (or held), from its reservation rows — including rows that were
 * already settled. Used when an order is cancelled to work out which pieces went back on the shelf.
 */
export async function listItemsForOrder(orderId: string): Promise<{ item_id: string; quantity: number }[]> {
  const { data, error } = await db()
    .from("inventory_reservations")
    .select("item_id, quantity")
    .eq("order_id", orderId);
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  const byItem = new Map<string, number>();
  for (const row of data ?? []) {
    const id = row.item_id as string;
    byItem.set(id, (byItem.get(id) ?? 0) + ((row.quantity as number) ?? 0));
  }
  return [...byItem].map(([item_id, quantity]) => ({ item_id, quantity }));
}

/* ── Waitlist ──────────────────────────────────────────────────────────────── */

export interface WaitlistResult {
  joined: boolean;
  alreadyOnList: boolean;
  position: number;
  /**
   * The raw opt-out token to put in the confirmation email, or null when this call changed nothing
   * (the address was already waiting). Only its SHA-256 and a sealed copy are stored.
   */
  unsubscribeToken: string | null;
}

export interface WaitlistToken {
  token: string;
  hash: string;
  /** Sealed copy of the token, or null when sealing is unavailable (the hash still works). */
  sealed: string | null;
}

/** Mints the long-lived token that lets one address leave one piece's waitlist. */
export async function newWaitlistToken(): Promise<WaitlistToken> {
  const token = randomToken(24);
  const hash = await sha256Hex(token);
  let sealed: string | null = null;
  try {
    sealed = await sealSecret(token);
  } catch (err) {
    // Without a sealed copy a later restock email has to mint a fresh token; the opt-out still
    // works, so a missing SESSION_SECRET must not stop someone joining a waitlist.
    console.warn("[waitlist] could not seal the opt-out token", err);
  }
  return { token, hash, sealed };
}

/** Stores (or replaces) the opt-out token on existing rows. */
export async function storeWaitlistTokens(itemId: string, tokens: { email: string; hash: string; sealed: string | null }[]): Promise<void> {
  for (const entry of tokens) {
    const { error } = await db()
      .from("inventory_waitlist")
      .update({ unsubscribe_token_hash: entry.hash, unsubscribe_token_sealed: entry.sealed })
      .eq("item_id", itemId)
      .eq("email", entry.email.trim().toLowerCase());
    if (error) throw new DbError(error.message, error.code, error.hint);
  }
}

/**
 * Adds an email to an item's waitlist. Idempotent per (item, email).
 *
 * An address that previously opted out is RE-JOINED (and gets a fresh token) rather than being
 * told "you're already on the list" — otherwise the opt-out we offered would be permanent and the
 * only way back would be a support email.
 */
export async function joinWaitlist(itemId: string, email: string): Promise<WaitlistResult> {
  const normalised = email.trim().toLowerCase();

  const { data: existing, error: findError } = await db()
    .from("inventory_waitlist")
    .select("id, unsubscribed_at")
    .eq("item_id", itemId)
    .eq("email", normalised)
    .maybeSingle();
  if (findError) throw new DbError(findError.message, findError.code, findError.hint);

  let joined = false;
  let unsubscribeToken: string | null = null;

  if (existing && !existing.unsubscribed_at) {
    // Already waiting and has not opted out: no second confirmation email, no token rotation (so
    // every link already in that person's inbox keeps working).
  } else {
    const minted = await newWaitlistToken();
    if (existing) {
      const { error } = await db()
        .from("inventory_waitlist")
        .update({
          unsubscribed_at: null,
          notified_at: null,
          notified_kind: null,
          unsubscribe_token_hash: minted.hash,
          unsubscribe_token_sealed: minted.sealed,
        })
        .eq("id", existing.id);
      if (error) throw new DbError(error.message, error.code, error.hint);
      joined = true;
    } else {
      const { error } = await db().from("inventory_waitlist").insert({
        item_id: itemId,
        email: normalised,
        unsubscribe_token_hash: minted.hash,
        unsubscribe_token_sealed: minted.sealed,
      });
      if (error) {
        // Lost a race with another signup for the same address: the desired end state either way.
        if (error.code !== "23505") throw new DbError(error.message, error.code, error.hint);
      } else {
        joined = true;
      }
    }
    if (joined) unsubscribeToken = minted.token;
  }

  const { count, error: countError } = await db()
    .from("inventory_waitlist")
    .select("id", { count: "exact", head: true })
    .eq("item_id", itemId)
    .is("unsubscribed_at", null)
    .lte("created_at", new Date().toISOString());
  if (countError) throw new DbError(countError.message, countError.code, countError.hint);

  return { joined, alreadyOnList: !joined, position: Math.max(1, count ?? 1), unsubscribeToken };
}

export type WaitlistUnsubscribeResult =
  | { kind: "unsubscribed" | "already_unsubscribed"; email: string; itemId: string }
  | { kind: "invalid" };

/**
 * Opts one address out of one piece's restock mail.
 *
 * The row is kept (flagged `unsubscribed_at`) rather than deleted, so the sweep skips it and a
 * later re-signup cannot resurrect the address by accident. Idempotent.
 */
export async function unsubscribeWaitlistByToken(token: string): Promise<WaitlistUnsubscribeResult> {
  const hash = await sha256Hex(token);
  const { data, error } = await db()
    .from("inventory_waitlist")
    .select("id, email, item_id, unsubscribed_at")
    .eq("unsubscribe_token_hash", hash)
    .maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  if (!data) return { kind: "invalid" };
  if (data.unsubscribed_at) return { kind: "already_unsubscribed", email: data.email as string, itemId: data.item_id as string };

  const { error: updateError } = await db()
    .from("inventory_waitlist")
    .update({ unsubscribed_at: new Date().toISOString() })
    .eq("id", data.id)
    .is("unsubscribed_at", null);
  if (updateError) throw new DbError(updateError.message, updateError.code, updateError.hint);
  return { kind: "unsubscribed", email: data.email as string, itemId: data.item_id as string };
}

