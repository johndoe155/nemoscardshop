import { type ZodType, ZodError, z } from "zod";
import { NextResponse, after } from "next/server";
import { ServiceNotConfiguredError, env } from "@/lib/env";
import { fieldErrors } from "@/lib/validators";
import { reportAlert } from "@/lib/observability";

/**
 * Small HTTP layer for route handlers: typed JSON responses, a single error type, and a wrapper
 * that turns ApiError / ZodError / ServiceNotConfiguredError into consistent JSON so no route
 * ever leaks a stack trace to the browser.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, string>;

  constructor(status: number, message: string, code = "error", details?: Record<string, string>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: Record<string, string>) =>
  new ApiError(400, message, "invalid_request", details);
export const unauthorized = (message = "Sign in to continue") => new ApiError(401, message, "unauthorized");
export const forbidden = (message = "You do not have access to this resource") => new ApiError(403, message, "forbidden");
export const notFound = (message = "Not found") => new ApiError(404, message, "not_found");
export const conflict = (message: string) => new ApiError(409, message, "conflict");
export const tooManyRequests = (message = "Too many requests. Please wait a moment and try again.", retryAfterSeconds = 60) =>
  new ApiError(429, message, "rate_limited", { retryAfter: String(retryAfterSeconds) });
export const serviceUnavailable = (message: string) => new ApiError(503, message, "not_configured");

const MAX_JSON_BYTES = 1024 * 1024; // 1 MiB — forms and checkout payloads are tiny

export async function readJson(req: Request): Promise<unknown> {
  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > MAX_JSON_BYTES) throw badRequest("Request body too large");
  const text = await req.text();
  if (text.length > MAX_JSON_BYTES) throw badRequest("Request body too large");
  if (!text) throw badRequest("Expected a JSON body");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw badRequest("Malformed JSON body");
  }
}

export function json(data: unknown, init: ResponseInit = {}): NextResponse {
  return NextResponse.json(data, {
    ...init,
    headers: { "Cache-Control": "no-store", ...(init.headers ?? {}) },
  });
}

export function ok<T>(data: T, init?: ResponseInit): NextResponse {
  return json(data, { status: 200, ...init });
}

export function created<T>(data: T): NextResponse {
  return json(data, { status: 201 });
}

export function errorResponse(err: ApiError): NextResponse {
  return json(
    { error: { message: err.message, code: err.code, details: err.details ?? null } },
    {
      status: err.status,
      headers: err.status === 429 ? { "Retry-After": err.details?.retryAfter ?? "60" } : undefined,
    }
  );
}

/** Best-effort client IP (Vercel / popular proxies populate these). */
/**
 * The caller's IP address, for rate limiting, Turnstile verification and audit hashing.
 *
 * This used to be "the leftmost entry of `X-Forwarded-For`", which is only trustworthy when a proxy
 * you control has rewritten the header. On Vercel that is true — the platform overwrites
 * `x-forwarded-for` and `x-real-ip` at the edge and does not forward client-supplied values — but
 * anywhere else (a container, another host, a proxy that appends rather than replaces) the leftmost
 * entry is whatever the caller typed, so one header per request bought a fresh rate-limit bucket,
 * a fresh Turnstile `remoteip`, and a poisoned audit trail.
 *
 * The order below is therefore:
 *
 *   1. `x-vercel-forwarded-for` — Vercel's own header. Even if a CDN or proxy is later put in front
 *      of Vercel and rewrites the generic `X-Forwarded-For`, nothing has a reason to touch this one.
 *   2. `X-Forwarded-For`, but ONLY as far back as `TRUSTED_PROXY_HOPS` says we can trust it: the
 *      Nth address from the right is the one our own Nth proxy appended. Everything to its left was
 *      supplied by the caller.
 *   3. On Vercel (`VERCEL` is set by the platform), `x-forwarded-for` then `x-real-ip`, which the
 *      edge has already overwritten.
 *   4. Otherwise "unknown" — rate limiting then keys on the other identifiers it is given (email,
 *      order number, session id), and nothing a caller sends can change the bucket.
 */
export function getClientIp(req: Request): string {
  const h = req.headers;

  const vercel = parseIp(h.get("x-vercel-forwarded-for"));
  if (vercel) return vercel;

  const hops = env().TRUSTED_PROXY_HOPS;
  if (hops > 0) {
    const chain = (h.get("x-forwarded-for") ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
    const candidate = parseIp(chain[chain.length - hops]);
    if (candidate) return candidate;
  }

  if (process.env.VERCEL) {
    const forwarded = parseIp(h.get("x-forwarded-for"));
    if (forwarded) return forwarded;
    const real = parseIp(h.get("x-real-ip"));
    if (real) return real;
  }

  return "unknown";
}

/**
 * First usable address in a comma-separated header value. Anything that is not an IPv4 or IPv6
 * literal is rejected rather than passed through: the value ends up in rate-limit keys, in a
 * Turnstile request and in logs, so it must never carry arbitrary header content.
 */
function parseIp(value: string | null | undefined): string | null {
  if (!value) return null;
  for (const raw of value.split(",")) {
    let candidate = raw.trim();
    if (!candidate) continue;
    // "[2001:db8::1]:443" → "2001:db8::1"; "1.2.3.4:5678" → "1.2.3.4".
    if (candidate.startsWith("[")) {
      const end = candidate.indexOf("]");
      if (end === -1) continue;
      candidate = candidate.slice(1, end);
    } else if (candidate.includes(".") && candidate.includes(":")) {
      candidate = candidate.slice(0, candidate.lastIndexOf(":"));
    }
    if (IPV4.test(candidate)) return candidate;
    if (candidate.includes(":") && IPV6.test(candidate)) return candidate.toLowerCase();
  }
  return null;
}

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6 = /^[0-9a-f:.]+$/i;

type Handler<C> = (req: Request, ctx: C) => Promise<Response> | Response;

/**
 * Wraps a route handler with uniform error handling:
 *   ApiError                  → its status + JSON body
 *   ZodError                  → 400 with { fields: { path: message } }
 *   ServiceNotConfiguredError → 503 (message logged + alerted)
 *   anything else             → 500 (logged + alerted, generic message)
 *
 * The last two are ALERTED, not just logged. An unexpected throw in an admin or public route used to
 * produce one `console.error` line and nothing else, so a database trigger rejecting a status change,
 * a broken query or a missing key could sit unnoticed for days. `after()` runs the alert once the
 * response has been sent, so the webhook round trip never delays the 500.
 */
export function route<C = unknown>(handler: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    try {
      return await handler(req, ctx);
    } catch (err) {
      if (err instanceof ApiError) return errorResponse(err);
      if (err instanceof ZodError) {
        return json(
          { error: { message: "Please check the highlighted fields", code: "validation_error", fields: fieldErrors(err) } },
          { status: 400 }
        );
      }
      const context = { method: req.method, path: new URL(req.url).pathname };
      if (err instanceof ServiceNotConfiguredError) {
        console.error(`[config] ${err.message}`);
        after(() =>
          reportAlert({
            level: "critical",
            title: "request hit a service that is not configured",
            detail: err.message,
            context,
          })
        );
        return json({ error: { message: "This feature is not available right now", code: "not_configured" } }, { status: 503 });
      }
      console.error("[api] Unhandled error", err);
      after(() =>
        reportAlert({
          level: "error",
          title: "unhandled API error",
          detail: err instanceof Error ? err.message : String(err),
          context,
          error: err,
        })
      );
      return json({ error: { message: "Something went wrong on our end. Please try again.", code: "server_error" } }, { status: 500 });
    }
  };
}

/** Parse `body` with `schema`, throwing ApiError(400) with per-field messages on failure. */
export function parse<T extends ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw badRequest("Please check the highlighted fields", fieldErrors(result.error));
  }
  return result.data;
}
