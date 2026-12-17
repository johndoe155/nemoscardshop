import { describe, expect, it } from "vitest";
import { runJobsSequentially } from "@/lib/jobs/runner";

/**
 * The daily cron chains every scheduled job off one Vercel Hobby invocation. These cases pin the
 * rules that make that safe: order, isolation, and the time budget.
 */

function clock(steps: number[]) {
  let i = 0;
  return () => steps[Math.min(i++, steps.length - 1)];
}

describe("runJobsSequentially", () => {
  it("runs jobs in the order given", async () => {
    const order: string[] = [];
    const jobs = ["retention", "maintenance", "email"].map((name) => ({
      name,
      run: async () => {
        order.push(name);
        return name;
      },
    }));
    const outcomes = await runJobsSequentially(jobs, { budgetMs: 1_000 });
    expect(order).toEqual(["retention", "maintenance", "email"]);
    expect(outcomes.map((o) => o.status)).toEqual(["ok", "ok", "ok"]);
  });

  it("keeps going after a job throws, and reports the error", async () => {
    const ran: string[] = [];
    const outcomes = await runJobsSequentially(
      [
        { name: "retention", run: async () => { ran.push("retention"); throw new Error("storage down"); } },
        { name: "email", run: async () => { ran.push("email"); return 1; } },
      ],
      { budgetMs: 1_000 }
    );
    expect(ran).toEqual(["retention", "email"]);
    expect(outcomes[0]).toMatchObject({ name: "retention", status: "failed", error: "storage down" });
    expect(outcomes[1]).toMatchObject({ name: "email", status: "ok", result: 1 });
  });

  it("stringifies non-Error throwables", async () => {
    const [outcome] = await runJobsSequentially(
      [{ name: "x", run: async () => { throw "boom"; } }],
      { budgetMs: 1_000 }
    );
    expect(outcome).toMatchObject({ status: "failed", error: "boom" });
  });

  it("skips jobs that would start after the time budget is spent", async () => {
    // batchStart=0; first job starts at 0 (within budget) and ends at 500; second check at 500.
    const outcomes = await runJobsSequentially(
      [
        { name: "a", run: async () => "a" },
        { name: "b", run: async () => "b" },
      ],
      { budgetMs: 100, now: clock([0, 0, 500, 500, 500, 500]) }
    );
    expect(outcomes[0].status).toBe("ok");
    expect(outcomes[1]).toMatchObject({ name: "b", status: "skipped", reason: "time budget exhausted" });
  });
});
