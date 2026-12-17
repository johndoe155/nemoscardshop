"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Popover } from "./Popover";

export type SelectOption = { value: string; label: string; /** Small right-aligned code, e.g. a country's alpha-2. */ hint?: string; disabled?: boolean };

type Props = {
  options: readonly SelectOption[];
  /** Controlled value. Leave undefined and pass `defaultValue` for an uncontrolled field (server-rendered GET forms). */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Shown on the trigger while the value is empty. */
  placeholder?: string;
  /** Accessible name when no <label htmlFor> points at the trigger; also the sheet title on a phone. */
  label?: string;
  id?: string;
  /** Renders a hidden input so the value still travels with a plain <form>. */
  name?: string;
  /** `field` is the 48px storefront input; `compact` is the 40px admin control. */
  size?: "field" | "compact";
  invalid?: boolean;
  disabled?: boolean;
  required?: boolean;
  describedBy?: string;
  /** Adds a search row. Defaults to on once there are more than eight options. */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Floor for the panel width in px, for narrow triggers. */
  panelMinWidth?: number;
  className?: string;
};

const SEARCH_AT = 8;

const firstEnabled = (list: readonly SelectOption[]) => list.findIndex((o) => !o.disabled);

function Chevron() {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 8" className="pk-chev h-2 w-3 shrink-0 text-[#F5F3EF]/40">
      <path d="M1 1l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function Tick() {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="pk-tick" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square">
      <path d="M1.5 6.4l3 3L10.5 3" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" className="shrink-0">
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </svg>
  );
}

/** The matched run of a search comes back in orange; everything else is left alone. */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <span className="pk-opt-hit">{text.slice(at, at + q.length)}</span>
      {text.slice(at + q.length)}
    </>
  );
}

/**
 * Listbox select that replaces the browser's <select>. Same footprint as the site's inputs (Field.tsx), a panel that
 * draws down from the trigger (up when there is more room above, a bottom sheet on a phone), and the full keyboard
 * model: arrows / Home / End / PageUp / PageDown move, Enter or Space picks, type-ahead jumps, Escape closes.
 * Long lists get a search row that keeps focus while the arrows keep moving through the results.
 */
export function Select({
  options,
  value: valueProp,
  defaultValue = "",
  onValueChange,
  placeholder = "Select",
  label,
  id,
  name,
  size = "field",
  invalid = false,
  disabled = false,
  required = false,
  describedBy,
  searchable,
  searchPlaceholder = "Search",
  panelMinWidth,
  className = "",
}: Props) {
  const uid = useId();
  const triggerId = id ?? `${uid}-trigger`;
  const listId = `${uid}-list`;
  const optId = (i: number) => `${uid}-o${i}`;

  const [inner, setInner] = useState(defaultValue);
  const value = valueProp ?? inner;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closedAt = useRef(0);
  const ta = useRef<{ buf: string; t: ReturnType<typeof setTimeout> | null }>({ buf: "", t: null });

  const hasSearch = searchable ?? options.length > SEARCH_AT;
  const selected = options.find((o) => o.value === value) ?? null;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q) || (o.hint ?? "").toLowerCase().includes(q));
  }, [options, query]);

  const close = useCallback(() => {
    closedAt.current = performance.now();
    setOpen(false);
  }, []);

  const openPanel = () => {
    if (disabled) return;
    setQuery("");
    const at = options.findIndex((o) => o.value === value && !o.disabled);
    setActive(at >= 0 ? at : Math.max(0, firstEnabled(options)));
    setOpen(true);
  };

  const commit = (opt: SelectOption | undefined) => {
    if (!opt || opt.disabled) return;
    if (valueProp === undefined) setInner(opt.value);
    if (opt.value !== value) onValueChange?.(opt.value);
    close();
  };

  const move = (delta: number) => {
    if (!shown.length) return;
    let i = active;
    const step = delta > 0 ? 1 : -1;
    for (let n = Math.abs(delta); n > 0; n--) {
      let next = i + step;
      while (next >= 0 && next < shown.length && shown[next].disabled) next += step;
      if (next < 0 || next >= shown.length) break;
      i = next;
    }
    setActive(i);
  };

  const jump = (edge: "start" | "end") => {
    const idxs = shown.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
    if (idxs.length) setActive(edge === "start" ? idxs[0] : idxs[idxs.length - 1]);
  };

  const typeahead = (ch: string) => {
    if (ta.current.t) clearTimeout(ta.current.t);
    ta.current.buf += ch.toLowerCase();
    ta.current.t = setTimeout(() => {
      ta.current.buf = "";
    }, 650);
    const buf = ta.current.buf;
    const from = buf.length === 1 ? active + 1 : active;
    for (let n = 0; n < shown.length; n++) {
      const i = (from + n + shown.length) % shown.length;
      if (!shown[i].disabled && shown[i].label.toLowerCase().startsWith(buf)) {
        setActive(i);
        return;
      }
    }
  };

  const onPanelKey = (e: KeyboardEvent) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        move(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        move(-1);
        break;
      case "PageDown":
        e.preventDefault();
        move(6);
        break;
      case "PageUp":
        e.preventDefault();
        move(-6);
        break;
      case "Home":
        if (!hasSearch) {
          e.preventDefault();
          jump("start");
        }
        break;
      case "End":
        if (!hasSearch) {
          e.preventDefault();
          jump("end");
        }
        break;
      case "Enter":
        e.preventDefault();
        commit(shown[active]);
        break;
      case "Tab":
        e.preventDefault();
        close();
        break;
      case " ":
        if (!hasSearch) {
          e.preventDefault();
          commit(shown[active]);
        }
        break;
      default:
        if (!hasSearch && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) typeahead(e.key);
    }
  };

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) openPanel();
    }
  };

  const onTriggerClick = (e: React.MouseEvent) => {
    // Space commits on keydown, then the key-up lands on the trigger as the panel hands focus back: swallow that click.
    if (e.detail === 0 && performance.now() - closedAt.current < 300) return;
    if (open) close();
    else openPanel();
  };

  // Keep the active row in view (clear of the edge fade).
  useEffect(() => {
    const list = listRef.current;
    if (!open || !list) return;
    const el = list.querySelector<HTMLElement>(`[id="${optId(active)}"]`);
    if (!el) return;
    const pad = 26;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top - pad < list.scrollTop) list.scrollTop = Math.max(0, top - pad);
    else if (bottom + pad > list.scrollTop + list.clientHeight) list.scrollTop = bottom + pad - list.clientHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, open, shown]);

  // On open, centre the current choice once the panel has its size.
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      const list = listRef.current;
      const el = list?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (list && el) list.scrollTop = Math.max(0, el.offsetTop - list.clientHeight / 2 + el.offsetHeight / 2);
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // Edge fades say "there is more" without a scrollbar.
  useEffect(() => {
    const list = listRef.current;
    if (!open || !list) return;
    const sync = () => {
      list.dataset.moreAbove = String(list.scrollTop > 2);
      list.dataset.moreBelow = String(list.scrollTop + list.clientHeight < list.scrollHeight - 2);
    };
    sync();
    list.addEventListener("scroll", sync, { passive: true });
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(sync) : null;
    ro?.observe(list);
    return () => {
      list.removeEventListener("scroll", sync);
      ro?.disconnect();
    };
  }, [open, shown]);

  useEffect(
    () => () => {
      if (ta.current.t) clearTimeout(ta.current.t);
    },
    [],
  );

  const sizes = {
    field: "h-12 px-4",
    compact: "h-10 px-3",
  } as const;
  const tone = invalid ? "border-[#FF4D00]" : open ? "border-[#FF4D00]/60" : "border-[#2A2A2A] hover:border-[#F5F3EF]/25";
  const fill = size === "field" ? "bg-[#111]" : "bg-[#141414]";
  const title = label ?? placeholder;

  return (
    <div className={`relative ${className}`}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={label}
        aria-invalid={invalid ? true : undefined}
        aria-required={required || undefined}
        aria-describedby={describedBy}
        disabled={disabled}
        data-open={open}
        onClick={onTriggerClick}
        onKeyDown={onTriggerKey}
        className={`flex w-full cursor-pointer items-center justify-between gap-3 border text-left font-mono text-[12px] text-[#F5F3EF] transition-colors duration-300 disabled:cursor-not-allowed disabled:opacity-60 ${sizes[size]} ${fill} ${tone}`}
      >
        <span className={`min-w-0 truncate ${selected ? "" : "text-[#F5F3EF]/35"}`}>{selected ? selected.label : placeholder}</span>
        <Chevron />
      </button>
      {name ? <input type="hidden" name={name} value={value} /> : null}

      <Popover open={open} anchorRef={triggerRef} onClose={close} label={title} minWidth={panelMinWidth} maxHeight={hasSearch ? 360 : 320}>
        {hasSearch ? (
          <div className="pk-search">
            <SearchIcon />
            <input
              data-autofocus
              role="searchbox"
              aria-label={`Search ${title}`}
              aria-controls={listId}
              aria-activedescendant={shown[active] ? optId(active) : undefined}
              value={query}
              placeholder={searchPlaceholder}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => {
                const next = e.target.value;
                setQuery(next);
                const q = next.trim().toLowerCase();
                const list = q ? options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q) || (o.hint ?? "").toLowerCase().includes(q)) : options;
                setActive(Math.max(0, firstEnabled(list)));
                if (listRef.current) listRef.current.scrollTop = 0;
              }}
              onKeyDown={onPanelKey}
            />
            {query ? (
              <button
                type="button"
                className="pk-clear"
                aria-label="Clear search"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => {
                  setQuery("");
                  setActive(Math.max(0, options.findIndex((o) => o.value === value && !o.disabled)));
                }}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            ) : (
              <span className="pk-count tabular">{options.length}</span>
            )}
          </div>
        ) : null}

        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={title}
          tabIndex={-1}
          data-autofocus={hasSearch ? undefined : ""}
          aria-activedescendant={!hasSearch && shown[active] ? optId(active) : undefined}
          onKeyDown={hasSearch ? undefined : onPanelKey}
          className="pk-list"
        >
          {shown.length === 0 ? (
            <div className="pk-empty" role="presentation">
              Nothing matches “{query.trim()}”
            </div>
          ) : (
            shown.map((o, i) => (
              <div
                key={o.value === "" ? `__empty-${i}` : o.value}
                id={optId(i)}
                role="option"
                aria-selected={o.value === value}
                aria-disabled={o.disabled || undefined}
                data-active={i === active}
                className="pk-opt"
                onPointerMove={() => {
                  if (!o.disabled && i !== active) setActive(i);
                }}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => commit(o)}
              >
                <span className="pk-opt-label">
                  <Highlight text={o.label} query={query} />
                </span>
                {o.hint ? <span className="pk-opt-hint">{o.hint}</span> : null}
                <Tick />
              </div>
            ))
          )}
        </div>
      </Popover>
    </div>
  );
}
