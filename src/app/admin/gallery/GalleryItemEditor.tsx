"use client";

import { useState } from "react";
import { FormNotice } from "@/components/forms/Field";
import { Select } from "@/components/picker/Select";
import { YearPicker } from "@/components/picker/YearPicker";
import { FileDrop } from "@/components/picker/FileDrop";
import type { GalleryItemRow } from "@/lib/db/gallery";
import { ACCEPTED_IMAGES, ACCEPTED_MEDIA, isVideoType, mediaProblem, posterProblem } from "@/lib/gallery/media";
import { PRICE_LABEL_MAX, defaultPriceLabel, isFinishId, normalizePriceInput, priceAfterFoilChange } from "@/lib/gallery/foil";
import { FoilSelect, PriceIndicator } from "./FoilPriceControls";
import { uploadToGallery } from "@/lib/gallery/uploadClient";

export const YEAR_MIN = 2015;
export const YEAR_MAX = 2100;

export const EDITION_OPTIONS = [
  { value: "1/1", label: "1/1 Unique" },
  { value: "batch", label: "Batch Run" },
];

export const INPUT_CLASS = "w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] focus:border-[#FF4D00]/50 outline-none transition-colors disabled:opacity-60";
export const LABEL_CLASS = "block text-[10px] uppercase text-[#F5F3EF]/60 mb-1";

/**
 * Full editor for one gallery item (everything the quick controls in the list do not cover:
 * title, collection, quote, commissioner, order, replacement media).
 *
 * Foil and price work together without surprises:
 *   • changing the foil moves the price tag to the new foil's default, unless the tag is a custom
 *     price, which is kept and flagged (one click uses the default instead);
 *   • the price field stays editable at all times, and a line under it says whether the tag is the
 *     foil's default, a custom price, or missing.
 */
export function GalleryItemEditor({
  item,
  onSaved,
  onCancel,
}: {
  item: GalleryItemRow;
  onSaved: (updated: GalleryItemRow) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(item.title);
  const [collection, setCollection] = useState(item.collection);
  const [finish, setFinish] = useState(item.finish);
  const [cardType, setCardType] = useState<"1/1" | "batch">(item.type);
  const [quote, setQuote] = useState(item.quote ?? "");
  const [commissioner, setCommissioner] = useState(item.commissioner ?? "");
  const [priceLabel, setPriceLabel] = useState(item.price_label ?? "");
  const [year, setYear] = useState(String(item.year ?? new Date().getFullYear()));
  const [sortOrder, setSortOrder] = useState(String(item.sort_order));
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [posterFile, setPosterFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mediaIsVideo = mediaFile ? isVideoType(mediaFile.type) : item.media_kind === "video";

  const changeFoil = (next: string) => {
    if (!isFinishId(next)) return;
    const decision = priceAfterFoilChange(finish, next, priceLabel, "sync");
    setFinish(next);
    if (decision.changed) setPriceLabel(decision.price ?? "");
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (title.trim().length < 2 || collection.trim().length < 2) {
      setError("Title and collection both need at least 2 characters.");
      return;
    }
    if (!isFinishId(finish)) {
      setError("Pick a foil type.");
      return;
    }
    const yearNum = Number(year);
    if (!Number.isInteger(yearNum) || yearNum < YEAR_MIN || yearNum > YEAR_MAX) {
      setError("Year must be a 4-digit year (2015+).");
      return;
    }
    const sortNum = Number(sortOrder);
    if (!Number.isInteger(sortNum) || sortNum < 0 || sortNum > 1_000_000) {
      setError("Order must be a whole number between 0 and 1,000,000.");
      return;
    }
    const price = normalizePriceInput(priceLabel);
    if (price && price.length > PRICE_LABEL_MAX) {
      setError(`The price tag can be at most ${PRICE_LABEL_MAX} characters.`);
      return;
    }
    if (mediaFile) {
      const problem = mediaProblem(mediaFile);
      if (problem) {
        setError(problem);
        return;
      }
    }
    if (posterFile) {
      const problem = posterProblem(posterFile);
      if (problem) {
        setError(problem);
        return;
      }
    }
    if (mediaIsVideo && !posterFile && !item.poster_path) {
      setError("A video needs a poster frame: that still is what the gallery shows before it plays.");
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        title: title.trim(),
        collection: collection.trim(),
        finish,
        type: cardType,
        quote: quote.trim() || null,
        commissioner: commissioner.trim() || null,
        priceLabel: price ?? "",
        year: yearNum,
        sortOrder: sortNum,
      };
      if (mediaFile) {
        payload.storagePath = (await uploadToGallery(mediaFile)).path;
        payload.mediaKind = isVideoType(mediaFile.type) ? "video" : "image";
      }
      if (posterFile) payload.posterPath = (await uploadToGallery(posterFile)).path;

      const res = await fetch(`/api/admin/gallery/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message ?? "Couldn’t save that item.");
      onSaved(data.item as GalleryItemRow);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} noValidate className="space-y-3 pt-3 mt-3 border-t border-[#1A1A1A] font-mono text-[12px]">
      {error ? <FormNotice tone="error" title="That didn’t save">{error}</FormNotice> : null}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label htmlFor={`edit-title-${item.id}`} className={LABEL_CLASS}>Title</label>
          <input id={`edit-title-${item.id}`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} className={INPUT_CLASS} />
        </div>
        <div>
          <label htmlFor={`edit-collection-${item.id}`} className={LABEL_CLASS}>Collection</label>
          <input id={`edit-collection-${item.id}`} value={collection} onChange={(e) => setCollection(e.target.value)} maxLength={80} className={INPUT_CLASS} />
        </div>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div>
          <label htmlFor={`edit-finish-${item.id}`} className={LABEL_CLASS}>Foil type</label>
          <FoilSelect id={`edit-finish-${item.id}`} value={finish} onChange={changeFoil} />
        </div>
        <div>
          <label htmlFor={`edit-type-${item.id}`} className={LABEL_CLASS}>Edition</label>
          <Select id={`edit-type-${item.id}`} size="compact" value={cardType} onValueChange={(v) => setCardType(v as "1/1" | "batch")} options={EDITION_OPTIONS} panelMinWidth={176} />
        </div>
        <div>
          <label htmlFor={`edit-year-${item.id}`} className={LABEL_CLASS}>Year</label>
          <YearPicker id={`edit-year-${item.id}`} size="compact" value={year} onValueChange={setYear} min={YEAR_MIN} max={YEAR_MAX} />
        </div>
        <div>
          <label htmlFor={`edit-order-${item.id}`} className={LABEL_CLASS}>Order</label>
          <input
            id={`edit-order-${item.id}`}
            type="number"
            inputMode="numeric"
            min={0}
            max={1_000_000}
            step={1}
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value)}
            className={`${INPUT_CLASS} tabular`}
          />
        </div>
      </div>
      <p className="text-[9px] text-[#F5F3EF]/30 -mt-1">Order: lower shows first in the showcase.</p>
      <div>
        <label htmlFor={`edit-quote-${item.id}`} className={LABEL_CLASS}>Quote</label>
        <input id={`edit-quote-${item.id}`} value={quote} onChange={(e) => setQuote(e.target.value)} maxLength={600} placeholder="A line from the commissioner, if there is one" className={INPUT_CLASS} />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label htmlFor={`edit-commissioner-${item.id}`} className={LABEL_CLASS}>Commissioner</label>
          <input id={`edit-commissioner-${item.id}`} value={commissioner} onChange={(e) => setCommissioner(e.target.value)} maxLength={80} placeholder="Who commissioned it" className={INPUT_CLASS} />
        </div>
        <div>
          <label htmlFor={`edit-price-${item.id}`} className={LABEL_CLASS}>Price tag</label>
          <input
            id={`edit-price-${item.id}`}
            value={priceLabel}
            onChange={(e) => setPriceLabel(e.target.value)}
            maxLength={PRICE_LABEL_MAX}
            placeholder={isFinishId(finish) ? defaultPriceLabel(finish) : "$X,XXX"}
            aria-describedby={`edit-price-note-${item.id}`}
            className={`${INPUT_CLASS} tabular`}
          />
          <div id={`edit-price-note-${item.id}`} className="mt-1">
            <PriceIndicator finish={finish} price={priceLabel} onUseDefault={isFinishId(finish) ? () => setPriceLabel(defaultPriceLabel(finish)) : undefined} disabled={saving} />
          </div>
        </div>
      </div>
      <div>
        <span className={LABEL_CLASS}>Replace media (optional)</span>
        <FileDrop
          variant="compact"
          accept={ACCEPTED_MEDIA}
          file={mediaFile}
          onFile={(file) => {
            const problem = mediaProblem(file);
            if (problem) {
              setError(problem);
              return;
            }
            setError(null);
            setMediaFile(file);
          }}
          onClear={() => setMediaFile(null)}
          disabled={saving}
          title="DROP A PHOTO OR CLIP, OR BROWSE"
          label="Keep the current file"
          hint="Leave empty to keep what is there"
        />
      </div>
      {mediaIsVideo ? (
        <div>
          <span className={LABEL_CLASS}>Replace poster frame (optional)</span>
          <FileDrop
            variant="compact"
            accept={ACCEPTED_IMAGES}
            file={posterFile}
            onFile={(file) => {
              const problem = posterProblem(file);
              if (problem) {
                setError(problem);
                return;
              }
              setError(null);
              setPosterFile(file);
            }}
            onClear={() => setPosterFile(null)}
            disabled={saving}
            title="DROP THE POSTER STILL, OR BROWSE"
            label="Keep the current poster"
            hint="Shown before the clip plays"
          />
        </div>
      ) : null}

      <div className="flex items-center gap-2 pt-1">
        <button
          type="submit"
          disabled={saving}
          className="h-10 px-5 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors disabled:opacity-40"
        >
          {saving ? "Saving…" : "Save changes"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="h-10 px-4 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:text-white transition-colors disabled:opacity-40"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
