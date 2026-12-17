import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { ADMIN_MUTATIONS } from "./admin-mutations";

/**
 * Route-level contracts that are true of the whole `src/app/api` tree — checked by reading the
 * route files, because "one route forgot" is the failure mode and a per-route test cannot see it.
 *
 *   • F-27: every exported handler goes through `route()` / `adminRoute()`, so an unexpected throw
 *     becomes a generic 500 *and* an alert. A bare `export const POST = async (req) => …` would
 *     answer with Next's default error page and a log line only.
 *   • F-29 / F-22 / F-28: the owner-only matrix. Staff may work orders; they may not move money,
 *     change shop settings, edit stock or read the audit trail.
 */

const API_ROOT = fileURLToPath(new URL("../src/app/api", import.meta.url));
const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;

function routeFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) found.push(...routeFiles(full));
    else if (entry === "route.ts") found.push(full);
  }
  return found.sort();
}

interface Handler {
  /** Path relative to `src/app/api`, without `/route.ts` — e.g. `admin/orders/[id]/refund`. */
  path: string;
  method: string;
  wrapper: string;
  /** Source of the wrapper call, including the handler (parsed, so comments and regexes are not an issue). */
  body: string;
}

const handlers: Handler[] = [];
for (const file of routeFiles(API_ROOT)) {
  const source = readFileSync(file, "utf8");
  const file_ = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const path = relative(API_ROOT, file).replace(/\/route\.ts$/, "");
  for (const statement of file_.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const method = declaration.name.getText(file_);
      if (!(METHODS as readonly string[]).includes(method) || !declaration.initializer || !ts.isCallExpression(declaration.initializer)) continue;
      handlers.push({
        path,
        method,
        wrapper: declaration.initializer.expression.getText(file_),
        body: declaration.initializer.getText(file_),
      });
    }
  }
}

describe("F-27: every API handler is wrapped", () => {
  it("finds the route tree (a rename of src/app/api must not make this file pass silently)", () => {
    expect(handlers.length).toBeGreaterThanOrEqual(60);
    expect(handlers.some((h) => h.path === "checkout")).toBe(true);
    expect(handlers.some((h) => h.path === "webhooks/stripe")).toBe(true);
    expect(handlers.some((h) => h.path === "webhooks/shippo")).toBe(true);
  });

  it("uses only `route()` or `adminRoute()` — never a bare handler", () => {
    const bare = handlers.filter((h) => h.wrapper !== "route" && h.wrapper !== "adminRoute").map((h) => `${h.method} /api/${h.path}`);
    expect(bare).toEqual([]);
  });

  it("routes every admin endpoint through `adminRoute()` (session verified server-side, IP hashed)", () => {
    const unwrapped = handlers.filter((h) => h.path.startsWith("admin/") && h.wrapper !== "adminRoute").map((h) => `${h.method} /api/${h.path}`);
    expect(unwrapped).toEqual([]);
    // …and no public endpoint gets the admin wrapper by accident.
    expect(handlers.filter((h) => !h.path.startsWith("admin/") && h.wrapper === "adminRoute")).toEqual([]);
  });

  it("does not answer a cacheable response from an admin or webhook endpoint", () => {
    for (const h of handlers.filter((x) => x.path.startsWith("admin/") || x.path.startsWith("webhooks/"))) {
      const source = readFileSync(join(API_ROOT, h.path, "route.ts"), "utf8");
      expect(source, `${h.path} must be dynamic`).toMatch(/export const dynamic = "force-dynamic"/);
      expect(source, `${h.path} must run on Node`).toMatch(/export const runtime = "nodejs"/);
    }
  });
});

describe("owner-only matrix (F-29, F-22, F-28)", () => {
  const OWNER_ONLY: Array<[string, string]> = [
    ["admin/admins", "POST"],
    ["admin/admins", "PATCH"],
    ["admin/data-requests", "GET"],
    ["admin/data-requests", "POST"],
    ["admin/gallery", "POST"],
    ["admin/gallery/bulk", "PATCH"],
    ["admin/gallery/[id]", "PATCH"],
    ["admin/gallery/[id]", "DELETE"],
    ["admin/gallery/upload-url", "POST"],
    ["admin/inventory", "POST"],
    ["admin/inventory", "PATCH"],
    ["admin/inventory", "DELETE"],
    ["admin/marquee-foil", "PATCH"],
    ["admin/orders/[id]/label", "POST"],
    ["admin/orders/[id]/refund", "POST"],
    ["admin/site-content", "GET"],
    ["admin/site-content/claims", "PUT"],
    ["admin/site-content/claims", "DELETE"],
    ["admin/site-content/media", "POST"],
    ["admin/site-content/media", "DELETE"],
    ["admin/site-content/upload-url", "POST"],
    ["admin/settings", "PATCH"],
  ];

  const get = (path: string, method: string) => handlers.find((h) => h.path === path && h.method === method);

  it.each(OWNER_ONLY)("%s %s requires the owner", (path, method) => {
    const handler = get(path, method);
    expect(handler, `${method} /api/${path} not found`).toBeDefined();
    expect(handler!.body, `${method} /api/${path}`).toContain("requireOwnerApi()");
  });

  it("lets staff work orders, messages and the outbox", () => {
    const staffAllowed: Array<[string, string]> = [
      ["admin/orders/[id]/note", "POST"],
      ["admin/orders/[id]/tracking", "POST"],
      ["admin/orders/[id]/artwork", "GET"],
      ["admin/orders/[id]/label", "GET"],
      ["admin/messages/[id]", "PATCH"],
      ["admin/inquiries/[id]", "PATCH"],
      ["admin/outbox", "POST"],
      ["admin/subscribers", "POST"],
      ["admin/inventory", "GET"],
      ["admin/gallery", "GET"],
      ["admin/settings", "GET"],
      // The staff directory (names, roles, whether 2FA is on) is visible to staff; it is built
      // from explicit columns and never contains a TOTP secret. Only changes are owner-only.
      ["admin/admins", "GET"],
    ];
    for (const [path, method] of staffAllowed) {
      const handler = get(path, method);
      expect(handler, `${method} /api/${path} not found`).toBeDefined();
      expect(handler!.body, `${method} /api/${path} must not be owner-only`).not.toContain("requireOwnerApi()");
    }
  });

  it("has no owner-only endpoint outside the matrix except the ones guarded per action", () => {
    const known = new Set(OWNER_ONLY.map(([p, m]) => `${m} /api/${p}`));
    // These call `requireOwnerApi()` inside one branch of a handler staff may also use: the CSV
    // export of every order, and clearing a review hold (staff can still move a held order within
    // design and cancel it — the hold only gates production).
    const perAction = new Set(["GET /api/admin/orders", "POST /api/admin/orders/[id]/status"]);
    for (const key of perAction) expect(handlers.some((h) => `${h.method} /api/${h.path}` === key), key).toBe(true);
    const extra = handlers
      .filter((h) => h.body.includes("requireOwnerApi()"))
      .map((h) => `${h.method} /api/${h.path}`)
      .filter((key) => !known.has(key) && !perAction.has(key));
    expect(extra).toEqual([]);
  });
});

describe("every admin mutation has a route-level test", () => {
  const exported = handlers
    .filter((h) => h.path.startsWith("admin/") && (METHODS as readonly string[]).includes(h.method) && h.method !== "GET")
    .map((h) => ({ method: h.method, path: `/api/${h.path.replace(/\[id\]/g, ":id")}`, ownerOnly: h.body.includes("requireOwnerApi()") }));

  it("matches tests/admin-mutations.ts, which tests/admin-mutation-routes.test.ts drives", () => {
    expect(exported.map((h) => `${h.method} ${h.path}`).sort()).toEqual(ADMIN_MUTATIONS.map((m) => `${m.method} ${m.path}`).sort());
  });

  it("agrees with the list on which mutations are owner-only", () => {
    // The status route calls `requireOwnerApi()` in one branch (clearing a review hold) while
    // staff may still move orders, so its handler is not "owner-only" as a whole.
    const perAction = "POST /api/admin/orders/:id/status";
    const mismatches = exported
      .filter((h) => `${h.method} ${h.path}` !== perAction)
      .filter((h) => h.ownerOnly !== ADMIN_MUTATIONS.find((m) => `${m.method} ${m.path}` === `${h.method} ${h.path}`)?.ownerOnly)
      .map((h) => `${h.method} ${h.path}`);
    expect(mismatches).toEqual([]);
  });
});
