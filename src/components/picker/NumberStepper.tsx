"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import "./picker.css";

type Props = {
  value: number;
  onValueChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  /** Small caption set after the number, e.g. "days". */
  unit?: string;
  id?: string;
  /** Accessible name when no <label htmlFor> points at the readout. */
  label?: string;
  size?: "field" | "compact";
  invalid?: boolean;
  disabled?: boolean;
  describedBy?: string;
  className?: string;
};

const HOLD_DELAY = 380;
const HOLD_RATE = 70;

/**
 * Number field that replaces <input type="number">: minus, a readout, plus. The readout is a spinbutton, so the arrow
 * keys, PageUp / PageDown (×5), Home and End all work, and digits can be typed straight in (Enter or blur commits,
 * Escape abandons). Holding a button repeats. A hairline under the readout fills to show where the value sits between
 * its bounds.
 */
export function NumberStepper({ value, onValueChange, min, max, step = 1, unit, id, label, size = "compact", invalid = false, disabled = false, describedBy, className = "" }: Props) {
  const uid = useId();
  const readoutId = id ?? `${uid}-readout`;
  const [draft, setDraft] = useState<string | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hold = useRef<{ delay: ReturnType<typeof setTimeout> | null; rate: ReturnType<typeof setInterval> | null }>({ delay: null, rate: null });
  // Mirror of the latest committed value, used to suppress duplicate change events from the hold
  // repeat. Written in an effect (not during render) so it stays a ref, not a render-phase mutation.
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  }, [value]);

  const clamp = useCallback((n: number) => Math.min(max, Math.max(min, n)), [min, max]);
  const set = useCallback(
    (n: number) => {
      const next = clamp(n);
      if (next !== latest.current) {
        latest.current = next;
        onValueChange(next);
      }
    },
    [clamp, onValueChange],
  );

  const stopHold = useCallback(() => {
    if (hold.current.delay) clearTimeout(hold.current.delay);
    if (hold.current.rate) clearInterval(hold.current.rate);
    hold.current = { delay: null, rate: null };
  }, []);
  useEffect(
    () => () => {
      stopHold();
      if (draftTimer.current) clearTimeout(draftTimer.current);
    },
    [stopHold],
  );

  const startHold = (dir: 1 | -1) => {
    if (disabled) return;
    set(latest.current + dir * step);
    stopHold();
    hold.current.delay = setTimeout(() => {
      hold.current.rate = setInterval(() => set(latest.current + dir * step), HOLD_RATE);
    }, HOLD_DELAY);
  };

  const commitDraft = () => {
    if (draftTimer.current) clearTimeout(draftTimer.current);
    if (draft !== null && draft !== "") set(Number.parseInt(draft, 10));
    setDraft(null);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const digits = String(max).length;
    switch (e.key) {
      case "ArrowUp":
      case "ArrowRight":
        e.preventDefault();
        setDraft(null);
        set(value + step);
        return;
      case "ArrowDown":
      case "ArrowLeft":
        e.preventDefault();
        setDraft(null);
        set(value - step);
        return;
      case "PageUp":
        e.preventDefault();
        setDraft(null);
        set(value + step * 5);
        return;
      case "PageDown":
        e.preventDefault();
        setDraft(null);
        set(value - step * 5);
        return;
      case "Home":
        e.preventDefault();
        setDraft(null);
        set(min);
        return;
      case "End":
        e.preventDefault();
        setDraft(null);
        set(max);
        return;
      case "Enter":
        if (draft !== null) {
          e.preventDefault();
          commitDraft();
        }
        return;
      case "Escape":
        if (draft !== null) {
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
        }
        return;
      case "Backspace":
        if (draft !== null) {
          e.preventDefault();
          setDraft(draft.slice(0, -1) || null);
        }
        return;
      default:
        if (/^\d$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          const next = ((draft ?? "") + e.key).slice(-digits);
          setDraft(next);
          if (draftTimer.current) clearTimeout(draftTimer.current);
          draftTimer.current = setTimeout(() => {
            set(Number.parseInt(next, 10));
            setDraft(null);
          }, 1400);
        }
    }
  };

  const span = Math.max(1, max - min);
  const progress = (value - min) / span;
  const h = size === "field" ? "h-12" : "h-10";
  const fill = size === "field" ? "bg-[#111]" : "bg-[#141414]";
  const tone = invalid ? "border-[#FF4D00]" : "border-[#2A2A2A] hover:border-[#F5F3EF]/25 focus-within:border-[#FF4D00]/60!";
  const shown = draft ?? String(value);

  const stepBtn = (dir: 1 | -1) => {
    const off = disabled || (dir === 1 ? value >= max : value <= min);
    return (
      <button
        type="button"
        tabIndex={-1}
        disabled={off}
        aria-label={dir === 1 ? "Increase" : "Decrease"}
        className={`pk-step ${dir === 1 ? "border-l" : "border-r"} border-[#2A2A2A]`}
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === "mouse") return;
          e.preventDefault();
          (e.currentTarget.closest("[data-stepper]")?.querySelector("[role=spinbutton]") as HTMLElement | null)?.focus({ preventScroll: true });
          startHold(dir);
        }}
        onPointerUp={stopHold}
        onPointerLeave={stopHold}
        onPointerCancel={stopHold}
        onClick={(e) => {
          // Keyboard activation only: pointer presses already stepped on pointerdown.
          if (e.detail === 0) set(value + dir * step);
        }}
      >
        <svg aria-hidden="true" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.4">
          <path d={dir === 1 ? "M6 1v10M1 6h10" : "M1 6h10"} />
        </svg>
      </button>
    );
  };

  return (
    <div data-stepper className={`relative flex ${h} items-stretch border font-mono text-[12px] text-[#F5F3EF] transition-colors duration-300 ${fill} ${tone} ${disabled ? "opacity-60" : ""} ${className}`}>
      {stepBtn(-1)}
      <div
        id={readoutId}
        role="spinbutton"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={unit ? `${value} ${unit}` : undefined}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        aria-disabled={disabled || undefined}
        data-editing={draft !== null}
        onKeyDown={onKey}
        onBlur={commitDraft}
        className="pk-readout relative flex min-w-0 flex-1 cursor-text items-center justify-center gap-2 select-none"
      >
        <span className="tabular text-[13px]">{shown}</span>
        {unit ? <span className="text-[10px] uppercase tracking-[0.14em] text-[#F5F3EF]/35">{unit}</span> : null}
        {draft !== null ? <span aria-hidden="true" className="-ml-1.5 h-3.5 w-px animate-pulse bg-[#FF4D00]" /> : null}
        <span aria-hidden="true" className="pk-rule" style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress))})` }} />
      </div>
      {stepBtn(1)}
    </div>
  );
}
