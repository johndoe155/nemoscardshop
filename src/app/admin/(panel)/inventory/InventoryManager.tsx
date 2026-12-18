"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckboxField, FormNotice } from "@/components/forms/Field";
import { useConfirm } from "@/components/picker/ConfirmProvider";
import { formatCents } from "@/lib/pricing/catalog";
import type { InventoryItemRow } from "@/lib/db/inventory";

interface Draft {
  id?: string;
  sku: string;
  title: string;
  priceDollars: string;
  stock: string;
  published: boolean;
  waitlistOpen: boolean;
}

const EMPTY_DRAFT: Draft = { sku: "", title: "", priceDollars: "", stock: "0", published: false, waitlistOpen: true };

const inputClass = "w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] placeholder:text-[#F5F3EF]/25";
const labelClass = "block text-[10px] uppercase text-[#F5F3EF]/60 mb-1";
const quietButton = "px-2 py-1 bg-[#141414] border border-[#2A2A2A] text-[10px] hover:border-[#FF4D00]/50 disabled:opacity-40";

const apiError = (data: unknown, fallback: string): string =>
  (data as { error?: { message?: string } } | null)?.error?.message ?? fallback;

const available = (item: InventoryItemRow) => Math.max(0, item.stock - item.reserved);

/**
 * Shop stock: the create / edit / delete / price / publish / waitlist controls the catalog needs.
 *
 * The table used to offer three stock steps and nothing else, so `POST`, `PATCH` (by id) and
 * `DELETE /api/admin/inventory` had no caller at all and `/shop` could never list anything. Every
 * control here maps to one audited API call, and none of them is offered to staff: inventory writes
 * are owner-only on the server, and a control that is going to answer 403 should not be on screen.
 */
export function InventoryManager({ initialItems, canManage }: { initialItems: InventoryItemRow[]; canManage: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();

  const [items, setItems] = useState<InventoryItemRow[]>(initialItems);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [stockDrafts, setStockDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const replaceItem = (item: InventoryItemRow) => setItems((current) => current.map((it) => (it.id === item.id ? item : it)));

  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const text = await action();
      setNotice(text);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSetStock = (item: InventoryItemRow, newStock: number) =>
    run(async () => {
      const res = await fetch("/api/admin/inventory", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku: item.sku, stock: newStock }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "Couldn’t update that stock — try again."));
      replaceItem(data.item);
      setStockDrafts((current) => {
        const next = { ...current };
        delete next[item.sku];
        return next;
      });
      const restock = data.restock as { announced?: number } | null | undefined;
      return restock && (restock.announced ?? 0) > 0
        ? `${item.sku} set to ${data.item.stock} on hand, ${restock.announced} waitlist email${restock.announced === 1 ? "" : "s"} queued.`
        : `${item.sku} set to ${data.item.stock} on hand.`;
    });

  const handleApplyStockDraft = (item: InventoryItemRow) => {
    const raw = (stockDrafts[item.sku] ?? "").trim();
    if (raw === "") return;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      setError("Stock needs to be a whole number — zero or more.");
      return;
    }
    void handleSetStock(item, parsed);
  };

  const openEdit = (item: InventoryItemRow) => {
    setError(null);
    setDraft({
      id: item.id,
      sku: item.sku,
      title: item.title,
      priceDollars: (item.price_cents / 100).toFixed(2),
      stock: String(item.stock),
      published: item.published,
      waitlistOpen: item.waitlist_open,
    });
  };

  const handleSaveDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const stock = Number(draft.stock);
    const priceCents = Math.round(Number(draft.priceDollars) * 100);
    if (!draft.sku.trim() || !draft.title.trim()) {
      setError("We need both a SKU and a title.");
      return;
    }
    if (!Number.isInteger(stock) || stock < 0) {
      setError("Stock needs to be a whole number — zero or more.");
      return;
    }
    if (!Number.isFinite(Number(draft.priceDollars)) || !Number.isInteger(priceCents) || priceCents < 0) {
      setError("Enter a price in dollars, e.g. 120.00.");
      return;
    }

    await run(async () => {
      const res = await fetch("/api/admin/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(draft.id ? { id: draft.id } : {}),
          sku: draft.sku.trim(),
          title: draft.title.trim(),
          stock,
          priceCents,
          published: draft.published,
          waitlistOpen: draft.waitlistOpen,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "Couldn’t save that item — try again."));
      const saved = data.item as InventoryItemRow;
      setItems((current) => (draft.id ? current.map((it) => (it.id === saved.id ? saved : it)) : [...current, saved]));
      setDraft(null);
      return draft.id ? `${saved.sku} saved.` : `${saved.sku} added to the catalog.`;
    });
  };

  const handleDelete = async (item: InventoryItemRow) => {
    const ok = await confirm({
      title: `Delete ${item.sku}?`,
      body: `“${item.title}” is removed from the catalog and from /shop. Orders that already contain it keep their line items. This cannot be undone.`,
      confirmLabel: "Delete item",
      tone: "danger",
    });
    if (!ok) return;
    await run(async () => {
      const res = await fetch(`/api/admin/inventory?id=${encodeURIComponent(item.id)}`, { method: "DELETE" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "Couldn’t delete that item — try again."));
      setItems((current) => current.filter((it) => it.id !== item.id));
      return `${item.sku} deleted.`;
    });
  };

  return (
    <div className="space-y-4">
      {error && <FormNotice tone="error" title="That didn’t work">{error}</FormNotice>}
      {notice && <FormNotice tone="success" title="Saved">{notice}</FormNotice>}

      {canManage ? (
        <div className="flex items-center justify-between gap-4">
          <p className="font-mono text-[11px] text-[#F5F3EF]/40">
            Published items appear on /shop with live availability. Sold-out items with the waitlist open take signups.
          </p>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setDraft(EMPTY_DRAFT);
            }}
            disabled={busy}
            className="h-11 px-6 bg-[#FF4D00] text-white font-mono font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors disabled:opacity-40 shrink-0"
          >
            New item
          </button>
        </div>
      ) : (
        <p className="font-mono text-[11px] text-[#F5F3EF]/40">
          Stock, prices and listings are owner-only. You can review availability here; ask an owner to make changes.
        </p>
      )}

      {draft ? (
        <form onSubmit={handleSaveDraft} noValidate className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] space-y-4 font-mono text-[12px]">
          <h2 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans">
            {draft.id ? `Edit ${draft.sku}` : "Add an item"}
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label htmlFor="inv-sku" className={labelClass}>SKU</label>
              <input
                id="inv-sku"
                value={draft.sku}
                onChange={(e) => setDraft({ ...draft, sku: e.target.value })}
                maxLength={40}
                placeholder="NEMO-SLAB-01"
                className={`${inputClass} uppercase`}
              />
            </div>
            <div className="md:col-span-2">
              <label htmlFor="inv-title" className={labelClass}>Title</label>
              <input
                id="inv-title"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                maxLength={120}
                placeholder="Graded 1/1: Chrome Punk"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="inv-price" className={labelClass}>Price (USD)</label>
              <input
                id="inv-price"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={draft.priceDollars}
                onChange={(e) => setDraft({ ...draft, priceDollars: e.target.value })}
                placeholder="120.00"
                className={`${inputClass} tabular`}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
            <div>
              <label htmlFor="inv-stock" className={labelClass}>On hand</label>
              <input
                id="inv-stock"
                type="number"
                inputMode="numeric"
                min="0"
                step="1"
                value={draft.stock}
                onChange={(e) => setDraft({ ...draft, stock: e.target.value })}
                className={`${inputClass} tabular`}
              />
            </div>
            <div className="md:col-span-3 space-y-2">
              <CheckboxField
                id="inv-published"
                label="Published (listed on /shop)"
                checked={draft.published}
                onCheckedChange={(checked) => setDraft({ ...draft, published: checked })}
              />
              <CheckboxField
                id="inv-waitlist"
                label="Waitlist open (sold-out shoppers can ask to be told when it returns)"
                checked={draft.waitlistOpen}
                onCheckedChange={(checked) => setDraft({ ...draft, waitlistOpen: checked })}
              />
            </div>
          </div>

          <div className="flex items-center gap-3 pt-2 border-t border-[#1F1F1F]">
            <button
              type="submit"
              disabled={busy}
              className="h-11 px-8 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors disabled:opacity-40"
            >
              {busy ? "Saving…" : draft.id ? "Save changes" : "Add to catalog"}
            </button>
            <button
              type="button"
              onClick={() => setDraft(null)}
              disabled={busy}
              className="h-11 px-5 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:text-white hover:border-[#FF4D00]/50 transition-colors disabled:opacity-40"
            >
              Cancel
            </button>
            {draft.id ? (
              <p className="text-[10px] text-[#F5F3EF]/40">
                The public URL segment is generated once from the SKU and stays stable when you rename the item.
              </p>
            ) : null}
          </div>
        </form>
      ) : null}

      <div className="overflow-x-auto border border-[#1A1A1A] bg-[#0F0F0F]">
        <table className="w-full text-left font-mono text-[12px]">
          <thead>
            <tr className="border-b border-[#1A1A1A] text-[#F5F3EF]/40 text-[10px] tracking-wider uppercase bg-[#141414]">
              <th className="py-3 px-4">SKU</th>
              <th className="py-3 px-4">Description</th>
              <th className="py-3 px-4">Price</th>
              <th className="py-3 px-4">Listing</th>
              <th className="py-3 px-4">On Hand</th>
              <th className="py-3 px-4">Allocated</th>
              <th className="py-3 px-4">Available</th>
              {canManage ? <th className="py-3 px-4 text-right">Adjust Stock</th> : null}
              {canManage ? <th className="py-3 px-4 text-right">Item</th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1A1A1A]">
            {items.length === 0 ? (
              <tr>
                <td colSpan={canManage ? 9 : 7} className="py-12 text-center text-[#F5F3EF]/40 font-mono text-[11px]">
                  {canManage ? "No stock yet — add the first item to open the shop." : "No stock configured yet."}
                </td>
              </tr>
            ) : (
              items.map((item) => (
                <tr key={item.id} className="hover:bg-[#141414] transition-colors">
                  <td className="py-3 px-4 font-bold text-[#FF4D00]">{item.sku}</td>
                  <td className="py-3 px-4 text-[#F5F3EF]">
                    <div>{item.title}</div>
                    {item.waitlist_count > 0 ? (
                      <div className="text-[10px] text-[#F5F3EF]/40">{item.waitlist_count} on the waitlist</div>
                    ) : null}
                  </td>
                  <td className="py-3 px-4 text-[#F5F3EF] tabular">{formatCents(item.price_cents)}</td>
                  <td className="py-3 px-4">
                    <span
                      className={`px-2 py-0.5 text-[9px] uppercase tracking-wider border ${
                        item.published ? "border-[#00E5FF]/30 bg-[#00E5FF]/10 text-[#00E5FF]" : "border-[#2A2A2A] bg-[#1A1A1A] text-[#F5F3EF]/40"
                      }`}
                    >
                      {item.published ? "Live" : "Draft"}
                    </span>
                    {item.waitlist_open ? (
                      <span className="ml-1 px-2 py-0.5 text-[9px] uppercase tracking-wider border border-[#2A2A2A] text-[#F5F3EF]/50">
                        Waitlist
                      </span>
                    ) : null}
                  </td>
                  <td className="py-3 px-4 font-bold text-[#F5F3EF] tabular">{item.stock}</td>
                  <td className="py-3 px-4 text-[#F5F3EF]/50 tabular">{item.reserved}</td>
                  <td className="py-3 px-4 font-bold text-[#00E5FF] tabular">{available(item)}</td>
                  {canManage ? (
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleSetStock(item, Math.max(0, item.stock - 10))}
                          disabled={busy || item.stock === 0}
                          className={quietButton}
                        >
                          -10
                        </button>
                        <button type="button" onClick={() => handleSetStock(item, item.stock + 10)} disabled={busy} className={quietButton}>
                          +10
                        </button>
                        <button type="button" onClick={() => handleSetStock(item, item.stock + 50)} disabled={busy} className={quietButton}>
                          +50
                        </button>
                        <label htmlFor={`stock-${item.id}`} className="sr-only">
                          Set exact on-hand stock for {item.sku}
                        </label>
                        <input
                          id={`stock-${item.id}`}
                          type="number"
                          inputMode="numeric"
                          min="0"
                          step="1"
                          value={stockDrafts[item.sku] ?? ""}
                          onChange={(e) => setStockDrafts((current) => ({ ...current, [item.sku]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleApplyStockDraft(item);
                            }
                          }}
                          placeholder="Exact"
                          className="w-[72px] h-7 px-2 bg-[#141414] border border-[#2A2A2A] text-[11px] text-[#F5F3EF] tabular placeholder:text-[#F5F3EF]/25"
                        />
                        <button
                          type="button"
                          onClick={() => handleApplyStockDraft(item)}
                          disabled={busy || (stockDrafts[item.sku] ?? "").trim() === ""}
                          className={quietButton}
                        >
                          Set
                        </button>
                      </div>
                    </td>
                  ) : null}
                  {canManage ? (
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button type="button" onClick={() => openEdit(item)} disabled={busy} className={quietButton}>
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(item)}
                          disabled={busy}
                          className="px-2 py-1 bg-[#FF4D00]/10 border border-[#FF4D00]/30 text-[10px] text-[#FF4D00] hover:bg-[#FF4D00]/20 disabled:opacity-40"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
