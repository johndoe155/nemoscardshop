import { describe, expect, it } from "vitest";
import { galleryData, applyFoilOverrides } from "@/data/gallery";
import {
  DEFAULT_FILTERS,
  activeFilterCount,
  countByFoil,
  filterAndSort,
  matchesFilters,
  rowsFromSources,
  type GalleryRow,
} from "@/lib/gallery/assets";
import { buildMarqueeEntries, isMarqueeCardId, launchFoilOf } from "@/lib/gallery/marquee";
import { defaultPriceLabel } from "@/lib/gallery/foil";
import { fileSignature, mediaProblem, posterProblem, titleFromFilename } from "@/lib/gallery/media";
import { backoffMs, isRetryableStatus, runPool } from "@/lib/gallery/pool";
import { galleryBulkSchema, marqueeFoilSchema } from "@/lib/validators";

const item = (over: Partial<GalleryRow>): GalleryRow =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    title: "Chrome Punk",
    collection: "Nemo Archives",
    finish: "holo",
    sub_finish: null,
    type: "1/1",
    media_kind: "image",
    media_url: "https://cdn.example/a.png",
    poster_url: null,
    storage_bucket: "gallery",
    storage_path: "a.png",
    poster_path: null,
    quote: null,
    commissioner: null,
    price_label: "$25",
    year: 2026,
    published: true,
    sort_order: 10,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...over,
  }) as GalleryRow;

describe("marquee foil edits", () => {
  it("returns the launch data untouched when there are no overrides", () => {
    const out = applyFoilOverrides(galleryData, {});
    expect(out).toHaveLength(galleryData.length);
    out.forEach((card, i) => expect(card).toBe(galleryData[i]));
  });

  it("changes only the card that was edited and ignores unknown ids and foils", () => {
    const target = galleryData[0];
    const other: typeof target.style = target.style === "star" ? "base" : "star";
    const out = applyFoilOverrides(galleryData, { [target.id]: other, nope: "holo", [galleryData[1].id]: "rainbow" as never });
    expect(out[0].style).toBe(other);
    expect(out[0].image).toBe(target.image);
    expect(out[1]).toBe(galleryData[1]);
  });

  it("builds admin entries with the launch foil, the edit and the replaced image", () => {
    const first = galleryData[0];
    const next = first.style === "star" ? "base" : "star";
    const entries = buildMarqueeEntries({ [first.id]: next }, { [first.image]: "https://cdn.example/new.png" });
    expect(entries).toHaveLength(galleryData.length);
    expect(entries[0]).toMatchObject({ id: first.id, defaultFinish: first.style, finish: next, overridden: true, image: "https://cdn.example/new.png" });
    expect(entries[1].overridden).toBe(false);
    expect(isMarqueeCardId(first.id)).toBe(true);
    expect(isMarqueeCardId("nope")).toBe(false);
    expect(launchFoilOf(first.id)).toBe(first.style);
  });
});

describe("admin list filtering", () => {
  const marquee = buildMarqueeEntries({ [galleryData[0].id]: galleryData[0].style === "star" ? "base" : "star" });
  const rows = rowsFromSources(
    [
      item({ id: "00000000-0000-4000-8000-000000000001", title: "Chrome Punk", finish: "holo", price_label: "$25", sort_order: 20 }),
      item({ id: "00000000-0000-4000-8000-000000000002", title: "Gold Star", finish: "star", price_label: "$99", published: false, sort_order: 10 }),
      item({ id: "00000000-0000-4000-8000-000000000003", title: "Plain Jane", finish: "base", price_label: null, sort_order: 30 }),
      item({ id: "00000000-0000-4000-8000-000000000004", title: "Mystery", finish: "" as never, price_label: "$25", sort_order: 40 }),
    ],
    marquee,
  );

  it("lists gallery rows then marquee rows with one key space", () => {
    expect(rows).toHaveLength(4 + galleryData.length);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });

  it("filters by placement", () => {
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, placement: "gallery" })).toHaveLength(4);
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, placement: "marquee" })).toHaveLength(galleryData.length);
  });

  it("finds unset and unknown foils, and each foil", () => {
    const unset = filterAndSort(rows, { ...DEFAULT_FILTERS, foil: "unset" });
    expect(unset.map((r) => r.title)).toEqual(["Mystery"]);
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, foil: "star", placement: "gallery" }).map((r) => r.title)).toEqual(["Gold Star"]);
  });

  it("finds missing, default and custom prices on gallery images only", () => {
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, price: "missing" }).map((r) => r.title)).toEqual(["Plain Jane"]);
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, price: "custom" }).map((r) => r.title)).toEqual(["Gold Star"]);
    const defaults = filterAndSort(rows, { ...DEFAULT_FILTERS, price: "default" }).map((r) => r.title);
    expect(defaults).toContain("Chrome Punk");
    expect(defaults).not.toContain("Gold Star");
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, price: "missing" }).every((r) => r.source === "gallery")).toBe(true);
  });

  it("filters by status, treating marquee cards as live", () => {
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, status: "draft" }).map((r) => r.title)).toEqual(["Gold Star"]);
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, status: "live", placement: "marquee" })).toHaveLength(galleryData.length);
  });

  it("searches every word across title, collection and price", () => {
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, query: "chrome archives" }).map((r) => r.title)).toEqual(["Chrome Punk"]);
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, query: "$99" }).map((r) => r.title)).toEqual(["Gold Star"]);
    expect(filterAndSort(rows, { ...DEFAULT_FILTERS, query: "zzzz" })).toHaveLength(0);
  });

  it("sorts gallery rows by showcase order, newest or title", () => {
    const gallery = { ...DEFAULT_FILTERS, placement: "gallery" as const };
    expect(filterAndSort(rows, gallery).map((r) => r.sortOrder)).toEqual([10, 20, 30, 40]);
    expect(filterAndSort(rows, { ...gallery, sort: "title" }).map((r) => r.title)).toEqual(["Chrome Punk", "Gold Star", "Mystery", "Plain Jane"]);
  });

  it("counts foils including unset, and counts active filters", () => {
    const counts = countByFoil(rows);
    expect(counts.unset).toBe(1);
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(rows.length);
    expect(activeFilterCount(DEFAULT_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...DEFAULT_FILTERS, foil: "star", query: "x", sort: "title" })).toBe(2);
    expect(matchesFilters(rows[0], DEFAULT_FILTERS)).toBe(true);
  });

  it("uses the poster as the thumbnail of a video", () => {
    const [video] = rowsFromSources([item({ media_kind: "video", media_url: "https://cdn.example/v.mp4", poster_url: "https://cdn.example/p.png" })], []);
    expect(video.isVideo).toBe(true);
    expect(video.thumb).toBe("https://cdn.example/p.png");
  });
});

describe("upload validation", () => {
  const file = (name: string, type: string, size: number) => ({ name, type, size });

  it("accepts stills and video within their size limits", () => {
    expect(mediaProblem(file("a.png", "image/png", 2_000_000))).toBeNull();
    expect(mediaProblem(file("a.mp4", "video/mp4", 150 * 1024 * 1024))).toBeNull();
  });

  it("explains a wrong type, an empty file and an oversize file", () => {
    expect(mediaProblem(file("a.heic", "image/heic", 1000))).toMatch(/Unsupported type/);
    expect(mediaProblem(file("a.png", "image/png", 0))).toMatch(/empty/);
    expect(mediaProblem(file("a.png", "image/png", 11 * 1024 * 1024))).toMatch(/Too large/);
    expect(mediaProblem(file("a.mp4", "video/mp4", 201 * 1024 * 1024))).toMatch(/200 MB/);
  });

  it("only takes a still as a poster", () => {
    expect(posterProblem(file("p.png", "image/png", 1000))).toBeNull();
    expect(posterProblem(file("p.mp4", "video/mp4", 1000))).toMatch(/still image/);
  });

  it("derives a title from a filename and never returns less than 2 characters", () => {
    expect(titleFromFilename("chrome_punk-7804.final.PNG")).toBe("chrome punk-7804.final");
    expect(titleFromFilename("a.png")).toBe("Untitled slab");
    expect(fileSignature({ name: "a.png", size: 5, type: "image/png" })).toBe("a.png|5|0");
  });
});

describe("upload queue pool", () => {
  it("never runs more than the limit at once and runs everything", async () => {
    let inFlight = 0;
    let peak = 0;
    const seen: number[] = [];
    await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      seen.push(n);
      inFlight -= 1;
    });
    expect(peak).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("keeps going when one worker throws, and stops starting new ones on request", async () => {
    const done: number[] = [];
    await runPool([1, 2, 3], 1, async (n) => {
      if (n === 1) throw new Error("boom");
      done.push(n);
    });
    expect(done).toEqual([2, 3]);

    const started: number[] = [];
    let stop = false;
    await runPool([1, 2, 3, 4], 1, async (n) => {
      started.push(n);
      if (n === 2) stop = true;
    }, () => stop);
    expect(started).toEqual([1, 2]);
  });

  it("retries only transient statuses, with growing, capped backoff", () => {
    expect(isRetryableStatus(503)).toBe(true);
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(400)).toBe(false);
    expect(isRetryableStatus(403)).toBe(false);
    expect(backoffMs(0)).toBeLessThan(backoffMs(1));
    expect(backoffMs(20)).toBe(8000);
  });
});

describe("bulk request schemas", () => {
  const id = "00000000-0000-4000-8000-000000000001";

  it("needs ids and something to change", () => {
    expect(galleryBulkSchema.safeParse({ ids: [id], finish: "star" }).success).toBe(true);
    expect(galleryBulkSchema.safeParse({ ids: [id], published: false }).success).toBe(true);
    expect(galleryBulkSchema.safeParse({ ids: [id] }).success).toBe(false);
    expect(galleryBulkSchema.safeParse({ ids: [], finish: "star" }).success).toBe(false);
    expect(galleryBulkSchema.safeParse({ ids: ["nope"], finish: "star" }).success).toBe(false);
  });

  it("rejects unknown foils and price modes and oversize batches", () => {
    expect(galleryBulkSchema.safeParse({ ids: [id], finish: "rainbow" }).success).toBe(false);
    expect(galleryBulkSchema.safeParse({ ids: [id], finish: "star", priceMode: "yolo" }).success).toBe(false);
    expect(galleryBulkSchema.safeParse({ ids: Array.from({ length: 201 }, () => id), finish: "star" }).success).toBe(false);
  });

  it("accepts a marquee foil or null (reset) and nothing else", () => {
    expect(marqueeFoilSchema.safeParse({ ids: ["001"], finish: "holo" }).success).toBe(true);
    expect(marqueeFoilSchema.safeParse({ ids: ["001"], finish: null }).success).toBe(true);
    expect(marqueeFoilSchema.safeParse({ ids: ["001"], finish: "rainbow" }).success).toBe(false);
    expect(marqueeFoilSchema.safeParse({ ids: [], finish: "holo" }).success).toBe(false);
    expect(defaultPriceLabel("holo")).toMatch(/^\$\d+/);
  });
});
