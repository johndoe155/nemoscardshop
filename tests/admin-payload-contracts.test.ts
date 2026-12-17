import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { z } from "zod";

/**
 * "The screen sends something the endpoint does not accept."
 *
 * That one mismatch caused three launch blockers (F-03 refund reason, F-04 settings form, F-05
 * tracking), and none of them is caught by a unit test of either side alone: the schema is right, the
 * component is right, the pair is wrong. This file reads the admin components, pulls out the exact
 * object each `fetch` puts in `JSON.stringify(...)`, and checks its keys against the Zod schema the
 * matching route parses with — plus the enum values those keys can carry.
 *
 * It is deliberately loud when the shape of the source changes (a payload built somewhere else, a
 * renamed endpoint): the extractor is checked against a known-bad sample, and every endpoint must
 * still yield the number of payloads it has today.
 */

import { ORDER_STATUSES, PAYMENT_STATUSES, REFUND_REASONS, orderNoteSchema, refundSchema, settingsSchema, statusChangeSchema, trackingSchema } from "@/lib/validators";
import { ORDER_TRANSITIONS } from "@/lib/orders/machine";
import type { OrderStatus, PaymentStatus } from "@/lib/db/database.types";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)), "utf8");

const ORDER_ACTIONS = read("src/app/admin/orders/[id]/OrderDetailActions.tsx");
const SETTINGS_FORM = read("src/app/admin/settings/SettingsForm.tsx");
const INIT_MIGRATION = read("supabase/migrations/20261129000000_init.sql");

/** The object literal(s) passed to `JSON.stringify` as the body of a `fetch` to `urlFragment`. */
function jsonBodies(source: string, urlFragment: string): string[] {
  const bodies: string[] = [];
  const marker = "body: JSON.stringify(";
  let from = 0;
  for (;;) {
    const urlAt = source.indexOf(urlFragment, from);
    if (urlAt === -1) break;
    const bodyAt = source.indexOf(marker, urlAt);
    if (bodyAt === -1) break;
    // A different fetch in between means this URL had no body of its own.
    if (source.slice(urlAt, bodyAt).includes("fetch(")) {
      from = urlAt + urlFragment.length;
      continue;
    }
    let depth = 0;
    let quote: string | null = null;
    let escaped = false;
    let end = bodyAt + marker.length - 1;
    for (; end < source.length; end++) {
      const ch = source[end];
      const next = source[end + 1];
      if (quote) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === "/" && next === "/") {
        end = source.indexOf("\n", end);
        if (end === -1) break;
        continue;
      }
      if (ch === "/" && next === "*") {
        end = source.indexOf("*/", end) + 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "(" || ch === "{" || ch === "[") depth++;
      else if (ch === ")" || ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) break;
      }
    }
    bodies.push(source.slice(bodyAt + marker.length, end));
    from = end;
  }
  return bodies;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*/;

/**
 * Property names in an object literal: `key:`, `"key":` and shorthand `key`, at any nesting depth
 * (so a key inside a conditional spread is found too). Identifiers in expression position — the
 * `a` and `b` of `a ? b : c` — are not keys and are ignored.
 */
function propertyNames(literal: string): string[] {
  const names = new Set<string>();
  let quote: string | null = null;
  let escaped = false;
  let prev = "";
  for (let i = 0; i < literal.length; i++) {
    const ch = literal[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      // A quoted key: `"key":`
      if (prev === "{" || prev === ",") {
        const close = literal.indexOf(ch, i + 1);
        if (literal.slice(close + 1).trimStart().startsWith(":")) names.add(literal.slice(i + 1, close));
      }
      quote = ch;
      continue;
    }
    if ((prev === "{" || prev === ",") && IDENTIFIER.test(literal.slice(i))) {
      const name = IDENTIFIER.exec(literal.slice(i))![0];
      const after = literal.slice(i + name.length).trimStart()[0];
      if (after === ":" || after === "," || after === "}" || after === undefined) names.add(name);
      i += name.length - 1;
      continue;
    }
    if (!/\s/.test(ch)) prev = ch;
  }
  return [...names].sort();
}

const shapeOf = (schema: z.ZodObject<z.ZodRawShape>) => Object.keys(schema.shape).sort();

describe("payload extractor", () => {
  it("finds keys in plain, shorthand and conditionally spread properties — and flags one the schema lacks", () => {
    const literal = `{ status: next, ...(noteText ? { note: noteText } : {}), amountCents, "quotedKey": 1 }`;
    expect(propertyNames(literal)).toEqual(["amountCents", "note", "quotedKey", "status"]);
    expect(propertyNames("{}")).toEqual([]);
    expect(propertyNames("{ carrier, trackingNumber: trimmed }")).toEqual(["carrier", "trackingNumber"]);
    expect(propertyNames("{ freeShippingCountries: countries.join(\",\") }")).toEqual(["freeShippingCountries"]);
  });

  it("would have failed on the payloads behind F-03 and F-04", () => {
    // F-04: the form sent four of the six fields `settingsSchema` requires.
    const incomplete = ["productionDaysMin", "productionDaysMax", "partnershipResponseHours", "supportEmail"];
    expect(shapeOf(settingsSchema).filter((key) => !incomplete.includes(key))).toEqual(["freeShippingCountries", "internationalShippingCents"]);
    // F-03: the control offered a reason the schema does not list.
    expect(refundSchema.safeParse({ reason: "customer_request" }).success).toBe(false);
  });
});

describe("order actions send exactly what the order routes parse", () => {
  const cases: Array<{ endpoint: string; schema: z.ZodObject<z.ZodRawShape>; payloads: number }> = [
    { endpoint: "/status", schema: statusChangeSchema, payloads: 2 },
    { endpoint: "/tracking", schema: trackingSchema, payloads: 1 },
    { endpoint: "/note", schema: orderNoteSchema, payloads: 1 },
    { endpoint: "/refund", schema: refundSchema, payloads: 1 },
  ];

  for (const { endpoint, schema, payloads } of cases) {
    it(`${endpoint}: every key in the request body is a key of the schema`, () => {
      const bodies = jsonBodies(ORDER_ACTIONS, endpoint);
      expect(bodies, `expected ${payloads} JSON body/bodies for ${endpoint} in OrderDetailActions.tsx`).toHaveLength(payloads);
      const allowed = shapeOf(schema);
      for (const body of bodies) {
        const sent = propertyNames(body);
        expect(sent.length, `no keys extracted from ${body}`).toBeGreaterThan(0);
        expect(sent.filter((key) => !allowed.includes(key)), `body ${body} sends keys ${endpoint} does not accept`).toEqual([]);
      }
    });
  }

  it("the status buttons can only produce statuses the schema and the database know", () => {
    const offered = new Set(Object.values(ORDER_TRANSITIONS).flat());
    expect(offered.size).toBeGreaterThan(0);
    for (const status of offered) {
      expect(statusChangeSchema.safeParse({ status }).success, status).toBe(true);
    }
  });

  it("the refund control is built from the schema's reasons, not a hand-written list", () => {
    expect(ORDER_ACTIONS).toMatch(/import \{ REFUND_REASONS, type RefundReason \} from "@\/lib\/validators"/);
    expect(ORDER_ACTIONS).not.toMatch(/const REFUND_REASONS\s*=/);
    for (const reason of REFUND_REASONS) {
      expect(refundSchema.safeParse({ reason }).success, reason).toBe(true);
    }
  });

  it("every carrier the tracking control offers is accepted", () => {
    const block = /const CARRIERS = \[([\s\S]*?)\];/.exec(ORDER_ACTIONS)?.[1] ?? "";
    const carriers = [...block.matchAll(/value:\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(carriers).toEqual(["usps", "ups", "dhl_express", "fedex"]);
    for (const carrier of carriers) {
      expect(trackingSchema.safeParse({ carrier, trackingNumber: "9205590164917312751089" }).success, carrier).toBe(true);
    }
  });
});

describe("settings form sends exactly what PATCH /api/admin/settings parses", () => {
  it("has one body whose keys are the schema's keys — all six of them", () => {
    const bodies = jsonBodies(SETTINGS_FORM, "/api/admin/settings");
    expect(bodies).toHaveLength(1);
    expect(propertyNames(bodies[0])).toEqual(shapeOf(settingsSchema));
  });
});

describe("order statuses agree across the schema, the state machine, the database and the types", () => {
  type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
  // Compile-time: `tsc --noEmit` fails if the generated `OrderStatus` union and the runtime list drift.
  const _typeMatchesList: Equal<OrderStatus, (typeof ORDER_STATUSES)[number]> = true;
  void _typeMatchesList;

  it("the database enum is the same list, in the same order", () => {
    const enumLiteral = /create type public\.order_status as enum \(([^)]*)\)/.exec(INIT_MIGRATION)?.[1] ?? "";
    const dbValues = [...enumLiteral.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(dbValues).toEqual([...ORDER_STATUSES]);
  });

  it("the state machine covers every status and only moves forward", () => {
    expect(Object.keys(ORDER_TRANSITIONS).sort()).toEqual([...ORDER_STATUSES].sort());
    const order = [...ORDER_STATUSES];
    for (const [from, next] of Object.entries(ORDER_TRANSITIONS)) {
      for (const to of next) {
        expect(order.indexOf(to), `${from} → ${to}`).toBeGreaterThanOrEqual(order.indexOf(from as OrderStatus));
        expect(to, `${from} → ${to}`).not.toBe("received");
      }
    }
    expect(ORDER_TRANSITIONS.delivered).toEqual([]);
    expect(ORDER_TRANSITIONS.cancelled).toEqual([]);
  });
});

describe("list filters are built from the schema the list route parses with", () => {
  const ordersPage = read("src/app/admin/orders/page.tsx");

  it("the orders screen builds both filters from the shared lists", () => {
    expect(ordersPage).toMatch(/import \{ ORDER_STATUSES, PAYMENT_STATUSES \} from "@\/lib\/validators"/);
    expect(ordersPage).toMatch(/const JOB_STATUS_OPTIONS = \[[\s\S]*?\.\.\.ORDER_STATUSES\.map\(/);
    expect(ordersPage).toMatch(/const PAYMENT_OPTIONS = \[[\s\S]*?\.\.\.PAYMENT_STATUSES\.map\(/);
    // The label maps are exhaustive over the lists: a missing key would render "undefined" in the menu.
    for (const [name, allowed] of [["JOB_STATUS_LABELS", ORDER_STATUSES], ["PAYMENT_LABELS", PAYMENT_STATUSES]] as const) {
      const literal = new RegExp(`const ${name}: Record<\\w+, string> = \\{([\\s\\S]*?)\\};`).exec(ordersPage)?.[1] ?? "";
      const keys = [...literal.matchAll(/(\w+):/g)].map((m) => m[1]).sort();
      expect(keys, name).toEqual([...allowed].sort());
    }
    // No hand-written option list survives next to them.
    expect(ordersPage).not.toMatch(/value: "(unpaid|paid|refunded|received)"/);
  });

  it("the payment list is the database enum (compile-time)", () => {
    type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
    const _matches: Equal<PaymentStatus, (typeof PAYMENT_STATUSES)[number]> = true;
    void _matches;
    expect([...PAYMENT_STATUSES]).toEqual(["paid", "refunded", "partially_refunded", "failed"]);
  });
});
