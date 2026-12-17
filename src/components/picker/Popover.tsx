"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import "./picker.css";

/** A touch longer than the .5s curtain's opacity leg, so the panel is fully gone before it unmounts. */
const LEAVE_MS = 520;
const GAP = 8;
const EDGE = 12;
const SHEET_QUERY = "(max-width: 639px)";

type Props = {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Accessible name; on a phone it is also drawn as the sheet's title. */
  label: string;
  /** Floor for the panel width in px. The panel is otherwise as wide as its trigger. */
  minWidth?: number;
  /** Ceiling for the panel height in px. */
  maxHeight?: number;
  role?: string;
  className?: string;
  children: ReactNode;
};

/**
 * Floating panel for every picker. Portalled to <body> and placed with position: fixed from the trigger's rect:
 * below when it fits, above when that is roomier, always clamped inside the viewport, and re-placed while the page
 * scrolls (Lenis moves the window, so a fixed panel has to follow its trigger). On a phone it becomes a bottom sheet
 * over a scrim (picker.css).
 *
 * Escape closes only the panel: a capturing window listener swallows the key before any dialog behind it sees it.
 * Focus moves to the first [data-autofocus] element on open and returns to the trigger on close.
 */
export function Popover({ open, anchorRef, onClose, label, minWidth = 0, maxHeight = 320, role, className = "", children }: Props) {
  const [present, setPresent] = useState(open);
  const [side, setSide] = useState<"bottom" | "top">("bottom");
  const [sheet, setSheet] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const rendered = open || present;

  useEffect(() => {
    if (open) {
      // Exit animation: the panel must outlive `open=false` for LEAVE_MS so it can animate away.
      // That is a synchronous state write on a prop change — the one case where the pattern is the
      // feature, not a smell — so it is suppressed here rather than contorting the component.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPresent(true);
      return;
    }
    const id = setTimeout(() => setPresent(false), LEAVE_MS);
    return () => clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (!rendered || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(SHEET_QUERY);
    const sync = () => setSheet(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [rendered]);

  // Placement. Inline styles are written straight to the node so scrolling never re-renders React.
  useLayoutEffect(() => {
    const pop = ref.current;
    const anchor = anchorRef.current;
    if (!rendered || !pop || !anchor) return;
    if (sheet) {
      pop.style.cssText = "";
      return;
    }

    let frame = 0;
    const place = () => {
      frame = 0;
      const a = anchor.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(Math.max(a.width, minWidth), vw - EDGE * 2);
      const left = Math.min(Math.max(a.left, EDGE), vw - width - EDGE);
      const room = { below: vh - a.bottom - GAP - EDGE, above: a.top - GAP - EDGE };

      pop.style.width = `${width}px`;
      pop.style.left = `${left}px`;
      pop.style.maxHeight = "none";
      const natural = Math.min(pop.scrollHeight + 2, maxHeight);
      const goTop = natural > room.below && room.above > room.below;
      const avail = Math.max(120, goTop ? room.above : room.below);
      const height = Math.min(natural, avail);
      pop.style.maxHeight = `${Math.min(maxHeight, avail)}px`;
      pop.style.top = `${goTop ? a.top - GAP - height : a.bottom + GAP}px`;
      setSide((prev) => (prev === (goTop ? "top" : "bottom") ? prev : goTop ? "top" : "bottom"));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };

    place();
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    ro?.observe(pop);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, { capture: true } as EventListenerOptions);
      ro?.disconnect();
    };
  }, [rendered, sheet, anchorRef, minWidth, maxHeight]);

  // Outside press + Escape.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (ref.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, onClose, anchorRef]);

  // Focus in on open, back to the trigger on close.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      const raf = requestAnimationFrame(() => {
        const pop = ref.current;
        if (!pop) return;
        const target = pop.querySelector<HTMLElement>("[data-autofocus]") ?? pop;
        target.focus({ preventScroll: true });
      });
      wasOpen.current = true;
      return () => cancelAnimationFrame(raf);
    }
    if (!open && wasOpen.current) {
      wasOpen.current = false;
      const active = document.activeElement;
      if (!active || active === document.body || ref.current?.contains(active)) {
        anchorRef.current?.focus({ preventScroll: true });
      }
    }
  }, [open, anchorRef]);

  if (!rendered || typeof document === "undefined") return null;

  const state = open ? "open" : "closed";
  return createPortal(
    <>
      <div className="pk-scrim" data-state={state} aria-hidden="true" />
      <div
        ref={ref}
        role={role}
        aria-label={label}
        tabIndex={-1}
        data-state={state}
        data-side={side}
        data-sheet={sheet ? "" : undefined}
        data-lenis-prevent=""
        className={`pk-pop ${className}`.trim()}
      >
        <div className="pk-grip" aria-hidden="true" />
        <div className="pk-title" aria-hidden="true">{label}</div>
        {children}
      </div>
    </>,
    document.body,
  );
}
