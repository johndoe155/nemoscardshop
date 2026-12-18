"use client";

import { Select, type SelectOption } from "@/components/picker/Select";
import { FOIL_OPTIONS, defaultPriceLabel, foilLabel, isFinishId, priceState, type FinishId } from "@/lib/gallery/foil";

/** Foil choices with each foil's default price as the right-hand hint (gallery images carry a price tag). */
export const FOIL_OPTIONS_WITH_PRICE: readonly SelectOption[] = FOIL_OPTIONS.map((o) => ({ value: o.value, label: o.label, hint: defaultPriceLabel(o.value) }));
/** Foil choices only (marquee images have no price tag). */
export const FOIL_OPTIONS_PLAIN: readonly SelectOption[] = FOIL_OPTIONS.map((o) => ({ value: o.value, label: o.label }));

/**
 * The foil-type picker used everywhere on this screen: inline in the list, in the bulk bar, in the
 * editor and in the upload queue. `value` may be anything stored (an unknown or empty value shows
 * as "Unset"); only a real foil can be chosen.
 */
export function FoilSelect({
  id,
  value,
  onChange,
  withPrice = true,
  disabled,
  label,
  placeholder = "Unset",
  panelMinWidth = 176,
}: {
  id?: string;
  value: string | null | undefined;
  onChange: (next: FinishId) => void;
  withPrice?: boolean;
  disabled?: boolean;
  label?: string;
  placeholder?: string;
  panelMinWidth?: number;
}) {
  return (
    <Select
      id={id}
      size="compact"
      label={label ?? "Foil type"}
      value={isFinishId(value) ? value : ""}
      placeholder={placeholder}
      options={withPrice ? FOIL_OPTIONS_WITH_PRICE : FOIL_OPTIONS_PLAIN}
      onValueChange={(next) => {
        if (isFinishId(next)) onChange(next);
      }}
      disabled={disabled}
      panelMinWidth={panelMinWidth}
    />
  );
}

/**
 * One line that tells the admin how a price tag relates to its foil's default, so an edit made
 * "in sequence" (foil, then price, or price, then foil) is never a surprise:
 *
 *   default  the tag is the foil's default price
 *   custom   the tag was set by hand and differs from the default (it is kept when the foil changes)
 *   empty    there is no tag yet
 */
export function PriceIndicator({
  finish,
  price,
  onUseDefault,
  disabled,
  className = "",
}: {
  finish: string | null | undefined;
  price: string | null | undefined;
  /** Puts the foil's default price in the tag. Omit for a read-only hint. */
  onUseDefault?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const state = priceState(finish, price);
  const base = `font-mono text-[9px] leading-snug ${className}`;

  if (state === "no-foil") {
    return <p className={`${base} text-[#F5F3EF]/35`}>Pick a foil to see its default price.</p>;
  }
  const foil = foilLabel(finish);
  const fallback = defaultPriceLabel(finish as FinishId);
  const adoptButton = (label: string) =>
    onUseDefault ? (
      <button
        type="button"
        onClick={onUseDefault}
        disabled={disabled}
        className="ml-1.5 px-1.5 py-px border border-[#2A2A2A] bg-[#141414] text-[9px] uppercase tracking-wider text-[#F5F3EF]/75 hover:text-white hover:border-[#FF4D00]/50 disabled:opacity-40 transition-colors"
      >
        {label}
      </button>
    ) : null;

  if (state === "default") {
    return (
      <p className={`${base} text-[#00E5FF]/70`}>
        <span aria-hidden="true">✓ </span>
        {foil} default price
      </p>
    );
  }
  if (state === "custom") {
    return (
      <p className={`${base} text-[#FF4D00]`}>
        Custom price · {foil} default is {fallback}
        {adoptButton(`Use ${fallback}`)}
      </p>
    );
  }
  return (
    <p className={`${base} text-[#F5F3EF]/40`}>
      No price tag · {foil} default is {fallback}
      {adoptButton(`Set ${fallback}`)}
    </p>
  );
}
