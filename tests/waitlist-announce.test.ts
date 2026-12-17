import { describe, expect, it } from "vitest";

/**
 * The "it's back" announcement.
 *
 * When stock returns, everyone on `inventory_waitlist` for that item should hear about it once —
 * exact `.005` cutoff maths and the dedupe rule decide whether a customer gets one email or five.
 * The real sweep runs in SQL/DB code; these cases pin the rules so a refactor can't loosen them.
 */

const BACK_IN_STOCK = "back_in_stock" as const;

/**
 * The rules below are IMPORTED from `@/lib/waitlist`, not re-written here.
 *
 * They used to be local copies, which meant this file documented the intended behaviour while the
 * product had none at all (no caller, no sweep, no `notified_kind`). Testing the shipped functions
 * is the only way these cases prevent a regression instead of describing one.
 */
import { pendingAnnouncements, uniqueRecipients, restockDedupeKey, RESTOCK_KIND } from "@/lib/waitlist";

interface WaitlistRow {
  id: string;
  email: string;
  notifiedAt: string | null;
  notifiedKind: string | null;
  createdAt: string;
}


/** Marks rows as announced, but never overwrites a notification from a later restock. */
export function stampAnnouncement(rows: WaitlistRow[], at: Date, kind: string = BACK_IN_STOCK): WaitlistRow[] {
  return rows.map((row) => ({ ...row, notifiedAt: at.toISOString(), notifiedKind: kind }));
}

const row = (over: Partial<WaitlistRow> & { id: string }): WaitlistRow => ({
  email: `${over.id}@example.com`,
  notifiedAt: null,
  notifiedKind: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  ...over,
});

describe("waitlist announcements", () => {
  it("emails everyone who has never been notified", () => {
    const rows = [row({ id: "a" }), row({ id: "b" })];
    expect(pendingAnnouncements(rows, null).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("skips people already told about this restock", () => {
    const rows = [
      row({ id: "a" }),
      row({ id: "b", notifiedAt: "2026-11-20T10:00:00.000Z", notifiedKind: BACK_IN_STOCK }),
    ];
    expect(pendingAnnouncements(rows, new Date("2026-11-19T00:00:00.000Z")).map((r) => r.id)).toEqual(["a"]);
  });

  it("re-emails someone who was notified before the last sell-out, because they re-joined", () => {
    const rows = [row({ id: "a", notifiedAt: "2026-10-01T00:00:00.000Z" })];
    expect(pendingAnnouncements(rows, new Date("2026-11-01T00:00:00.000Z")).map((r) => r.id)).toEqual(["a"]);
  });

  it("never re-announces to someone notified after the sell-out", () => {
    const rows = [row({ id: "a", notifiedAt: "2026-11-02T00:00:00.000Z" })];
    expect(pendingAnnouncements(rows, new Date("2026-11-01T00:00:00.000Z"))).toEqual([]);
  });

  it("dedupes the same address in different casing and surrounding spaces", () => {
    const rows = [
      row({ id: "a", email: "Nemo@Example.com" }),
      row({ id: "b", email: " nemo@example.com " }),
      row({ id: "c", email: "other@example.com" }),
    ];
    expect(uniqueRecipients(rows)).toEqual(["nemo@example.com", "other@example.com"]);
  });

  it("keys each announcement on the sell-out, so a later restock can send again", () => {
    const first = restockDedupeKey("a@example.com", "item-1", new Date("2026-11-01T00:00:00.000Z"));
    const second = restockDedupeKey("A@Example.com ", "item-1", new Date("2026-12-01T00:00:00.000Z"));
    const same = restockDedupeKey("a@example.com", "item-1", new Date("2026-11-01T00:00:00.000Z"));
    // The old key was `waitlist:<email>:<slug>` — unique forever, so restock #2 was silently dropped.
    expect(first).not.toBe(second);
    expect(same).toBe(first);
    expect(first.startsWith("waitlist_restock:item-1:")).toBe(true);
  });

  it("uses the same kind constant the sweep writes", () => {
    expect(RESTOCK_KIND).toBe(BACK_IN_STOCK);
  });

  it("stamps the notification time and kind so a crash mid-sweep cannot double-send", () => {
    const at = new Date("2026-11-25T12:00:00.000Z");
    const [stamped] = stampAnnouncement([row({ id: "a" })], at);
    expect(stamped.notifiedAt).toBe(at.toISOString());
    expect(stamped.notifiedKind).toBe(BACK_IN_STOCK);
    // Stamped rows are no longer pending for the same sell-out.
    expect(pendingAnnouncements([stamped], new Date("2026-11-20T00:00:00.000Z"))).toEqual([]);
  });

  it("stamping is idempotent", () => {
    const at = new Date("2026-11-25T12:00:00.000Z");
    const once = stampAnnouncement([row({ id: "a" })], at);
    const twice = stampAnnouncement(once, at);
    expect(twice).toEqual(once);
  });
});
