"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FormNotice } from "@/components/forms/Field";
import { Select } from "@/components/picker/Select";
import { Checkbox } from "@/components/picker/Checkbox";
import { useConfirm } from "@/components/picker/ConfirmProvider";
import { useToast } from "@/components/admin/ToastProvider";
import {
  FINISH_IDS,
  PRICE_LABEL_MAX,
  defaultPriceLabel,
  foilLabel,
  isFinishId,
  normalizePriceInput,
  priceAfterFoilChange,
  priceState,
  type FinishId,
  type MarqueeFoilEntry,
  type PriceChangeMode,
} from "@/lib/gallery/foil";
import {
  DEFAULT_FILTERS,
  activeFilterCount,
  countByFoil,
  filterAndSort,
  galleryKey,
  marqueeKey,
  rowsFromSources,
  type AssetFilters,
  type GalleryRow,
} from "@/lib/gallery/assets";
import { AssetRowView, type AssetRowActions } from "./AssetRowView";
import { FOIL_OPTIONS_PLAIN, FOIL_OPTIONS_WITH_PRICE } from "./FoilPriceControls";
import { GalleryItemEditor, INPUT_CLASS } from "./GalleryItemEditor";
import { UploadPanel } from "./UploadPanel";

const PAGE_SIZE = 60;
/** The API takes at most this many ids per bulk request; bigger selections are sent in chunks. */
const BULK_CHUNK = 200;

const chunk = <T,>(list: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

async function api<T>(url: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers: json !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: json !== undefined ? JSON.stringify(json) : undefined,
    });
  } catch {
    throw new Error("Couldn’t reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message ?? "That didn’t save. Try again.");
  return data as T;
}

interface BulkSummary {
  updated: number;
  unchanged: number;
  priceUpdated: number;
  customKept: number;
  missing: number;
}

const PRICE_MODE_OPTIONS = [
  { value: "sync", label: "Follow foil, keep custom prices", hint: "Recommended" },
  { value: "sync-all", label: "Reset every price to the foil default" },
  { value: "keep", label: "Leave price tags alone" },
] as const;

const PLACEMENT_OPTIONS = [
  { value: "all", label: "Marquee + gallery" },
  { value: "gallery", label: "Gallery only" },
  { value: "marquee", label: "Marquee only" },
];
const PRICE_FILTER_OPTIONS = [
  { value: "all", label: "Any price" },
  { value: "missing", label: "No price tag" },
  { value: "default", label: "Foil default" },
  { value: "custom", label: "Custom price" },
];
const STATUS_OPTIONS = [
  { value: "all", label: "Live + draft" },
  { value: "live", label: "Live" },
  { value: "draft", label: "Draft" },
];
const SORT_OPTIONS = [
  { value: "showcase", label: "Showcase order" },
  { value: "newest", label: "Newest first" },
  { value: "title", label: "Title A–Z" },
];

const FILTER_LABEL = "block text-[9px] uppercase tracking-wider text-[#F5F3EF]/45 mb-1";

export function GalleryAdminManager({
  initialItems,
  initialMarquee,
  marqueeReady = true,
}: {
  initialItems: GalleryRow[];
  initialMarquee: MarqueeFoilEntry[];
  /** False when the marquee foil-tag table is missing (migration not applied): marquee rows stay read-only. */
  marqueeReady?: boolean;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();

  const [items, setItems] = useState<GalleryRow[]>(initialItems);
  const [marquee, setMarquee] = useState<MarqueeFoilEntry[]>(initialMarquee);
  const [filters, setFilters] = useState<AssetFilters>(DEFAULT_FILTERS);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [limitState, setLimitState] = useState({ sig: "", n: PAGE_SIZE });

  // Bulk bar controls
  const [bulkFoil, setBulkFoil] = useState<FinishId | "">("");
  const [priceMode, setPriceMode] = useState<PriceChangeMode>("sync");

  const anchor = useRef<string | null>(null);
  /** Per-row promise chain: two quick edits to one row reach the server in the order they were made. */
  const chains = useRef(new Map<string, Promise<unknown>>());

  /* ───────────── derived list ───────────── */

  const allRows = useMemo(() => rowsFromSources(items, marquee), [items, marquee]);
  const rowByKey = useMemo(() => new Map(allRows.map((row) => [row.key, row])), [allRows]);
  const filtered = useMemo(() => filterAndSort(allRows, filters), [allRows, filters]);
  const foilCounts = useMemo(() => countByFoil(allRows), [allRows]);

  const signature = JSON.stringify(filters);
  const shownCount = limitState.sig === signature ? limitState.n : PAGE_SIZE;
  const visible = filtered.slice(0, shownCount);

  // Selection only ever acts on what the current filters show, so nothing hidden is changed by accident.
  const selectedRows = useMemo(() => filtered.filter((row) => selected.has(row.key)), [filtered, selected]);
  const selectedGallery = selectedRows.filter((row) => row.source === "gallery");
  const selectedMarquee = selectedRows.filter((row) => row.source === "marquee");
  const allSelected = filtered.length > 0 && selectedRows.length === filtered.length;
  const customInSelection = selectedGallery.filter((row) => priceState(row.finish, row.price) === "custom").length;

  const galleryCount = items.length;
  const filterCount = activeFilterCount(filters);

  /* ───────────── small state helpers ───────────── */

  const setFilter = <K extends keyof AssetFilters>(key: K, value: AssetFilters[K]) => setFilters((f) => ({ ...f, [key]: value }));

  const setBusy = (key: string, on: boolean) =>
    setBusyKeys((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const serial = <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
    const previous = chains.current.get(key) ?? Promise.resolve();
    const run = previous.then(fn);
    chains.current.set(
      key,
      run.catch(() => undefined),
    );
    return run;
  };

  const patchLocal = (id: string, patch: Partial<GalleryRow>) => setItems((list) => list.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const mergeRows = (updated: GalleryRow[]) => {
    if (updated.length === 0) return;
    const byId = new Map(updated.map((row) => [row.id, row]));
    setItems((list) => list.map((it) => byId.get(it.id) ?? it));
  };
  const patchMarquee = (ids: readonly string[], fn: (card: MarqueeFoilEntry) => MarqueeFoilEntry) => {
    const set = new Set(ids);
    setMarquee((list) => list.map((card) => (set.has(card.id) ? fn(card) : card)));
  };

  /** Best-effort reload of the gallery list after a request that may have half-applied. */
  const resync = async () => {
    try {
      const data = await api<{ items: GalleryRow[] }>("/api/admin/gallery");
      setItems(data.items);
    } catch {
      /* the original error is already on screen */
    }
  };

  const saveGalleryItem = (item: GalleryRow, body: Record<string, unknown>) =>
    serial(galleryKey(item.id), async () => (await api<{ item: GalleryRow }>(`/api/admin/gallery/${item.id}`, { method: "PATCH", json: body })).item);

  /* ───────────── inline edits ───────────── */

  const setMarqueeFoil = async (ids: readonly string[], finish: FinishId | null): Promise<boolean> => {
    const before = new Map(marquee.filter((c) => ids.includes(c.id)).map((c) => [c.id, c]));
    // Optimistic: the dropdown shows the new foil at once and is rolled back if the save fails.
    patchMarquee(ids, (card) => ({ ...card, finish: finish ?? card.defaultFinish, overridden: finish !== null && finish !== card.defaultFinish }));
    ids.forEach((id) => setBusy(marqueeKey(id), true));
    try {
      for (const part of chunk(ids, BULK_CHUNK)) {
        const data = await api<{ cards: Array<{ id: string; finish: FinishId; overridden: boolean }> }>("/api/admin/marquee-foil", {
          method: "PATCH",
          json: { ids: part, finish },
        });
        const stored = new Map(data.cards.map((c) => [c.id, c]));
        patchMarquee(part, (card) => ({ ...card, finish: stored.get(card.id)?.finish ?? card.finish, overridden: stored.get(card.id)?.overridden ?? card.overridden }));
      }
      return true;
    } catch (err) {
      patchMarquee(ids, (card) => before.get(card.id) ?? card);
      toast.show({ tone: "error", title: "Marquee foil not saved", body: (err as Error).message });
      return false;
    } finally {
      ids.forEach((id) => setBusy(marqueeKey(id), false));
    }
  };

  const changeFoil = async (key: string, next: FinishId) => {
    const row = rowByKey.get(key);
    if (!row || row.finish === next) return;

    if (row.source === "marquee") {
      const ok = await setMarqueeFoil([row.id], next);
      if (ok) {
        toast.show({
          tone: "success",
          title: `Marquee foil: ${foilLabel(next)}`,
          body: `${row.title} is live on the home marquee.`,
          // The server stores an override only when it differs from the launch foil, so "back to what it was" is just that foil.
          action: isFinishId(row.finish) ? { label: "Undo", onClick: () => void setMarqueeFoil([row.id], row.finish as FinishId) } : undefined,
          durationMs: 4000,
        });
      }
      return;
    }

    const item = items.find((it) => it.id === row.id);
    if (!item) return;
    // The price follows the foil unless it is a custom price (see lib/gallery/foil.ts).
    const decision = priceAfterFoilChange(item.finish, next, item.price_label, "sync");
    const patch: Partial<GalleryRow> = { finish: next, ...(next !== "base" ? { sub_finish: null } : {}), ...(decision.changed ? { price_label: decision.price } : {}) };
    patchLocal(item.id, patch);
    setBusy(key, true);
    try {
      const updated = await saveGalleryItem(item, { finish: next, ...(decision.changed ? { priceLabel: decision.price ?? "" } : {}) });
      mergeRows([updated]);
      const defaultPrice = defaultPriceLabel(next);
      toast.show({
        tone: "success",
        title: `${item.title}: ${foilLabel(next)}`,
        body: decision.changed
          ? `Price tag ${item.price_label ? `${item.price_label} → ` : "set to "}${decision.price}.`
          : decision.keptCustom
            ? `Custom price ${item.price_label} kept. The ${foilLabel(next)} default is ${defaultPrice}.`
            : undefined,
        action: decision.keptCustom
          ? { label: `Use ${defaultPrice}`, onClick: () => void commitPrice(key, defaultPrice, next) }
          : { label: "Undo", onClick: () => void undoFoil(item) },
        durationMs: decision.keptCustom ? 8000 : 5000,
      });
    } catch (err) {
      patchLocal(item.id, { finish: item.finish, sub_finish: item.sub_finish, price_label: item.price_label });
      toast.show({ tone: "error", title: "Foil not saved", body: (err as Error).message });
    } finally {
      setBusy(key, false);
    }
  };

  /** Puts a gallery item back to the foil and price it had before an inline change. */
  const undoFoil = async (item: GalleryRow) => {
    const key = galleryKey(item.id);
    patchLocal(item.id, { finish: item.finish, sub_finish: item.sub_finish, price_label: item.price_label });
    setBusy(key, true);
    try {
      mergeRows([await saveGalleryItem(item, { finish: item.finish, priceLabel: item.price_label ?? "" })]);
      toast.show({ tone: "info", title: "Change undone", body: `${item.title} is back to ${foilLabel(item.finish)}${item.price_label ? ` at ${item.price_label}` : ""}.`, durationMs: 3000 });
    } catch (err) {
      await resync();
      toast.show({ tone: "error", title: "Couldn’t undo", body: (err as Error).message });
    } finally {
      setBusy(key, false);
    }
  };

  /**
   * Saves a price tag. `foil` is passed by the "Use $40" toast action, which runs after the row's
   * foil changed, so the saved-price message compares against the new foil, not a stale one.
   */
  const commitPrice = async (key: string, text: string, foil?: FinishId) => {
    const row = rowByKey.get(key);
    if (!row || row.source !== "gallery") return;
    const item = items.find((it) => it.id === row.id);
    if (!item) return;

    const price = normalizePriceInput(text);
    if (price && price.length > PRICE_LABEL_MAX) {
      toast.show({ tone: "error", title: "Price tag too long", body: `The price tag can be at most ${PRICE_LABEL_MAX} characters.` });
      return;
    }
    if (!foil && (price ?? "") === (normalizePriceInput(item.price_label ?? "") ?? "")) return;

    patchLocal(item.id, { price_label: price });
    setBusy(key, true);
    try {
      mergeRows([await saveGalleryItem(item, { priceLabel: price ?? "" })]);
      const shownFoil = foil ?? item.finish;
      const state = priceState(shownFoil, price);
      toast.show({
        tone: "success",
        title: price ? "Price tag saved" : "Price tag cleared",
        body: price
          ? `${item.title}: ${price}${state === "custom" ? `, a custom price (${foilLabel(shownFoil)} default is ${defaultPriceLabel(shownFoil as FinishId)}).` : "."}`
          : item.title,
        durationMs: 3000,
      });
    } catch (err) {
      patchLocal(item.id, { price_label: item.price_label });
      toast.show({ tone: "error", title: "Price not saved", body: (err as Error).message });
    } finally {
      setBusy(key, false);
    }
  };

  const useDefaultPrice = (key: string) => {
    const row = rowByKey.get(key);
    if (!row || !isFinishId(row.finish)) return;
    void commitPrice(key, defaultPriceLabel(row.finish));
  };

  const resetMarquee = (key: string) => {
    const row = rowByKey.get(key);
    if (!row || row.source !== "marquee") return;
    void setMarqueeFoil([row.id], null).then((ok) => {
      if (ok) toast.show({ tone: "success", title: `Back to ${foilLabel(row.launchFinish)}`, body: `${row.title} uses its original marquee foil again.`, durationMs: 3000 });
    });
  };

  const togglePublished = async (key: string) => {
    const row = rowByKey.get(key);
    if (!row || row.source !== "gallery") return;
    const item = items.find((it) => it.id === row.id);
    if (!item) return;
    const next = !item.published;
    patchLocal(item.id, { published: next });
    setBusy(key, true);
    try {
      mergeRows([await saveGalleryItem(item, { published: next })]);
      toast.show({ tone: "success", title: next ? "Published" : "Unpublished", body: next ? `${item.title} is live in the gallery.` : `${item.title} is now a draft.`, durationMs: 3000 });
    } catch (err) {
      patchLocal(item.id, { published: item.published });
      toast.show({ tone: "error", title: "Couldn’t change that", body: (err as Error).message });
    } finally {
      setBusy(key, false);
    }
  };

  const deleteItem = async (key: string) => {
    const row = rowByKey.get(key);
    if (!row || row.source !== "gallery") return;
    const ok = await confirm({
      title: "Delete from showcase?",
      body: `“${row.title}” will be removed from the gallery.`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(key, true);
    try {
      await api(`/api/admin/gallery/${row.id}`, { method: "DELETE" });
      setItems((list) => list.filter((it) => it.id !== row.id));
      setEditingKey((k) => (k === key ? null : k));
      toast.show({ tone: "success", title: "Deleted", body: `${row.title} was removed from the gallery.`, durationMs: 3500 });
      router.refresh();
    } catch (err) {
      toast.show({ tone: "error", title: "Couldn’t delete that", body: (err as Error).message });
    } finally {
      setBusy(key, false);
    }
  };

  /* ───────────── selection ───────────── */

  const toggleSelect = (key: string, shiftKey: boolean) => {
    const next = new Set(selected);
    const from = anchor.current;
    if (shiftKey && from && from !== key) {
      // Shift-click selects (or clears) the whole run between the last click and this one.
      const keys = filtered.map((row) => row.key);
      const a = keys.indexOf(from);
      const b = keys.indexOf(key);
      if (a >= 0 && b >= 0) {
        const turnOn = !selected.has(key);
        for (let i = Math.min(a, b); i <= Math.max(a, b); i += 1) {
          if (turnOn) next.add(keys[i]);
          else next.delete(keys[i]);
        }
      }
    } else if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    anchor.current = key;
    setSelected(next);
  };

  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(filtered.map((row) => row.key)));
  const clearSelection = () => {
    anchor.current = null;
    setSelected(new Set());
  };

  /* ───────────── bulk actions ───────────── */

  const runGalleryBulk = async (ids: string[], body: Record<string, unknown>): Promise<BulkSummary> => {
    const total: BulkSummary = { updated: 0, unchanged: 0, priceUpdated: 0, customKept: 0, missing: 0 };
    for (const part of chunk(ids, BULK_CHUNK)) {
      const data = await api<{ items: GalleryRow[]; summary: BulkSummary }>("/api/admin/gallery/bulk", { method: "PATCH", json: { ids: part, ...body } });
      mergeRows(data.items);
      for (const k of Object.keys(total) as Array<keyof BulkSummary>) total[k] += data.summary[k];
    }
    return total;
  };

  const applyBulkFoil = async () => {
    if (!bulkFoil || selectedRows.length === 0 || bulkBusy) return;
    const finish = bulkFoil;
    const willOverwrite = priceMode === "sync-all" && selectedGallery.some((row) => priceState(row.finish, row.price) === "custom");
    if (willOverwrite) {
      const ok = await confirm({
        title: "Overwrite custom prices?",
        body: `${customInSelection} of the selected gallery ${customInSelection === 1 ? "image has" : "images have"} a custom price tag. Every selected price tag will be set to the ${foilLabel(finish)} default (${defaultPriceLabel(finish)}). Choose “Follow foil, keep custom prices” to protect them.`,
        confirmLabel: "Overwrite prices",
        tone: "danger",
      });
      if (!ok) return;
    }

    setBulkBusy(true);
    const marqueeIds = selectedMarquee.map((row) => row.id);
    const galleryIds = selectedGallery.map((row) => row.id);
    const [galleryResult, marqueeResult] = await Promise.allSettled([
      galleryIds.length > 0 ? runGalleryBulk(galleryIds, { finish, priceMode }) : Promise.resolve(null),
      marqueeIds.length > 0 ? setMarqueeFoil(marqueeIds, finish) : Promise.resolve(true),
    ]);
    setBulkBusy(false);

    const failures: string[] = [];
    if (galleryResult.status === "rejected") {
      failures.push(`Gallery: ${(galleryResult.reason as Error).message}`);
      await resync();
    }
    if (marqueeResult.status === "fulfilled" && marqueeResult.value === false) failures.push("Marquee: not saved (see the message above).");
    if (marqueeResult.status === "rejected") failures.push(`Marquee: ${(marqueeResult.reason as Error).message}`);

    const summary = galleryResult.status === "fulfilled" ? galleryResult.value : null;
    const marqueeOk = marqueeIds.length > 0 && marqueeResult.status === "fulfilled" && marqueeResult.value === true;
    const lines: string[] = [];
    if (summary) {
      lines.push(`${summary.updated} gallery ${summary.updated === 1 ? "image" : "images"} updated${summary.unchanged ? `, ${summary.unchanged} already ${foilLabel(finish)}` : ""}.`);
      if (summary.priceUpdated) lines.push(`${summary.priceUpdated} price ${summary.priceUpdated === 1 ? "tag" : "tags"} set to ${defaultPriceLabel(finish)}.`);
      if (summary.customKept) lines.push(`${summary.customKept} custom ${summary.customKept === 1 ? "price" : "prices"} kept.`);
      if (summary.missing) lines.push(`${summary.missing} no longer ${summary.missing === 1 ? "exists" : "exist"}.`);
    }
    if (marqueeOk) lines.push(`${marqueeIds.length} marquee ${marqueeIds.length === 1 ? "image" : "images"} updated.`);

    if (failures.length > 0) {
      toast.show({ tone: "error", title: "Some changes didn’t save", body: [...failures, ...lines].join(" "), durationMs: 12000 });
    } else {
      toast.show({ tone: "success", title: `Foil set to ${foilLabel(finish)}`, body: lines.join(" "), durationMs: 7000 });
      clearSelection();
      setBulkFoil("");
      router.refresh();
    }
  };

  const applyBulkPublished = async (published: boolean) => {
    if (selectedGallery.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const result = await runGalleryBulk(selectedGallery.map((row) => row.id), { published });
      toast.show({
        tone: "success",
        title: published ? "Published" : "Unpublished",
        body: `${result.updated} ${result.updated === 1 ? "image" : "images"} ${published ? "live in the gallery" : "set to draft"}${result.unchanged ? `, ${result.unchanged} already were` : ""}.`,
        durationMs: 5000,
      });
      clearSelection();
      router.refresh();
    } catch (err) {
      await resync();
      toast.show({ tone: "error", title: "Couldn’t change those", body: (err as Error).message });
    } finally {
      setBulkBusy(false);
    }
  };

  /* ───────────── uploads ───────────── */

  const onCreated = (item: GalleryRow) =>
    setItems((list) => (list.some((it) => it.id === item.id) ? list : [...list, item]));

  /* ───────────── row actions (stable identity so unchanged rows do not re-render) ───────────── */

  const handlers = { toggleSelect, changeFoil, commitPrice, useDefaultPrice, resetMarquee, togglePublished, deleteItem, toggleEdit: (key: string) => setEditingKey((k) => (k === key ? null : key)) };
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  const actions = useMemo<AssetRowActions>(
    () => ({
      onToggleSelect: (key, shiftKey) => handlersRef.current.toggleSelect(key, shiftKey),
      onFoilChange: (key, next) => void handlersRef.current.changeFoil(key, next),
      onPriceCommit: (key, text) => void handlersRef.current.commitPrice(key, text),
      onUseDefaultPrice: (key) => handlersRef.current.useDefaultPrice(key),
      onResetMarquee: (key) => handlersRef.current.resetMarquee(key),
      onTogglePublished: (key) => void handlersRef.current.togglePublished(key),
      onEdit: (key) => handlersRef.current.toggleEdit(key),
      onDelete: (key) => void handlersRef.current.deleteItem(key),
    }),
    [],
  );

  /* ───────────── render ───────────── */

  const foilFilterOptions = [
    { value: "all", label: "All foil types", hint: String(allRows.length) },
    { value: "unset", label: "Unset / unknown", hint: String(foilCounts.unset) },
    ...FINISH_IDS.map((id) => ({ value: id, label: foilLabel(id), hint: String(foilCounts[id]) })),
  ];

  const editingItem = editingKey ? items.find((it) => galleryKey(it.id) === editingKey) : undefined;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[380px_minmax(0,1fr)] gap-8 items-start">
      <UploadPanel
        onCreated={onCreated}
        onBatchFinished={() => {
          router.refresh();
        }}
      />

      <section className="space-y-4 min-w-0" aria-labelledby="showcase-heading">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 id="showcase-heading" className="font-display font-bold text-[18px] uppercase tracking-tight">
            Foil Tags &amp; Showcase ({allRows.length})
          </h2>
          <p className="font-mono text-[10px] uppercase tracking-wider text-[#F5F3EF]/40 tabular">
            {galleryCount} gallery • {marquee.length} marquee
          </p>
        </div>

        {!marqueeReady ? (
          <FormNotice tone="info" title="Marquee foil tags aren’t set up yet">
            Run the latest database migration (<span className="font-mono text-[12px]">20261213000000_foil_tags_and_gallery_order</span>) to edit the foil type of marquee images. Gallery images work as usual.
          </FormNotice>
        ) : null}

        {/* Filters */}
        <div className="p-3 bg-[#0F0F0F] border border-[#1A1A1A] font-mono text-[12px] space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            <div className="col-span-2 md:col-span-2">
              <label htmlFor="asset-search" className={FILTER_LABEL}>Search</label>
              <input
                id="asset-search"
                type="search"
                value={filters.query}
                onChange={(e) => setFilter("query", e.target.value)}
                placeholder="Title, collection, price…"
                autoComplete="off"
                className={`${INPUT_CLASS} h-10`}
              />
            </div>
            <div>
              <label htmlFor="asset-placement" className={FILTER_LABEL}>Placement</label>
              <Select id="asset-placement" size="compact" value={filters.placement} onValueChange={(v) => setFilter("placement", v as AssetFilters["placement"])} options={PLACEMENT_OPTIONS} panelMinWidth={176} />
            </div>
            <div>
              <label htmlFor="asset-foil" className={FILTER_LABEL}>Foil type</label>
              <Select id="asset-foil" size="compact" value={filters.foil} onValueChange={(v) => setFilter("foil", v as AssetFilters["foil"])} options={foilFilterOptions} panelMinWidth={190} />
            </div>
            <div>
              <label htmlFor="asset-price" className={FILTER_LABEL}>Price tag</label>
              <Select id="asset-price" size="compact" value={filters.price} onValueChange={(v) => setFilter("price", v as AssetFilters["price"])} options={PRICE_FILTER_OPTIONS} panelMinWidth={176} />
            </div>
            <div>
              <label htmlFor="asset-status" className={FILTER_LABEL}>Status</label>
              <Select id="asset-status" size="compact" value={filters.status} onValueChange={(v) => setFilter("status", v as AssetFilters["status"])} options={STATUS_OPTIONS} panelMinWidth={160} />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-[10px] uppercase tracking-wider text-[#F5F3EF]/50">
              <label className="flex items-center gap-2 cursor-pointer">
                <Checkbox checked={allSelected} onCheckedChange={toggleAll} disabled={filtered.length === 0} label="Select every image that matches the filters" />
                <span className="tabular">
                  {selectedRows.length > 0 ? `${selectedRows.length} selected` : `Select all ${filtered.length}`}
                </span>
              </label>
              <span aria-live="polite" className="tabular text-[#F5F3EF]/35">
                Showing {Math.min(visible.length, filtered.length)} of {filtered.length}
                {filterCount > 0 ? ` (${allRows.length} total)` : ""}
              </span>
              {filterCount > 0 ? (
                <button type="button" onClick={() => setFilters((f) => ({ ...DEFAULT_FILTERS, sort: f.sort }))} className="text-[#FF4D00] hover:text-white transition-colors">
                  Reset filters
                </button>
              ) : null}
            </div>
            <div className="w-[170px]">
              <Select size="compact" label="Sort by" value={filters.sort} onValueChange={(v) => setFilter("sort", v as AssetFilters["sort"])} options={SORT_OPTIONS} panelMinWidth={170} />
            </div>
          </div>
        </div>

        {/* Bulk bar */}
        {selectedRows.length > 0 ? (
          <div role="region" aria-label="Bulk actions" className="sticky top-2 z-20 p-3 bg-[#111] border border-[#FF4D00]/40 shadow-[0_8px_30px_rgba(0,0,0,0.5)] font-mono text-[12px] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[10px] uppercase tracking-wider text-[#F5F3EF]/70 tabular">
                <span className="text-[#FF4D00] font-bold">{selectedRows.length} selected</span>
                {` • ${selectedGallery.length} gallery • ${selectedMarquee.length} marquee`}
              </div>
              <button type="button" onClick={clearSelection} className="text-[10px] uppercase tracking-wider text-[#F5F3EF]/60 hover:text-white transition-colors">
                Clear selection
              </button>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-[170px]">
                <label htmlFor="bulk-foil" className={FILTER_LABEL}>Set foil type to</label>
                <Select
                  id="bulk-foil"
                  size="compact"
                  value={bulkFoil}
                  onValueChange={(v) => isFinishId(v) && setBulkFoil(v)}
                  options={selectedGallery.length > 0 ? FOIL_OPTIONS_WITH_PRICE : FOIL_OPTIONS_PLAIN}
                  placeholder="Choose a foil…"
                  panelMinWidth={176}
                  disabled={bulkBusy}
                />
              </div>
              <div className="w-[260px]">
                <label htmlFor="bulk-price-mode" className={FILTER_LABEL}>Price tags (gallery images)</label>
                <Select
                  id="bulk-price-mode"
                  size="compact"
                  value={priceMode}
                  onValueChange={(v) => setPriceMode(v as PriceChangeMode)}
                  options={PRICE_MODE_OPTIONS}
                  panelMinWidth={280}
                  disabled={bulkBusy || selectedGallery.length === 0}
                />
              </div>
              <button
                type="button"
                onClick={applyBulkFoil}
                disabled={!bulkFoil || bulkBusy || (!marqueeReady && selectedGallery.length === 0)}
                className="h-10 px-4 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors disabled:opacity-40"
              >
                {bulkBusy ? "Applying…" : `Apply to ${selectedRows.length}`}
              </button>
              <div className="flex items-center gap-1.5 ml-auto">
                <button type="button" onClick={() => applyBulkPublished(true)} disabled={bulkBusy || selectedGallery.length === 0} className="h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[10px] uppercase text-[#F5F3EF]/70 hover:text-white disabled:opacity-40 transition-colors">
                  Publish
                </button>
                <button type="button" onClick={() => applyBulkPublished(false)} disabled={bulkBusy || selectedGallery.length === 0} className="h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[10px] uppercase text-[#F5F3EF]/70 hover:text-white disabled:opacity-40 transition-colors">
                  Unpublish
                </button>
              </div>
            </div>
            <p className="text-[10px] leading-snug text-[#F5F3EF]/40">
              {selectedMarquee.length > 0 && selectedGallery.length === 0
                ? "Marquee images have a foil tag only, so price settings don’t apply."
                : priceMode === "sync"
                  ? `Gallery price tags that are empty or still at the old foil’s default move to the new foil’s default${customInSelection > 0 ? `; ${customInSelection} custom ${customInSelection === 1 ? "price stays" : "prices stay"} as typed` : ""}.`
                  : priceMode === "sync-all"
                    ? `Every selected gallery price tag is set to the new foil’s default${customInSelection > 0 ? `, including ${customInSelection} custom ${customInSelection === 1 ? "price" : "prices"}` : ""}.`
                    : "Price tags are left exactly as they are."}
              {selectedMarquee.length > 0 && selectedGallery.length > 0 ? " Marquee images only change foil." : ""}
            </p>
          </div>
        ) : null}

        {/* List */}
        {filtered.length === 0 ? (
          <div className="p-8 text-center bg-[#0F0F0F] border border-[#1A1A1A] font-mono text-[12px] text-[#F5F3EF]/50">
            {allRows.length === 0 ? "Nothing here yet. Upload your first slabs on the left." : "No images match these filters."}
            {filterCount > 0 ? (
              <div className="mt-3">
                <button type="button" onClick={() => setFilters((f) => ({ ...DEFAULT_FILTERS, sort: f.sort }))} className="h-9 px-4 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:text-white transition-colors">
                  Reset filters
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <ul className="space-y-2">
            {visible.map((row) => (
              <AssetRowView
                key={row.key}
                row={row}
                selected={selected.has(row.key)}
                busy={busyKeys.has(row.key) || (row.source === "marquee" && !marqueeReady)}
                editing={editingKey === row.key}
                actions={actions}
                editor={
                  editingKey === row.key && editingItem ? (
                    <GalleryItemEditor
                      item={editingItem}
                      onCancel={() => setEditingKey(null)}
                      onSaved={(updated) => {
                        mergeRows([updated]);
                        setEditingKey(null);
                        toast.show({ tone: "success", title: "Saved", body: `${updated.title} is updated${updated.published ? " on the live gallery" : ""}.`, durationMs: 3500 });
                        router.refresh();
                      }}
                    />
                  ) : null
                }
              />
            ))}
          </ul>
        )}

        {filtered.length > visible.length ? (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setLimitState({ sig: signature, n: shownCount + PAGE_SIZE })}
              className="h-10 px-5 border border-[#2A2A2A] bg-[#141414] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:text-white transition-colors tabular"
            >
              Show {Math.min(PAGE_SIZE, filtered.length - visible.length)} more ({filtered.length - visible.length} left)
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
