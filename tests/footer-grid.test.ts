import { describe, expect, it } from "vitest";
import {
  FILL_VARIANTS,
  GRID_ENTER_MS,
  GRID_EXIT_MS,
  GRID_HOLD_MS,
  cellAt,
  cellsAlong,
  fillMarkup,
  gridMetrics,
  retouch,
  startMotion,
  stepMotion,
} from "../src/lib/footerGridCore";

describe("footer grid geometry", () => {
  it("uses whole pixels, keeps the first line inside one cell and centres a cell on the screen", () => {
    for (const [w, h] of [[390, 844], [1920, 1080], [820, 1180], [844, 390]]) {
      const m = gridMetrics(w, h);
      expect(Number.isInteger(m.s) && Number.isInteger(m.ox) && Number.isInteger(m.oy)).toBe(true);
      expect(m.s).toBeGreaterThanOrEqual(44);
      expect(m.s).toBeLessThanOrEqual(84);
      expect(m.ox).toBeGreaterThanOrEqual(0);
      expect(m.ox).toBeLessThan(m.s);
      expect(m.oy).toBeLessThan(m.s);
      const c = cellAt(m, w / 2, h / 2);
      expect(m.ox + c.col * m.s).toBeLessThanOrEqual(w / 2);
      expect(m.ox + (c.col + 1) * m.s).toBeGreaterThan(w / 2);
    }
  });

  it("lights every cell a fast pointer crosses, in order, once each", () => {
    const m = gridMetrics(390, 844);
    const cells = cellsAlong(m, 5, 100, 380, 100);
    const keys = cells.map((c) => `${c.col},${c.row}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(cells.length).toBeGreaterThanOrEqual(Math.floor(375 / m.s));
    for (let i = 1; i < cells.length; i++) expect(cells[i].col).toBe(cells[i - 1].col + 1);
  });
});

describe("footer grid fills", () => {
  it("has well-formed tiles", () => {
    expect(FILL_VARIANTS.length).toBeGreaterThanOrEqual(4);
    for (let v = 0; v < FILL_VARIANTS.length; v++) {
      for (const r of FILL_VARIANTS[v]) {
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(60);
        expect(r.y + r.h).toBeLessThanOrEqual(60);
      }
      expect(fillMarkup(v)).toContain('class="b"');
    }
  });
});

describe("footer grid motion", () => {
  const run = (m: ReturnType<typeof startMotion>, ms: number) => {
    let alive = true;
    for (let t = 0; t < ms && alive; t += 10) alive = stepMotion(m, 10);
    return alive;
  };

  it("wipes in, holds, wipes out and is released", () => {
    const m = startMotion();
    run(m, GRID_ENTER_MS + 20);
    expect(m.phase).toBe("hold");
    expect(m.u).toBe(1);
    run(m, GRID_HOLD_MS + 20);
    expect(m.phase).toBe("out");
    expect(run(m, GRID_EXIT_MS + 20)).toBe(false);
  });

  it("a touch during the hold restarts the hold", () => {
    const m = startMotion();
    run(m, GRID_ENTER_MS + GRID_HOLD_MS / 2);
    retouch(m);
    expect(m.hold).toBe(GRID_HOLD_MS);
    expect(m.phase).toBe("hold");
  });

  it("a touch mid-exit brings the left edge back without a jump, then holds", () => {
    const m = startMotion();
    run(m, GRID_ENTER_MS + GRID_HOLD_MS + 20 + GRID_EXIT_MS / 2);
    const v = m.v;
    expect(m.phase).toBe("out");
    expect(v).toBeGreaterThan(0.2);
    retouch(m);
    expect(m.phase).toBe("back");
    expect(m.v).toBe(v);
    stepMotion(m, 10);
    expect(m.v).toBeLessThan(v);
    run(m, 600);
    expect(m.phase).toBe("hold");
    expect(m.v).toBe(0);
  });

  it("a touch while still wiping in keeps wiping in and holds afresh once it lands", () => {
    const m = startMotion();
    run(m, GRID_ENTER_MS / 2);
    const u = m.u;
    retouch(m);
    expect(m.phase).toBe("in");
    expect(m.u).toBe(u);
  });
});
