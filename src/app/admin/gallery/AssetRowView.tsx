"use client";

import { memo, useRef, useState, type ReactNode } from "react";
import { Checkbox } from "@/components/picker/Checkbox";
import { PRICE_LABEL_MAX, defaultPriceLabel, foilLabel, isFinishId, priceState, type FinishId } from "@/lib/gallery/foil";
import type { AssetRow } from "@/lib/gallery/assets";
import { FoilSelect, PriceIndicator } from "./FoilPriceControls";

export interface AssetRowActions {
  onToggleSelect: (key: string, shiftKey: boolean) => void;
  onFoilChange: (key: string, next: FinishId) => void;
  onPriceCommit: (key: string, text: string) => void;
  onUseDefaultPrice: (key: string) => void;
  onResetMarquee: (key: string) => void;
  onTogglePublished: (key: string) => void;
  onEdit: (key: string) => void;
  onDelete: (key: string) => void;
}

const ACTION_BTN = "px-2.5 py-1 bg-[#141414] border border-[#2A2A2A] text-[10px] uppercase text-[#F5F3EF]/70 hover:text-white disabled:opacity-40 transition-colors";

function Badge({ tone, children, title }: { tone: "live" | "draft" | "marquee" | "gallery" | "edited" | "unset"; children: ReactNode; title?: string }) {
  const tones = {
    live: "bg-[#00E5FF]/10 text-[#00E5FF] border-[#00E5FF]/30",
    draft: "bg-[#1A1A1A] text-[#F5F3EF]/40 border-[#2A2A2A]",
    marquee: "bg-[#FFD700]/10 text-[#FFD700] border-[#FFD700]/30",
    gallery: "bg-[#F5F3EF]/5 text-[#F5F3EF]/60 border-[#2A2A2A]",
    edited: "bg-[#FF4D00]/10 text-[#FF4D00] border-[#FF4D00]/30",
    unset: "bg-[#FF4D00]/10 text-[#FF4D00] border-[#FF4D00]/30",
  } as const;
  return (
    <span title={title} className={`px-1.5 py-px border text-[8px] uppercase tracking-wider ${tones[tone]}`}>
      {children}
    </span>
  );
}

/**
 * One image in the list, with its foil type and (for gallery images) price tag editable in place:
 * the foil is a dropdown that saves on change, the price saves when the field loses focus or Enter
 * is pressed (Escape abandons the edit). Nothing here opens a modal or another page.
 */
function AssetRowViewBase({
  row,
  selected,
  busy,
  editing,
  actions,
  editor,
}: {
  row: AssetRow;
  selected: boolean;
  busy: boolean;
  editing: boolean;
  actions: AssetRowActions;
  /** The full editor, rendered under the row while it is open. */
  editor?: ReactNode;
}) {
  const isGallery = row.source === "gallery";
  // While the price field has focus `draft` holds what is typed; otherwise the stored value shows.
  const [draft, setDraft] = useState<string | null>(null);
  const skipBlur = useRef(false);
  const shift = useRef(false);

  const shownPrice = draft ?? row.price ?? "";
  const state = priceState(row.finish, shownPrice);
  const unsetFoil = !isFinishId(row.finish);

  const commitPrice = () => {
    if (draft === null) return;
    const text = draft;
    setDraft(null);
    if (text.trim() !== (row.price ?? "").trim()) actions.onPriceCommit(row.key, text);
  };

  return (
    <li className={`p-3 bg-[#0F0F0F] border transition-colors ${selected ? "border-[#FF4D00]/50" : "border-[#1A1A1A]"} ${busy ? "opacity-70" : ""}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 font-mono text-[12px]">
        <span
          onClickCapture={(e) => {
            // The checkbox only reports its new value, so note the modifier key before it does.
            shift.current = e.shiftKey;
          }}
          className="flex"
        >
          <Checkbox
            checked={selected}
            onCheckedChange={() => actions.onToggleSelect(row.key, shift.current)}
            label={`Select ${row.title}`}
          />
        </span>

        <div className="w-14 h-14 shrink-0 bg-[#080808] border border-[#1A1A1A] flex items-center justify-center overflow-hidden">
          {row.thumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={row.thumb} alt="" loading="lazy" decoding="async" className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="text-[8px] uppercase tracking-widest text-[#F5F3EF]/30">{row.isVideo ? "Video" : "No image"}</span>
          )}
        </div>

        <div className="min-w-[160px] flex-1 basis-[200px]">
          <div className="font-bold text-[13px] text-[#F5F3EF] truncate" title={row.title}>{row.title}</div>
          <div className="text-[10px] text-[#F5F3EF]/50 truncate">{row.collection}</div>
          <div className="mt-1 flex flex-wrap gap-1">
            <Badge tone={isGallery ? "gallery" : "marquee"}>{isGallery ? "Gallery" : "Marquee"}</Badge>
            {isGallery ? <Badge tone={row.published ? "live" : "draft"}>{row.published ? "Live" : "Draft"}</Badge> : null}
            {!isGallery && row.overridden ? <Badge tone="edited" title={`Launch foil: ${foilLabel(row.launchFinish)}`}>Edited</Badge> : null}
            {unsetFoil ? <Badge tone="unset">No foil</Badge> : null}
          </div>
        </div>

        <div className="w-[170px] shrink-0">
          <FoilSelect
            value={row.finish}
            onChange={(next) => actions.onFoilChange(row.key, next)}
            withPrice={isGallery}
            disabled={busy}
            label={`Foil type for ${row.title}`}
          />
          {!isGallery && row.overridden && row.launchFinish ? (
            <button
              type="button"
              onClick={() => actions.onResetMarquee(row.key)}
              disabled={busy}
              className="mt-1 text-[9px] uppercase tracking-wider text-[#F5F3EF]/45 hover:text-white disabled:opacity-40 transition-colors"
            >
              Reset to {foilLabel(row.launchFinish)}
            </button>
          ) : null}
        </div>

        <div className="w-[210px] shrink-0">
          {isGallery ? (
            <>
              <input
                aria-label={`Price tag for ${row.title}`}
                value={shownPrice}
                maxLength={PRICE_LABEL_MAX}
                disabled={busy}
                placeholder={isFinishId(row.finish) ? defaultPriceLabel(row.finish) : "$X,XXX"}
                onFocus={() => setDraft(row.price ?? "")}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => {
                  if (skipBlur.current) {
                    skipBlur.current = false;
                    return;
                  }
                  commitPrice();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    skipBlur.current = true;
                    setDraft(null);
                    e.currentTarget.blur();
                  }
                }}
                className={`w-full h-10 px-3 bg-[#141414] border tabular text-[#F5F3EF] outline-none transition-colors disabled:opacity-60 ${
                  state === "custom" ? "border-[#FF4D00]/50 focus:border-[#FF4D00]" : "border-[#2A2A2A] focus:border-[#FF4D00]/50"
                }`}
              />
              <PriceIndicator
                finish={row.finish}
                price={shownPrice}
                disabled={busy}
                className="mt-1"
                onUseDefault={isFinishId(row.finish) ? () => actions.onUseDefaultPrice(row.key) : undefined}
              />
            </>
          ) : (
            <p className="text-[9px] leading-snug text-[#F5F3EF]/30">Marquee images show a foil tag only, with no price.</p>
          )}
        </div>

        <div className="flex items-center gap-1.5 ml-auto">
          {isGallery ? (
            <>
              <button type="button" onClick={() => actions.onTogglePublished(row.key)} disabled={busy} className={ACTION_BTN}>
                {row.published ? "Unpublish" : "Publish"}
              </button>
              <button type="button" onClick={() => actions.onEdit(row.key)} disabled={busy} aria-expanded={editing} className={ACTION_BTN}>
                {editing ? "Close" : "Edit"}
              </button>
              <button
                type="button"
                onClick={() => actions.onDelete(row.key)}
                disabled={busy}
                className="px-2.5 py-1 bg-[#FF4D00]/10 border border-[#FF4D00]/30 text-[10px] uppercase text-[#FF4D00] hover:bg-[#FF4D00]/20 disabled:opacity-40 transition-colors"
              >
                Delete
              </button>
              <span className="w-12 text-right text-[9px] uppercase tracking-widest text-[#F5F3EF]/30 tabular" title="Position in the showcase">
                #{row.sortOrder}
              </span>
            </>
          ) : (
            <span className="text-[9px] uppercase tracking-widest text-[#F5F3EF]/30 tabular" title="Card number in the marquee data">
              №{row.id}
            </span>
          )}
        </div>
      </div>
      {editing ? editor : null}
    </li>
  );
}

export const AssetRowView = memo(AssetRowViewBase);
