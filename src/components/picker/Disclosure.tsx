"use client";

import { useId, useState, type ReactNode } from "react";
import "./picker.css";

type Props = {
  title: ReactNode;
  /** Right-aligned caption, e.g. a count. */
  meta?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
};

/**
 * Collapsible section that replaces <details>/<summary>. The panel grows on a grid-rows transition (so the height is
 * animated without measuring anything), the plus draws itself into a minus, and the collapsed content is `inert` so it
 * cannot be tabbed into or read out while it is hidden.
 */
export function Disclosure({ title, meta, defaultOpen = false, children, className = "" }: Props) {
  const uid = useId();
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = `${uid}-body`;
  const headId = `${uid}-head`;

  return (
    <section className={`border border-[#1A1A1A] bg-[#0F0F0F] ${className}`}>
      <button
        id={headId}
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
        className="flex h-12 w-full cursor-pointer items-center justify-between gap-4 px-5 text-left font-mono text-[11px] uppercase tracking-widest text-[#F5F3EF]/70 transition-colors duration-300 hover:text-white"
      >
        <span>{title}</span>
        <span className="flex items-center gap-4">
          {meta ? <span className="tabular text-[#F5F3EF]/30">{meta}</span> : null}
          <span aria-hidden="true" className="pk-glyph text-[#F5F3EF]/50" />
        </span>
      </button>
      <div id={bodyId} role="region" aria-labelledby={headId} data-open={open} className="pk-disc-body" inert={!open}>
        <div className="pk-disc-inner">
          <div className="border-t border-[#1A1A1A]">{children}</div>
        </div>
      </div>
    </section>
  );
}
