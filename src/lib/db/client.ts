import "server-only";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { hasKeys, requireKeys } from "@/lib/env";

export type Db = ReturnType<typeof createClient<Database>>;

/**
 * Supabase admin client — SERVER ONLY (enforced by `server-only`).
 *
 * Uses the service-role key, which bypasses Row Level Security. That is exactly why it must never
 * reach the browser: the browser never talks to Supabase directly; it talks to our route
 * handlers, which apply their own authorization checks before touching the database.
 */

export class DbError extends Error {
  readonly code: string | null;
  readonly hint: string | null;
  /** PostgREST `details` (e.g. `Key (order_number)=(NMO-ABC123) already exists`). */
  readonly details: string | null;

  constructor(message: string, code: string | null = null, hint: string | null = null, details: string | null = null) {
    super(message);
    this.name = "DbError";
    this.code = code;
    this.hint = hint;
    this.details = details;
  }
}

let client: Db | null = null;

export function isDbConfigured(): boolean {
  return hasKeys("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY");
}

export function db(): Db {
  if (client) return client;
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = requireKeys("Supabase", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY");
  client = createClient<Database>(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

type Result<T> = { data: T; error: { message: string; code?: string; hint?: string; details?: string } | null };

/** Unwraps a PostgREST result, converting its error into a thrown DbError. */
export function unwrap<T>(result: Result<T>, context: string): T {
  if (result.error) {
    throw new DbError(
      `${context}: ${result.error.message}`,
      result.error.code ?? null,
      result.error.hint ?? null,
      result.error.details ?? null
    );
  }
  return result.data;
}

/**
 * True when the error is a unique-violation (23505).
 *
 * PostgREST puts the violated constraint name in `message` (and `details`), NOT in `hint` — hint is
 * reserved for the database's own HINT text. The old implementation only looked at `hint`, so the
 * order-number collision retry in `createPaidOrder` never fired and a 30-bit collision surfaced as
 * a 500 instead of a silent re-roll. Both shapes are accepted here so a real `hint` from a
 * hand-written `raise … hint` still matches.
 */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  if (!(err instanceof DbError) || err.code !== "23505") return false;
  if (!constraint) return true;
  const haystack = `${err.message} ${err.details ?? ""} ${err.hint ?? ""}`.toLowerCase();
  const needle = constraint.toLowerCase();
  // Postgres reports e.g. `duplicate key value violates unique constraint "orders_order_number_key"`
  // (index-backed constraints are `..._idx`). Match the bare name, the `_key` form and the `_idx`
  // form so a caller passing `"order_number"` matches all three spellings.
  return haystack.includes(needle) || haystack.includes(`${needle}_key`) || haystack.includes(`${needle}_idx`) || haystack.includes(`"${needle}"`);
}

/**
 * The connection pooler / a concurrent webhook can hand back a transient serialization or
 * deadlock failure (40001 / 40P01) on the order-creation RPC. These are safe to retry: the RPC is
 * idempotent (advisory-locked + ON CONFLICT).
 */
export function isTransientConflict(err: unknown): boolean {
  return err instanceof DbError && (err.code === "40001" || err.code === "40P01" || err.code === "23P01");
}

/** True when the error is a check-constraint violation (e.g. the order status state machine). */
export function isCheckViolation(err: unknown): boolean {
  return err instanceof DbError && err.code === "23514";
}

/**
 * PostgREST silently caps a response at `max_rows` (1000 by default on Supabase). Reading "all
 * rows" with a single `.select()` therefore truncates without an error — which is how the dashboard
 * stats, the CSV export and the subscriber list quietly went wrong past 1000 rows.
 *
 * This walks the table in `pageSize` chunks until a short page comes back. Callers that legitimately
 * page for the UI keep using `.range()` with an explicit count; this is for aggregates and exports
 * where "all" really means all.
 */
export async function fetchAllRows<Row>(
  context: string,
  pageSize: number,
  fetchPage: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: { message: string; code?: string; hint?: string; details?: string } | null }>,
  options: { maxRows?: number } = {}
): Promise<Row[]> {
  const maxRows = options.maxRows ?? 100_000;
  const out: Row[] = [];
  for (let from = 0; from < maxRows; from += pageSize) {
    const to = Math.min(from + pageSize, maxRows) - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) throw new DbError(`${context}: ${error.message}`, error.code ?? null, error.hint ?? null, error.details ?? null);
    const page = data ?? [];
    out.push(...page);
    if (page.length < pageSize) break;
  }
  return out;
}
