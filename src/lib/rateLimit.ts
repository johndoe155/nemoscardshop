import "server-only";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { env, hasKeys } from "@/lib/env";
import { reportAlert } from "@/lib/observability";

/**
 * Sliding-window rate limiting.
 *
 * • With Upstash credentials: a shared Redis counter, so the limit holds across every serverless
 *   instance.
 * • Without them: a per-process in-memory window for `next dev` ONLY. In production a missing
 *   Upstash credential fails the request closed (503) instead of silently degrading to
 *   per-instance memory — a rate limit that only exists inside one lambda is not a rate limit, and
 *   silently "working" would mean the order-lookup / auth / TOTP brute-force guards are off.
 * • Redis errors fail closed on the security-sensitive buckets (auth, order lookup, checkout) and
 *   open on the cosmetic ones (quotes): a Redis outage must not let an attacker grind TOTP codes,
 *   but it also must not take the storefront offline.
 *
 * KEY DESIGN: every identifier in a call is keyed SEPARATELY. Callers pass
 * `assertRateLimit("orderLookup", ip, orderNumber)` and that enforces *both* "12 lookups per IP"
 * and "12 lookups per order number" in one round trip. The previous implementation concatenated
 * them into a single `ip|identifier` key, which meant rotating the IP reset the per-order budget —
 * i.e. the per-order, per-email and per-admin (TOTP) limits did not exist at all.
 */

export type Window = `${number} ${"s" | "m" | "h" | "d"}`;

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number; // epoch ms
}

export const LIMITS = {
  quote: { limit: 60, window: "1 m" as Window },
  checkout: { limit: 12, window: "10 m" as Window },
  orderLookup: { limit: 12, window: "10 m" as Window },
  form: { limit: 6, window: "10 m" as Window },
  auth: { limit: 6, window: "15 m" as Window },
  artwork: { limit: 20, window: "10 m" as Window },
  webhookSync: { limit: 30, window: "1 m" as Window },
  // One-click unsubscribes arrive from a handful of shared mail-provider IPs; a tight bucket here
  // would stop people unsubscribing, which is the one failure that is a legal problem.
  unsubscribe: { limit: 30, window: "1 m" as Window },
  admin: { limit: 60, window: "10 m" as Window },
} satisfies Record<string, { limit: number; window: Window }>;

/** Buckets where a limiter outage must deny rather than allow. */
const FAIL_CLOSED: ReadonlySet<keyof typeof LIMITS> = new Set(["auth", "orderLookup", "checkout", "webhookSync"]);

export class RateLimitNotConfiguredError extends Error {
  constructor() {
    super("Rate limiting is not configured for this deployment (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).");
    this.name = "RateLimitNotConfiguredError";
  }
}

let redis: Redis | null | undefined; // undefined = not yet attempted
const limiters = new Map<string, Ratelimit>();

function getRedis(): Redis | null {
  if (redis !== undefined) return redis;
  if (!hasKeys("UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN")) {
    redis = null;
    return redis;
  }
  const e = env();
  redis = new Redis({ url: e.UPSTASH_REDIS_REST_URL as string, token: e.UPSTASH_REDIS_REST_TOKEN as string });
  return redis;
}

function getLimiter(limit: number, window: Window): Ratelimit | null {
  const r = getRedis();
  if (!r) return null;
  const key = `${limit}/${window}`;
  let limiter = limiters.get(key);
  if (!limiter) {
    limiter = new Ratelimit({ redis: r, limiter: Ratelimit.slidingWindow(limit, window), prefix: "nmo" });
    limiters.set(key, limiter);
  }
  return limiter;
}

// ── In-memory fallback (development only) ─────────────────────────────────────
const WINDOW_MS: Record<"s" | "m" | "h" | "d", number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const mem = new Map<string, number[]>();
let lastSweep = Date.now();
let warnedNoRedis = false;

function windowToMs(window: Window): number {
  const [n, unit] = window.split(" ") as [string, keyof typeof WINDOW_MS];
  return Number(n) * WINDOW_MS[unit];
}

function memoryLimit(key: string, limit: number, window: Window): RateLimitResult {
  const now = Date.now();
  const size = windowToMs(window);
  if (now - lastSweep > 60_000) {
    lastSweep = now;
    for (const [k, hits] of mem) {
      const fresh = hits.filter((t) => now - t < size);
      if (fresh.length === 0) mem.delete(k);
      else mem.set(k, fresh);
    }
  }
  const hits = (mem.get(key) ?? []).filter((t) => now - t < size);
  const success = hits.length < limit;
  if (success) hits.push(now);
  mem.set(key, hits);
  const oldest = hits[0] ?? now;
  return { success, limit, remaining: Math.max(0, limit - hits.length), reset: oldest + size };
}

/**
 * Single-key limiter. Prefer `assertRateLimit`, which fans out over every identifier.
 *
 * `failClosed` decides what happens when the shared counter itself errors. It used to be a blanket
 * "allow" with a `degraded` flag nothing read — so an Upstash blip silently disabled the TOTP
 * brute-force guard (6 guesses / 15 min becomes unlimited). Security buckets now deny on error.
 */
export async function rateLimit(key: string, opts: { limit: number; window: Window; failClosed?: boolean }): Promise<RateLimitResult> {
  const limiter = getLimiter(opts.limit, opts.window);
  if (!limiter) {
    if (env().NODE_ENV === "production") throw new RateLimitNotConfiguredError();
    if (!warnedNoRedis) {
      warnedNoRedis = true;
      console.warn("[rate-limit] Upstash not configured — using per-process memory (development only).");
    }
    return memoryLimit(`${opts.limit}/${opts.window}:${key}`, opts.limit, opts.window);
  }
  try {
    const r = await limiter.limit(key);
    return { success: r.success, limit: r.limit, remaining: r.remaining, reset: r.reset };
  } catch (err) {
    if (opts.failClosed) {
      console.error("[rate-limit] Upstash unavailable — failing closed", err);
      return { success: false, limit: opts.limit, remaining: 0, reset: Date.now() + windowToMs(opts.window) };
    }
    console.warn("[rate-limit] Upstash unavailable — allowing (non-security bucket)", err);
    return { success: true, limit: opts.limit, remaining: opts.limit, reset: Date.now() + windowToMs(opts.window) };
  }
}

export interface AssertOptions {
  /** Bucket name, used for the fail-open/fail-closed policy and the metric prefix. */
  kind: keyof typeof LIMITS;
}

/**
 * Applies a preset limit to EVERY identifier independently and throws `tooManyRequests` when any
 * of them is exhausted.
 *
 * `assertRateLimit("auth", ip, adminId)` → per-IP budget AND per-admin budget.
 */
export async function assertRateLimit(kind: keyof typeof LIMITS, ...identifiers: string[]): Promise<void> {
  const { limit, window } = LIMITS[kind];
  const scopes = normaliseIdentifiers(identifiers);
  if (scopes.length === 0) return;

  const results = await Promise.all(
    scopes.map(async (scope) => {
      try {
        return { scope, result: await rateLimit(`${kind}:${scope}`, { limit, window, failClosed: FAIL_CLOSED.has(kind) }) };
      } catch (err) {
        if (err instanceof RateLimitNotConfiguredError) {
          await reportAlert({
            level: "critical",
            title: "Rate limiting is not configured",
            detail: "UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are missing in production. Security-sensitive endpoints are refusing requests.",
            context: { kind },
          });
          throw err;
        }
        if (FAIL_CLOSED.has(kind)) {
          console.error(`[rate-limit] ${kind} limiter unavailable — failing closed`, err);
          return { scope, result: { success: false, limit, remaining: 0, reset: Date.now() + windowToMs(window) } };
        }
        return { scope, result: { success: true, limit, remaining: limit, reset: Date.now() + windowToMs(window) } };
      }
    })
  );

  const blocked = results.filter((r) => !r.result.success);
  if (blocked.length > 0) {
    const retryAfter = Math.max(1, Math.ceil((Math.min(...blocked.map((b) => b.result.reset)) - Date.now()) / 1000));
    const { tooManyRequests } = await import("@/lib/api/http");
    throw tooManyRequests(undefined, retryAfter);
  }
}

function normaliseIdentifiers(identifiers: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of identifiers) {
    const value = (raw ?? "").toString().trim().toLowerCase();
    // "unknown" comes from getClientIp() when no proxy headers exist; keying on it would make every
    // anonymous request share one bucket, so it is skipped (the other identifiers still apply).
    if (!value || value === "unknown") continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}
