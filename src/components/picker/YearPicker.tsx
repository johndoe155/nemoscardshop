"use client";

import { useCallback, useId, useRef, useState, type KeyboardEvent } from "react";
import { Popover } from "./Popover";

type Props = {
  /** A four-digit year as a string (the same string the form stores), or "" for none. */
  value: string;
  onValueChange: (value: string) => void;
  min: number;
  max: number;
  id?: string;
  label?: string;
  size?: "field" | "compact";
  invalid?: boolean;
  disabled?: boolean;
  describedBy?: string;
  placeholder?: string;
  className?: string;
};

const PAGE = 12;

function Arrow({ dir }: { dir: "left" | "right" }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 8 12" width="7" height="11" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d={dir === "left" ? "M6.5 1L1.5 6l5 5" : "M1.5 1l5 5-5 5"} />
    </svg>
  );
}

/**
 * Year picker for the one place the admin used <input type="number"> as a year. Twelve years to a page on a hairline
 * grid; the arrows (or PageUp / PageDown) turn the page and the new page slides in from the side it came from.
 * Arrow keys walk the grid (left/right ±1, up/down ±3), Home / End jump to the page's ends, Enter picks.
 */
export function YearPicker({ value, onValueChange, min, max, id, label = "Year", size = "field", invalid = false, disabled = false, describedBy, placeholder = "Select year", className = "" }: Props) {
  const uid = useId();
  const triggerId = id ?? `${uid}-trigger`;
  const listId = `${uid}-grid`;
  const cellId = (y: number) => `${uid}-y${y}`;

  const triggerRef = useRef<HTMLButtonElement>(null);
  const closedAt = useRef(0);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(min);
  const [dir, setDir] = useState<"next" | "prev">("next");
  const [active, setActive] = useState(min);

  const current = Number.parseInt(value, 10);
  const hasValue = Number.isInteger(current) && current >= min && current <= max;
  const thisYear = new Date().getFullYear();
  const pageOf = (y: number) => min + Math.floor((y - min) / PAGE) * PAGE;

  const close = useCallback(() => {
    closedAt.current = performance.now();
    setOpen(false);
  }, []);

  const goTo = (y: number) => {
    const next = Math.min(max, Math.max(min, y));
    const nextPage = pageOf(next);
    if (nextPage !== page) setDir(nextPage > page ? "next" : "prev");
    setPage(nextPage);
    setActive(next);
  };

  const turn = (delta: number) => {
    const nextPage = page + delta * PAGE;
    if (nextPage < min || nextPage > max) return;
    setDir(delta > 0 ? "next" : "prev");
    setPage(nextPage);
    setActive(Math.min(max, Math.max(nextPage, Math.min(nextPage + PAGE - 1, active + delta * PAGE))));
  };

  const openPanel = () => {
    if (disabled) return;
    const start = hasValue ? current : Math.min(max, Math.max(min, thisYear));
    setPage(pageOf(start));
    setActive(start);
    setDir("next");
    setOpen(true);
  };

  const pick = (y: number) => {
    if (y < min || y > max) return;
    if (String(y) !== value) onValueChange(String(y));
    close();
  };

  const onKey = (e: KeyboardEvent) => {
    const map: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 };
    if (e.key in map) {
      e.preventDefault();
      goTo(active + map[e.key]);
    } else if (e.key === "PageDown") {
      e.preventDefault();
      turn(1);
    } else if (e.key === "PageUp") {
      e.preventDefault();
      turn(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      goTo(page);
    } else if (e.key === "End") {
      e.preventDefault();
      goTo(Math.min(max, page + PAGE - 1));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick(active);
    } else if (e.key === "Tab") {
      e.preventDefault();
      close();
    }
  };

  const years = Array.from({ length: PAGE }, (_, i) => page + i);
  const sizes = { field: "h-12 px-4 bg-[#111]", compact: "h-10 px-3 bg-[#141414]" } as const;
  const tone = invalid ? "border-[#FF4D00]" : open ? "border-[#FF4D00]/60" : "border-[#2A2A2A] hover:border-[#F5F3EF]/25";

  return (
    <div className={`relative ${className}`}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        // `aria-invalid` is not allowed on role=button, and this control is a button that opens a
        // dialog — the error state is conveyed by the border tone plus the described-by error text,
        // so the attribute is dropped rather than faked with an unsupported role.
        data-invalid={invalid ? "true" : undefined}
        aria-describedby={describedBy}
        aria-label={hasValue ? `${label}, ${current}` : label}
        disabled={disabled}
        data-open={open}
        onClick={(e) => {
          if (e.detail === 0 && performance.now() - closedAt.current < 300) return;
          if (open) close();
          else openPanel();
        }}
        onKeyDown={(e) => {
          if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !open) {
            e.preventDefault();
            openPanel();
          }
        }}
        className={`flex w-full cursor-pointer items-center justify-between gap-3 border text-left font-mono text-[12px] text-[#F5F3EF] transition-colors duration-300 disabled:cursor-not-allowed disabled:opacity-60 ${sizes[size]} ${tone}`}
      >
        <span className={`tabular ${hasValue ? "" : "text-[#F5F3EF]/35"}`}>{hasValue ? current : placeholder}</span>
        <svg aria-hidden="true" viewBox="0 0 12 8" className="pk-chev h-2 w-3 shrink-0 text-[#F5F3EF]/40">
          <path d="M1 1l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>

      <Popover open={open} anchorRef={triggerRef} onClose={close} label={label} role="dialog" minWidth={264} maxHeight={420}>
        <div className="pk-yearhead">
          <div className="pk-yearhead-label tabular" aria-live="polite">
            {page} — {Math.min(max, page + PAGE - 1)}
          </div>
          <button type="button" className="pk-nav" aria-label="Earlier years" disabled={page <= min} onPointerDown={(e) => e.preventDefault()} onClick={() => turn(-1)}>
            <Arrow dir="left" />
          </button>
          <button type="button" className="pk-nav" aria-label="Later years" disabled={page + PAGE > max} onPointerDown={(e) => e.preventDefault()} onClick={() => turn(1)}>
            <Arrow dir="right" />
          </button>
        </div>
        <div
          id={listId}
          role="listbox"
          aria-label={label}
          tabIndex={-1}
          data-autofocus=""
          data-dir={dir}
          aria-activedescendant={cellId(active)}
          onKeyDown={onKey}
          className="pk-years"
        >
          {years.map((y) => {
            const off = y > max || y < min;
            return (
              <div
                key={`${page}-${y}`}
                id={cellId(y)}
                role="option"
                aria-selected={hasValue && y === current}
                aria-disabled={off || undefined}
                data-active={y === active}
                data-now={y === thisYear ? "true" : undefined}
                className="pk-year tabular"
                style={{ animationDelay: `${(y - page) * 14}ms` }}
                onPointerMove={() => {
                  if (!off && y !== active) setActive(y);
                }}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => pick(y)}
              >
                {y}
              </div>
            );
          })}
        </div>
      </Popover>
    </div>
  );
}
