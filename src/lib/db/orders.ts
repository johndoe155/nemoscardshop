import "server-only";
import type { PostgrestError } from "@supabase/supabase-js";
import { db, unwrap, isUniqueViolation, DbError, fetchAllRows } from "./client";
import type {
  AdminRow,
  ArtworkSnapshot,
  ConsentRecord,
  EventSource,
  OrderEventRow,
  OrderItemRow,
  OrderRow,
  OrderStatus,
  PaymentStatus,
  ShipAddress,
} from "./database.types";
import { generateOrderNumber, randomToken } from "@/lib/tokens";
import { env } from "@/lib/env";
import { reportAlert } from "@/lib/observability";

/* ── Types ─────────────────────────────────────────────────────────────────── */

export interface PaidOrderItemPayload {
  line_no: number;
  finish: string;
  sub_finish: string;
  slab: string;
  quantity: number;
  unit_price_cents: number;
  total_cents: number;
  title: string;
  artwork_asset_id: string | null;
  artwork: ArtworkSnapshot | null;
}

/** Payload of the `create_order_from_payment` RPC — the only path that creates an order. */
export interface PaidOrderPayload {
  order_number?: string;
  lookup_token?: string;
  email: string;
  customer_name: string;
  phone: string | null;
  ship_to: ShipAddress;
  country: string;
  subtotal_cents: number;
  shipping_cents: number;
  tax_cents: number;
  total_cents: number;
  currency: string;
  /** Cards + shipping we quoted at session creation (pre-tax). Compared with what Stripe took. */
  quoted_total_cents: number | null;
  /** What Stripe actually collected, from the session itself. */
  stripe_amount_cents: number | null;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  shipping_carrier?: string | null;
  tracking_number?: string | null;
  tracking_url?: string | null;
  production_due_at: string | null;
  consent: ConsentRecord;
  items: PaidOrderItemPayload[];
}

export type OrderWithRelations = OrderRow & { items: OrderItemRow[]; events: OrderEventRow[] };

export interface OrderListFilters {
  q?: string;
  status?: OrderStatus | "all";
  paymentStatus?: PaymentStatus | "all";
  from?: string; // ISO date
  to?: string; // ISO date
  page?: number;
  pageSize?: number;
}

/* ── Create (webhook / post-checkout poll only) ─────────────────────────────── */

export interface CreatePaidOrderResult {
  id: string;
  created: boolean;
  /**
   * True when the order was written but something about it needs a human before production — today
   * that is an artwork asset that could not be attached (already owned by another order, or gone).
   */
  flagged: boolean;
  /** `{ asset_id, reason }` for each artwork that could not be attached. Empty unless `flagged`. */
  artworkConflicts: { asset_id: string; reason: string }[];
}

/**
 * Atomically inserts order + items + first event + consent, and attaches the artwork assets.
 * Idempotent on `stripe_session_id` (and `order_number`): a retried webhook returns the existing
 * order with `created: false` instead of duplicating it.
 *
 * Concurrency: the RPC uses INSERT … ON CONFLICT, so a webhook and the status poll arriving at the
 * same moment can no longer race into a unique-violation 500 — one wins, the other reads the
 * winner's row. The client-side retry below only exists for a genuine `order_number` collision
 * (30 bits, so vanishingly rare) and now actually fires, because `isUniqueViolation` looks at the
 * message instead of the hint.
 *
 * An artwork that cannot be attached no longer aborts the transaction (see migration
 * 20261205000000_launch_blockers_round2): the customer has paid, so the order is written, the line
 * keeps the artwork snapshot it was bought with, the order is put on a review hold, and the result
 * reports `flagged` so the caller can page a human.
 */
export async function createPaidOrder(payload: PaidOrderPayload): Promise<CreatePaidOrderResult> {
  const supabase = db();
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const body = {
      ...payload,
      order_number: payload.order_number ?? generateOrderNumber(),
      lookup_token: payload.lookup_token ?? randomToken(24),
    };
    try {
      const result = await supabase.rpc("create_order_from_payment", { p_payload: body as unknown as never });
      const data = unwrap(result, "create_order_from_payment") as unknown as {
        id?: string;
        created?: boolean;
        flagged?: boolean;
        artwork_conflicts?: unknown;
      } | null;
      if (!data?.id) throw new DbError("create_order_from_payment returned no id");
      return {
        id: data.id,
        created: data.created !== false,
        flagged: data.flagged === true,
        artworkConflicts: Array.isArray(data.artwork_conflicts)
          ? (data.artwork_conflicts as { asset_id: string; reason: string }[])
          : [],
      };
    } catch (err) {
      // Unique violation on order_number → regenerate and retry.
      if (isUniqueViolation(err, "order_number") && attempt < 4) continue;
      throw err;
    }
  }
}

/* ── Inventory holds (called by the checkout flow, not the webhook) ─────────── */

/**
 * Payment-time hold, for carts that reached Stripe without one.
 *
 * Checkout now holds stock before the session exists (`reserve_inventory_for_checkout`), so the
 * normal path attaches those holds to the order and this is only the fallback for a session created
 * before that shipped. It is idempotent per (order, item): if the order already holds the item —
 * because the checkout attempt's hold was attached a moment ago — it does nothing, so the two paths
 * can both run without double-reserving.
 */
export async function reserveInventoryForOrder(orderId: string, itemId: string, quantity: number): Promise<boolean> {
  const { data: existing, error: existingError } = await db()
    .from("inventory_reservations")
    .select("id")
    .eq("order_id", orderId)
    .eq("item_id", itemId)
    .is("released_at", null)
    .maybeSingle();
  if (existingError) throw new DbError(existingError.message, existingError.code, existingError.hint, existingError.details);
  if (existing) return true;

  // A previously released row for the same (order, item) would collide with the unique constraint.
  // It records a hold that no longer exists, so drop it rather than fail a paid order's reservation.
  const { error: pruneError } = await db()
    .from("inventory_reservations")
    .delete()
    .eq("order_id", orderId)
    .eq("item_id", itemId)
    .not("released_at", "is", null);
  if (pruneError) throw new DbError(pruneError.message, pruneError.code, pruneError.hint, pruneError.details);

  const { data, error } = await db().rpc("reserve_inventory_item", { p_item_id: itemId, p_quantity: quantity });
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  if (!data) return false;

  const { error: insertError } = await db().from("inventory_reservations").insert({
    order_id: orderId,
    item_id: itemId,
    quantity,
    expires_at: new Date(Date.now() + env().INVENTORY_RESERVATION_MINUTES * 60_000).toISOString(),
  });
  if (insertError) {
    // The conditional UPDATE above already moved `reserved` for THIS item. Give back exactly those
    // units — never `release_order_inventory(orderId)`, which released every unreleased reservation
    // on the order and so put the other lines of a paid multi-line cart back on the shelf.
    await db()
      .rpc("release_reserved_units", { p_item_id: itemId, p_quantity: quantity })
      .then(() => undefined, (err: unknown) => {
        void reportAlert({
          level: "critical",
          title: "inventory rollback failed after a reservation could not be recorded",
          detail: `order ${orderId}, item ${itemId} × ${quantity}`,
          error: err,
        });
      });
    throw new DbError(insertError.message, insertError.code, insertError.hint, insertError.details);
  }
  return true;
}

/** Turns a paid order's holds into stock movements (called once, by whatever created the order). */
export async function commitOrderInventory(orderId: string): Promise<void> {
  const { error } = await db().rpc("commit_order_inventory", { p_order_id: orderId });
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
}

/** Puts reserved units back on the shelf (cancelled / expired order). */
export async function releaseOrderInventory(orderId: string): Promise<void> {
  const { error } = await db().rpc("release_order_inventory", { p_order_id: orderId });
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
}

/* ── Lookups ───────────────────────────────────────────────────────────────── */

export async function findOrderBySessionId(stripeSessionId: string): Promise<OrderRow | null> {
  const { data, error } = await db().from("orders").select("*").eq("stripe_session_id", stripeSessionId).maybeSingle();
  return finish(data, error);
}

export async function findOrderByPaymentIntent(paymentIntentId: string): Promise<OrderRow | null> {
  const { data, error } = await db().from("orders").select("*").eq("stripe_payment_intent_id", paymentIntentId).maybeSingle();
  return finish(data, error);
}

export async function findOrderByCharge(chargeId: string): Promise<OrderRow | null> {
  const { data, error } = await db().from("orders").select("*").eq("stripe_charge_id", chargeId).maybeSingle();
  return finish(data, error);
}

export async function findOrderByTracking(trackingNumber: string): Promise<OrderRow | null> {
  const { data, error } = await db()
    .from("orders")
    .select("*")
    .eq("tracking_number", trackingNumber)
    .order("created_at", { ascending: false })
    .limit(1);
  const row = finish(data, error)?.[0] ?? null;
  return row;
}

export async function getOrderRow(id: string): Promise<OrderRow | null> {
  const { data, error } = await db().from("orders").select("*").eq("id", id).maybeSingle();
  return finish(data, error);
}

/**
 * Customer lookup. The caller must have already decided the lookup key (email or token); this
 * returns the same "nothing" for a wrong order number, a wrong email and a wrong token so the
 * endpoint cannot be used to discover which orders exist.
 */
export async function lookupOrder(args: {
  orderNumber: string;
  email?: string | null;
  token?: string | null;
}): Promise<OrderWithRelations | null> {
  const supabase = db();
  const orderNumber = args.orderNumber.trim().toUpperCase();

  let query = supabase.from("orders").select("id, order_number, lookup_token").eq("order_number", orderNumber);
  if (args.email) query = query.eq("email", args.email.trim().toLowerCase());
  if (args.token) query = query.eq("lookup_token", args.token);

  const { data: match, error } = await query.maybeSingle();
  const row = finish(match, error);
  if (!row) return null;
  return getOrderWithRelations(row.id);
}

export async function getOrderWithRelations(id: string): Promise<OrderWithRelations | null> {
  const order = await getOrderRow(id);
  if (!order) return null;
  const [items, events] = await Promise.all([listOrderItems(id), listOrderEvents(id)]);
  return { ...order, items, events };
}

export async function listOrderItems(orderId: string): Promise<OrderItemRow[]> {
  const { data, error } = await db().from("order_items").select("*").eq("order_id", orderId).order("line_no", { ascending: true });
  return finish(data, error) ?? [];
}

export async function listOrderEvents(orderId: string): Promise<OrderEventRow[]> {
  const { data, error } = await db().from("order_events").select("*").eq("order_id", orderId).order("occurred_at", { ascending: true });
  return finish(data, error) ?? [];
}

/* ── Mutations (admin / webhooks) ──────────────────────────────────────────── */

export interface InsertOrderEventInput {
  orderId: string;
  type: string;
  label?: string | null;
  description?: string | null;
  source?: EventSource;
  actorAdminId?: string | null;
  carrierStatus?: string | null;
  dedupeKey: string;
  metadata?: Record<string, unknown> | null;
  occurredAt?: string;
}

/**
 * Appends a timeline event. `dedupe_key` is unique per order, so a replayed webhook or a
 * double-clicked status change inserts nothing the second time (returns null).
 *
 * The dedupe key must be DERIVED FROM STATE, never from the clock — `status:shipped:2026-12-01T10:00`
 * is unique every time it is computed, which means it deduplicated nothing and the customer saw the
 * same timeline entry twice for one action.
 */
export async function insertOrderEvent(input: InsertOrderEventInput): Promise<OrderEventRow | null> {
  const { data, error } = await db()
    .from("order_events")
    .insert({
      order_id: input.orderId,
      type: input.type,
      label: input.label ?? null,
      description: input.description ?? null,
      source: input.source ?? "system",
      actor_admin_id: input.actorAdminId ?? null,
      carrier_status: input.carrierStatus ?? null,
      dedupe_key: input.dedupeKey,
      metadata: (input.metadata ?? null) as never,
      occurred_at: input.occurredAt ?? new Date().toISOString(),
    })
    .select("*")
    .maybeSingle();

  if (error) {
    if (error.code === "23505") return null; // duplicate event — idempotent no-op
    throw new DbError(`insertOrderEvent: ${error.message}`, error.code, error.hint, error.details);
  }
  return data;
}

export async function updateOrder(id: string, patch: Partial<OrderRow>): Promise<OrderRow> {
  const { data, error } = await db()
    .from("orders")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  return unwrap({ data, error }, "updateOrder") as OrderRow;
}

/**
 * Records the CUMULATIVE amount refunded on the charge — exactly the figure Stripe reports
 * (`charge.amount_refunded`), never a delta.
 *
 * This used to ADD its argument, while every caller passed Stripe's cumulative figure, so the
 * second partial refund on an order was counted twice: a $40 order refunded $10 then $10 showed
 * $20 returned. It is now "greatest(refunded, least(total, cumulative))", which is idempotent for
 * replays and out-of-order deliveries, cannot exceed the order total, and makes the manual refund
 * path and the `charge.refunded` webhook safe to run in either order.
 */
export async function recordRefundedAmount(orderId: string, cumulativeCents: number): Promise<OrderRow | null> {
  const { data, error } = await db().rpc("record_order_refund", { p_order_id: orderId, p_amount_cents: cumulativeCents });
  // 42883 = function does not exist (deployment without the refund migration): fall back to a
  // guarded read-modify-write rather than failing a refund that Stripe already processed.
  if (error) {
    if (error.code === "42883") return recordRefundedAmountFallback(orderId, cumulativeCents);
    throw new DbError(error.message, error.code, error.hint, error.details);
  }
  return (data as unknown as OrderRow) ?? null;
}

/**
 * Fallback when the `record_order_refund` helper has not been applied yet (older deployments).
 * Same semantics — a cumulative figure, never a delta — with a compare-and-set on the value we read
 * so a concurrent writer causes a retry rather than a lost update.
 */
async function recordRefundedAmountFallback(orderId: string, cumulativeCents: number): Promise<OrderRow | null> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await getOrderRow(orderId);
    if (!current) return null;
    const next = Math.min(current.total_cents, Math.max(current.refunded_cents, cumulativeCents));
    const payment_status: PaymentStatus = next >= current.total_cents ? "refunded" : "partially_refunded";
    if (next === current.refunded_cents && current.payment_status === payment_status) return current;
    const { data, error } = await db()
      .from("orders")
      .update({ refunded_cents: next, payment_status, updated_at: new Date().toISOString() })
      .eq("id", orderId)
      .eq("refunded_cents", current.refunded_cents)
      .select("*")
      .maybeSingle();
    if (error) throw new DbError(error.message, error.code, error.hint, error.details);
    if (data) return data;
  }
  return getOrderRow(orderId);
}

/**
 * Puts an order on hold for a human.
 *
 * A paid order whose amount does not match the quote, or whose stock could not be reserved, used to
 * be annotated with a timeline note and a line in `notes` — and then flowed straight into production
 * like any other order, because nothing in the status machine looked at either. `review_required`
 * is what the machine checks.
 */
export async function flagOrderForReview(orderId: string, reason: string): Promise<void> {
  await updateOrder(orderId, { review_required: true, review_reason: reason.slice(0, 500) });
}

/** The most a further refund may cover: the order total minus everything already returned. */
export function refundableRemaining(order: Pick<OrderRow, "total_cents" | "refunded_cents">): number {
  return Math.max(0, order.total_cents - (order.refunded_cents ?? 0));
}

export async function appendOrderNote(id: string, admin: AdminRow, note: string): Promise<OrderRow> {
  const existing = (await getOrderRow(id))?.notes?.trim();
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const line = `[${stamp}] ${admin.display_name || admin.email}: ${note.trim()}`;
  return updateOrder(id, { notes: existing ? `${existing}\n${line}` : line });
}

/* ── Admin listing ─────────────────────────────────────────────────────────── */

export interface OrderListPage {
  rows: OrderRow[];
  total: number;
  page: number;
  pageSize: number;
}

export async function listOrders(filters: OrderListFilters = {}): Promise<OrderListPage> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 25));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let query = db().from("orders").select("*", { count: "exact" });

  const q = filters.q?.trim();
  if (q) {
    // PostgREST `or` filter: comma-separated conditions. Values are double-quoted so dots (emails)
    // and commas in the search term survive; user wildcards are stripped, `*` is ours.
    const safe = q.replace(/[*%]/g, "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    if (safe) {
      const like = `"*${safe}*"`;
      query = query.or(
        [`order_number.ilike.${like}`, `email.ilike.${like}`, `customer_name.ilike.${like}`, `tracking_number.ilike.${like}`].join(",")
      );
    }
  }
  if (filters.status && filters.status !== "all") query = query.eq("status", filters.status);
  if (filters.paymentStatus && filters.paymentStatus !== "all") query = query.eq("payment_status", filters.paymentStatus);
  if (filters.from) query = query.gte("created_at", filters.from);
  if (filters.to) query = query.lte("created_at", filters.to);

  const { data, error, count } = await query.order("created_at", { ascending: false }).range(from, to);
  const rows = finish(data, error) ?? [];
  return { rows, total: count ?? rows.length, page, pageSize };
}

/**
 * Every order (newest first) as flat rows for CSV export.
 *
 * The old version asked PostgREST for `.limit(5000)`, but PostgREST caps a response at `max_rows`
 * (1000 by default on Supabase), so the export silently stopped at 1000 orders and nobody was told.
 * This walks the table in pages and returns a `truncated` flag if the hard ceiling is hit, so the
 * admin sees a warning instead of a quietly incomplete bookkeeping file.
 */
export interface OrderExport {
  rows: OrderRow[];
  truncated: boolean;
  limit: number;
}

export async function exportOrders(limit = 50_000): Promise<OrderExport> {
  const rows = await fetchAllRows(
    "exportOrders",
    1000,
    (from, to) => db().from("orders").select("*").order("created_at", { ascending: false }).range(from, to),
    { maxRows: limit }
  );
  return { rows, truncated: rows.length >= limit, limit };
}

/* ── Stats ─────────────────────────────────────────────────────────────────── */

export interface DashboardStats {
  totalOrders: number;
  paidOrders: number;
  awaitingProduction: number;
  inProduction: number;
  shipped: number;
  newInquiries: number;
  newMessages: number;
  revenueCents: number;
  refundedCents: number;
  last7DaysCents: number;
  failedEmails: number;
  pendingEmails: number;
}

/**
 * Dashboard numbers.
 *
 * These used to be computed by loading EVERY order into memory (`select("status, payment_status,
 * total_cents, created_at")`), which PostgREST truncates at 1000 rows — so revenue, job counts and
 * everything else were wrong (and quietly low) as soon as the shop passed 1000 orders.
 *
 * Now every figure is an exact `count` or a server-side aggregate over a narrow window, so the page
 * cost is constant regardless of order volume.
 */
export async function dashboardStats(): Promise<DashboardStats> {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();

  const countOf = async (build: () => PromiseLike<{ count: number | null; error: PostgRESTErr }>): Promise<number> => {
    const { count, error } = await build();
    if (error) throw new DbError(error.message, error.code ?? null, error.hint ?? null, error.details ?? null);
    return count ?? 0;
  };

  const [
    totalOrders,
    paidOrders,
    awaitingProduction,
    inProduction,
    shipped,
    newInquiries,
    newMessages,
    revenueRows,
    recentRows,
  ] = await Promise.all([
    countOf(() => db().from("orders").select("id", { count: "exact", head: true })),
    countOf(() => db().from("orders").select("id", { count: "exact", head: true }).in("payment_status", ["paid", "refunded", "partially_refunded"])),
    countOf(() => db().from("orders").select("id", { count: "exact", head: true }).in("status", ["received", "in_design"])),
    countOf(() => db().from("orders").select("id", { count: "exact", head: true }).eq("status", "in_production")),
    countOf(() => db().from("orders").select("id", { count: "exact", head: true }).eq("status", "shipped")),
    countOf(() => db().from("partnership_inquiries").select("id", { count: "exact", head: true }).eq("status", "new")),
    countOf(() => db().from("contact_messages").select("id", { count: "exact", head: true }).eq("status", "new")),
    // Revenue: sum the narrow columns we need for "all paid orders". This is the one aggregate that
    // has to touch every row, so it is paged rather than truncated.
    fetchAllRows("dashboardStats.revenue", 1000, (from, to) =>
      db()
        .from("orders")
        .select("total_cents, refunded_cents")
        .in("payment_status", ["paid", "refunded", "partially_refunded"])
        .order("created_at", { ascending: false })
        .range(from, to)
    ),
    fetchAllRows("dashboardStats.recent", 1000, (from, to) =>
      db()
        .from("orders")
        .select("total_cents, refunded_cents, created_at")
        .in("payment_status", ["paid", "refunded", "partially_refunded"])
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .range(from, to)
    ),
  ]);

  const revenueCents = revenueRows.reduce((sum, r) => sum + Math.max(0, (r.total_cents ?? 0) - (r.refunded_cents ?? 0)), 0);
  const refundedCents = revenueRows.reduce((sum, r) => sum + (r.refunded_cents ?? 0), 0);
  const last7DaysCents = recentRows.reduce((sum, r) => sum + Math.max(0, (r.total_cents ?? 0) - (r.refunded_cents ?? 0)), 0);

  // Outbox health is part of the dashboard: a stuck confirmation email is a support ticket waiting
  // to happen, and the owner should see it before the customer emails to ask.
  const [pendingEmails, failedEmails] = await Promise.all([
    countOf(() => db().from("email_outbox").select("id", { count: "exact", head: true }).eq("status", "pending")),
    countOf(() => db().from("email_outbox").select("id", { count: "exact", head: true }).eq("status", "failed")),
  ]);

  return {
    totalOrders,
    paidOrders,
    awaitingProduction,
    inProduction,
    shipped,
    newInquiries,
    newMessages,
    revenueCents,
    refundedCents,
    last7DaysCents,
    failedEmails,
    pendingEmails,
  };
}

type PostgRESTErr = PostgrestError | null;

function finish<T>(data: T, error: PostgrestError | null): T {
  if (error) throw new DbError(error.message, error.code, error.hint, error.details);
  return data;
}
