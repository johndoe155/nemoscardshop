import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

/**
 * `route()` is the one place every API handler's failures are turned into a response, so it is also
 * the one place that has to (a) never leak an internal message and (b) make sure an unexpected
 * failure is not just a log line nobody reads.
 *
 * F-27: unknown errors used to be `console.error` and a generic 500 — no alert. A broken admin
 * action (the trigger violation behind "tracking cannot be set") produced a log line and nothing
 * else. These tests pin both halves: the customer-facing body stays generic, and the operator gets
 * an alert with the method and path.
 */

const deferred = vi.hoisted(() => [] as Array<() => unknown>);
const alerts = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  // `after()` throws outside a request scope; run the callbacks when the test wants to.
  return { ...actual, after: (fn: () => unknown) => void deferred.push(fn) };
});

vi.mock("@/lib/observability", () => ({
  reportAlert: async (input: Record<string, unknown>) => void alerts.push(input),
}));

import { ApiError, badRequest, parse, route, tooManyRequests } from "@/lib/api/http";
import { ServiceNotConfiguredError } from "@/lib/env";

const request = (method = "POST", path = "/api/thing") => new Request(`https://shop.test${path}`, { method });
const ctx = {} as never;

function handlerThatThrows(err: unknown) {
  return route(async () => {
    throw err;
  });
}

beforeEach(() => {
  deferred.length = 0;
  alerts.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("route() error mapping", () => {
  it("passes an ApiError through with its status, code and field details — and does not alert", async () => {
    const res = await handlerThatThrows(badRequest("Please check the highlighted fields", { email: "Enter an email" }))(request(), ctx);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { message: "Please check the highlighted fields", code: "invalid_request", details: { email: "Enter an email" } },
    });
    expect(deferred).toHaveLength(0);
  });

  it("adds Retry-After to a 429", async () => {
    const res = await handlerThatThrows(tooManyRequests(undefined, 30))(request(), ctx);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
  });

  it("turns a validation failure into a 400 with one message per field", async () => {
    const schema = z.object({ email: z.string().email(), quantity: z.coerce.number().int().min(1) });
    const handler = route(async (req) => {
      parse(schema, await req.json());
      return new Response(null, { status: 204 });
    });
    const res = await handler(new Request("https://shop.test/api/thing", { method: "POST", body: JSON.stringify({ email: "nope", quantity: 0 }) }), ctx);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; details: Record<string, string> } };
    expect(body.error.code).toBe("invalid_request");
    expect(Object.keys(body.error.details).sort()).toEqual(["email", "quantity"]);
    expect(deferred).toHaveLength(0);
  });

  it("catches a raw ZodError too (a handler that called schema.parse itself)", async () => {
    const schema = z.object({ email: z.string().email() });
    const handler = route(async (req) => {
      schema.parse(await req.json());
      return new Response(null, { status: 204 });
    });
    const res = await handler(new Request("https://shop.test/api/thing", { method: "POST", body: JSON.stringify({ email: "nope" }) }), ctx);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; fields: Record<string, string> } };
    expect(body.error.code).toBe("validation_error");
    expect(Object.keys(body.error.fields)).toEqual(["email"]);
    expect(deferred).toHaveLength(0);
  });

  it("answers a generic 503 and raises a CRITICAL alert when a service is not configured", async () => {
    const err = new ServiceNotConfiguredError("Stripe", ["STRIPE_SECRET_KEY"]);
    const res = await handlerThatThrows(err)(request("POST", "/api/checkout"), ctx);
    expect(res.status).toBe(503);
    // The operator needs the variable name; the customer does not.
    expect(await res.json()).toEqual({ error: { message: "This feature is not available right now", code: "not_configured" } });
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred.map((fn) => fn()));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      level: "critical",
      title: "request hit a service that is not configured",
      detail: expect.stringContaining("STRIPE_SECRET_KEY"),
      context: { method: "POST", path: "/api/checkout" },
    });
  });

  it("answers a generic 500 and raises an alert for anything unexpected", async () => {
    const secret = "connection string postgres://user:hunter2@db.internal:5432/postgres";
    const res = await handlerThatThrows(new Error(secret))(request("PATCH", "/api/admin/orders/abc/tracking"), ctx);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toBe('{"error":{"message":"Something went wrong on our end. Please try again.","code":"server_error"}}');
    expect(text).not.toContain("hunter2");
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred.map((fn) => fn()));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      level: "error",
      title: "unhandled API error",
      detail: secret,
      context: { method: "PATCH", path: "/api/admin/orders/abc/tracking" },
    });
  });

  it("alerts even when the thrown value is not an Error", async () => {
    const res = await handlerThatThrows("kaboom")(request(), ctx);
    expect(res.status).toBe(500);
    await Promise.all(deferred.map((fn) => fn()));
    expect(alerts[0]).toMatchObject({ level: "error", detail: "kaboom" });
  });

  it("never caches an error response", async () => {
    const res = await handlerThatThrows(new ApiError(404, "Not found", "not_found"))(request(), ctx);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("returns the handler's own response untouched on success", async () => {
    const handler = route(async () => new Response("ok", { status: 201, headers: { "x-custom": "1" } }));
    const res = await handler(request(), ctx);
    expect(res.status).toBe(201);
    expect(res.headers.get("x-custom")).toBe("1");
    expect(deferred).toHaveLength(0);
  });
});
