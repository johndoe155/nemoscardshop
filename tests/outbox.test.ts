import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The email outbox is the shop's promise that a receipt is never lost: every transactional message
 * is written here first, claimed by exactly one worker, retried with backoff, and never sent twice.
 * All of that is invisible when it works, and the failure modes are duplicates, silent drops and
 * "requeue" turning a delivered message back into a pending one — so the state transitions are
 * pinned here against a recording stand-in for PostgREST.
 */

const SECRET = "https://nemoscardshop.us/admin/login/verify?token=abc&next=/admin";

const mocks = vi.hoisted(() => {
  process.env.SESSION_SECRET = "outbox-test-session-secret";
  return { db: vi.fn() };
});

vi.mock("@/lib/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/client")>();
  return { ...actual, db: mocks.db };
});

import {
  REQUEUEABLE_STATUSES,
  claimDueEmails,
  countFailedEmails,
  countPendingEmails,
  enqueueEmail,
  listExhaustedEmails,
  listOutbox,
  markEmailFailed,
  markEmailSent,
  markEmailSkipped,
  renderOutboxMessage,
  requeueEmail,
} from "@/lib/db/outbox";
import { DbError } from "@/lib/db/client";
import { SECRET_PLACEHOLDER } from "@/lib/crypto/secretBox";

type Op = { op: string; args: unknown[] };
type Result = { data?: unknown; error?: { message: string; code?: string; hint?: string; details?: string } | null; count?: number | null };

let calls: Array<{ table: string; ops: Op[] }> = [];
let respond: (table: string, ops: Op[]) => Result;

/** A chainable stand-in for a PostgREST query builder that records every call. */
function builder(table: string) {
  const ops: Op[] = [];
  calls.push({ table, ops });
  const chain = {
    select: (...args: unknown[]) => (ops.push({ op: "select", args }), chain),
    insert: (...args: unknown[]) => (ops.push({ op: "insert", args }), chain),
    update: (...args: unknown[]) => (ops.push({ op: "update", args }), chain),
    delete: (...args: unknown[]) => (ops.push({ op: "delete", args }), chain),
    eq: (...args: unknown[]) => (ops.push({ op: "eq", args }), chain),
    in: (...args: unknown[]) => (ops.push({ op: "in", args }), chain),
    is: (...args: unknown[]) => (ops.push({ op: "is", args }), chain),
    order: (...args: unknown[]) => (ops.push({ op: "order", args }), chain),
    range: (...args: unknown[]) => (ops.push({ op: "range", args }), chain),
    maybeSingle: () => Promise.resolve(respond(table, ops)),
    single: () => Promise.resolve(respond(table, ops)),
    then: (resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(respond(table, ops)).then(resolve, reject),
  };
  return chain;
}

const opsOf = (table: string, index = 0): Op[] => calls.filter((c) => c.table === table)[index].ops;
const opArgs = (ops: Op[], name: string): unknown[] | undefined => ops.find((o) => o.op === name)?.args;
const patchOf = (ops: Op[]): Record<string, unknown> => opArgs(ops, "update")?.[0] as Record<string, unknown>;

beforeEach(() => {
  calls = [];
  mocks.db.mockReset();
  mocks.db.mockImplementation(() => ({
    from: (table: string) => builder(table),
    rpc: (name: string, args: unknown) => {
      calls.push({ table: `rpc:${name}`, ops: [{ op: "rpc", args: [args] }] });
      return Promise.resolve(respond(`rpc:${name}`, []));
    },
  }));
  respond = () => ({ data: null, error: null });
});

describe("enqueueEmail", () => {
  const input = {
    dedupeKey: "order_confirmation:NMO-ABC123",
    to: "Buyer@Example.com",
    subject: "Your order is confirmed",
    html: "<p>Thanks</p>",
    text: "Thanks",
  };

  it("writes one pending row with the address normalised", async () => {
    respond = () => ({ data: { id: "row-1" }, error: null });
    expect(await enqueueEmail(input)).toEqual({ id: "row-1" });

    const row = opArgs(opsOf("email_outbox"), "insert")?.[0] as Record<string, unknown>;
    expect(row).toMatchObject({
      dedupe_key: "order_confirmation:NMO-ABC123",
      to_email: "buyer@example.com",
      status: "pending",
      kind: "transactional",
      order_id: null,
      secret: null,
      reply_to: null,
    });
    expect(new Date(row.next_attempt_at as string).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("treats a duplicate dedupe key as success (webhook replay, double click, cron race)", async () => {
    respond = () => ({ data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } });
    await expect(enqueueEmail(input)).resolves.toBe(null);
  });

  it("surfaces every other database error", async () => {
    respond = () => ({ data: null, error: { message: "connection reset", code: "08006" } });
    await expect(enqueueEmail(input)).rejects.toBeInstanceOf(DbError);
  });

  it("seals a secret instead of storing it, and refuses a body with nowhere to put it", async () => {
    respond = () => ({ data: { id: "row-2" }, error: null });
    await enqueueEmail({ ...input, html: `<a href="${SECRET_PLACEHOLDER}">Sign in</a>`, text: `Sign in: ${SECRET_PLACEHOLDER}`, secret: SECRET });
    const row = opArgs(opsOf("email_outbox"), "insert")?.[0] as Record<string, unknown>;
    expect(row.secret).toMatch(/^s1\.\d+\./);
    expect(JSON.stringify(row)).not.toContain("token=abc");

    await expect(enqueueEmail({ ...input, secret: SECRET })).rejects.toThrow(/placeholder/);
    // Nothing was written for the rejected message.
    expect(calls.filter((c) => c.table === "email_outbox")).toHaveLength(1);
  });
});

describe("renderOutboxMessage", () => {
  it("returns the stored body untouched when there is no secret", async () => {
    expect(await renderOutboxMessage({ html: "<p>Hi</p>", text_body: "Hi", headers: { "X-A": "1" }, secret: null })).toEqual({
      html: "<p>Hi</p>",
      text: "Hi",
      headers: { "X-A": "1" },
    });
  });

  it("substitutes the opened secret everywhere, escaping it for HTML only", async () => {
    let stored: string | null = null;
    respond = (_table, ops) => {
      stored = (opArgs(ops, "insert")?.[0] as Record<string, unknown>).secret as string;
      return { data: { id: "row-3" }, error: null };
    };
    const nasty = "https://shop.test/x?a=1&b=\"<script>\"&c='";
    await enqueueEmail({
      dedupeKey: "admin_magic_link:admin-1",
      to: "owner@nemoscardshop.us",
      subject: "Sign in",
      html: `<a href="${SECRET_PLACEHOLDER}">Sign in</a> again: ${SECRET_PLACEHOLDER}`,
      text: `Sign in: ${SECRET_PLACEHOLDER}`,
      headers: { "X-Link": SECRET_PLACEHOLDER },
      secret: nasty,
    });

    const rendered = await renderOutboxMessage({
      html: `<a href="${SECRET_PLACEHOLDER}">Sign in</a> again: ${SECRET_PLACEHOLDER}`,
      text_body: `Sign in: ${SECRET_PLACEHOLDER}`,
      headers: { "X-Link": SECRET_PLACEHOLDER },
      secret: stored,
    });
    // HTML is entity-escaped so the link cannot break out of the attribute…
    expect(rendered.html).toBe(`<a href="https://shop.test/x?a=1&amp;b=&quot;&lt;script&gt;&quot;&amp;c='">Sign in</a> again: https://shop.test/x?a=1&amp;b=&quot;&lt;script&gt;&quot;&amp;c='`);
    // …while the plain-text part and the headers carry the raw value.
    expect(rendered.text).toBe(`Sign in: ${nasty}`);
    expect(rendered.headers).toEqual({ "X-Link": nasty });
    expect(rendered.html).not.toContain(SECRET_PLACEHOLDER);
  });

  it("throws rather than delivering a body that still says {{secret}}", async () => {
    // Wrong SESSION_SECRET, tampered ciphertext, truncated row: all mean "we cannot read this link".
    await expect(renderOutboxMessage({ html: SECRET_PLACEHOLDER, text_body: SECRET_PLACEHOLDER, headers: null, secret: "s1.1.aaaa.bbbb" })).rejects.toThrow(/could not be opened/);
  });
});

describe("claimDueEmails", () => {
  it("asks the database for a bounded, leased batch", async () => {
    respond = () => ({ data: [{ id: "a" }, { id: "b" }], error: null });
    expect(await claimDueEmails(500, 120)).toHaveLength(2);
    expect(calls[0].table).toBe("rpc:claim_due_emails");
    expect(opArgs(calls[0].ops, "rpc")?.[0]).toEqual({ p_limit: 100, p_lease_seconds: 120 });

    calls = [];
    await claimDueEmails(0);
    expect(opArgs(calls[0].ops, "rpc")?.[0]).toEqual({ p_limit: 1, p_lease_seconds: 300 });
  });

  it("surfaces a failed claim instead of pretending the queue is empty", async () => {
    respond = () => ({ data: null, error: { message: "function does not exist", code: "42883" } });
    await expect(claimDueEmails()).rejects.toBeInstanceOf(DbError);
  });
});

describe("delivery state transitions", () => {
  // The backoff is computed from Date.now() inside markEmailFailed. Against the real clock, a 1 ms tick between a
  // test reading `before` and that call made the delay 120_001 and the upper bounds below flaky. Only Date is frozen
  // (the db stand-in is promise-based, so timers are unaffected).
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("marks a message sent and drops the sealed secret and the lease", async () => {
    await markEmailSent("row-1", "resend-id");
    const ops = opsOf("email_outbox");
    expect(patchOf(ops)).toMatchObject({ status: "sent", provider_id: "resend-id", last_error: null, claim_token: null, claim_expires_at: null, secret: null });
    expect(opArgs(ops, "eq")).toEqual(["id", "row-1"]);
  });

  it("marks a message skipped with the reason kept", async () => {
    await markEmailSkipped("row-1", "no email provider configured");
    expect(patchOf(opsOf("email_outbox"))).toMatchObject({ status: "skipped", last_error: "no email provider configured", secret: null });
  });

  it("records a failed attempt, backs off, and keeps the message pending", async () => {
    const before = Date.now();
    const result = await markEmailFailed({ id: "row-1", attempts: 0, max_attempts: 5 }, "x".repeat(2000));
    const patch = patchOf(opsOf("email_outbox"));
    expect(result.exhausted).toBe(false);
    expect(patch).toMatchObject({ attempts: 1, status: "pending", claim_token: null, claim_expires_at: null });
    expect(patch.secret).toBeUndefined(); // still needed for the retry
    expect((patch.last_error as string).length).toBe(1000);
    // 2^1 minutes for the first failure.
    const delay = new Date(patch.next_attempt_at as string).getTime() - before;
    expect(delay).toBe(120_000);
  });

  it("gives up after max_attempts and clears the secret", async () => {
    const result = await markEmailFailed({ id: "row-1", attempts: 4, max_attempts: 5 }, "mailbox full");
    const patch = patchOf(opsOf("email_outbox"));
    expect(result).toEqual({ exhausted: true, nextAttemptAt: null });
    expect(patch).toMatchObject({ attempts: 5, status: "failed", last_error: "mailbox full", secret: null });
  });

  it("caps the backoff at six hours however many attempts have been made", async () => {
    const before = Date.now();
    await markEmailFailed({ id: "row-1", attempts: 20, max_attempts: 99 }, "still down");
    const patch = patchOf(opsOf("email_outbox"));
    expect(new Date(patch.next_attempt_at as string).getTime() - before).toBeLessThanOrEqual(6 * 3_600_000);
  });
});

describe("requeueEmail", () => {
  it("only ever starts from a status that has not been delivered", async () => {
    expect([...REQUEUEABLE_STATUSES].sort()).toEqual(["failed", "pending", "skipped"]);
    respond = () => ({ data: { id: "row-1", status: "pending", attempts: 0 }, error: null });
    expect(await requeueEmail("row-1")).toMatchObject({ id: "row-1", status: "pending" });

    const ops = opsOf("email_outbox");
    expect(opArgs(ops, "eq")).toEqual(["id", "row-1"]);
    expect(opArgs(ops, "in")).toEqual(["status", ["failed", "pending", "skipped"]]);
    expect(patchOf(ops)).toMatchObject({ status: "pending", attempts: 0, last_error: null, claim_token: null, claim_expires_at: null });
  });

  it("returns null for a sent message (no row matches the status filter)", async () => {
    respond = () => ({ data: null, error: null });
    expect(await requeueEmail("row-sent")).toBe(null);
  });

  it("never lists a body or a sealed secret to the admin screen", async () => {
    respond = () => ({ data: [], error: null, count: 0 });
    await listOutbox();
    const columns = (opArgs(opsOf("email_outbox"), "select")?.[0] as string).split(", ");
    expect(columns).not.toContain("html");
    expect(columns).not.toContain("text_body");
    expect(columns).not.toContain("headers");
    expect(columns).not.toContain("secret");
    expect(columns).toContain("status");
    expect(columns).toContain("last_error");
  });
});

describe("listOutbox", () => {
  it("pages, and applies only the filters it was given", async () => {
    respond = () => ({ data: [{ id: "a" }], error: null, count: 42 });
    expect(await listOutbox()).toEqual({ rows: [{ id: "a" }], total: 42, page: 1, pageSize: 25 });
    let ops = opsOf("email_outbox");
    expect(opArgs(ops, "range")).toEqual([0, 24]);
    expect(opArgs(ops, "eq")).toBeUndefined();

    calls = [];
    await listOutbox({ status: "failed", orderId: "order-1", page: 3, pageSize: 10 });
    ops = opsOf("email_outbox");
    expect(opArgs(ops, "range")).toEqual([20, 29]);
    expect(ops.filter((o) => o.op === "eq").map((o) => o.args)).toEqual([
      ["status", "failed"],
      ["order_id", "order-1"],
    ]);

    // "all" is not a status; page sizes are bounded.
    calls = [];
    await listOutbox({ status: "all", page: 0, pageSize: 5000 });
    ops = opsOf("email_outbox");
    expect(opArgs(ops, "eq")).toBeUndefined();
    expect(opArgs(ops, "range")).toEqual([0, 99]);
  });
});

describe("counts and the retry digest", () => {
  it("counts by status with a head request", async () => {
    respond = () => ({ data: null, error: null, count: 7 });
    expect(await countPendingEmails()).toBe(7);
    expect(opArgs(opsOf("email_outbox"), "eq")).toEqual(["status", "pending"]);
    calls = [];
    expect(await countFailedEmails()).toBe(7);
    expect(opArgs(opsOf("email_outbox"), "eq")).toEqual(["status", "failed"]);
  });

  it("treats a null count as zero rather than NaN", async () => {
    respond = () => ({ data: null, error: null, count: null });
    expect(await countPendingEmails()).toBe(0);
  });

  it("walks every page of failed messages (PostgREST caps a single response)", async () => {
    let page = 0;
    respond = () => {
      page += 1;
      const rows = page === 1 ? Array.from({ length: 500 }, (_, i) => ({ id: `p1-${i}` })) : [{ id: "p2-0" }, { id: "p2-1" }, { id: "p2-2" }];
      return { data: rows, error: null };
    };
    const rows = await listExhaustedEmails();
    expect(rows).toHaveLength(503);
    expect(opArgs(opsOf("email_outbox", 0), "range")).toEqual([0, 499]);
    expect(opArgs(opsOf("email_outbox", 1), "range")).toEqual([500, 999]);
  });
});
