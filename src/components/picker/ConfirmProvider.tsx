"use client";

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { getLenis } from "@/lib/smoothScroll";
import "./picker.css";

export type ConfirmOptions = {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** `danger` tints the frame and is for actions that cannot be undone. */
  tone?: "default" | "danger";
  /** Small label above the title. */
  eyebrow?: string;
};

type Ask = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Ask | null>(null);

/** Replaces window.confirm(): `if (!(await confirm({ title: "Delete this?", tone: "danger" }))) return;` */
export function useConfirm(): Ask {
  const ask = useContext(ConfirmContext);
  if (!ask) throw new Error("useConfirm must be used inside <ConfirmProvider>.");
  return ask;
}

const LEAVE_MS = 620;

/**
 * Mounts one confirm dialog for the whole subtree and hands out a promise-returning `confirm`. The dialog is an
 * alertdialog: focus lands on Cancel (the safe answer), Tab stays inside it, Escape or a press on the scrim cancels,
 * focus returns to whatever opened it, and smooth scrolling is paused underneath.
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const uid = useId();
  const [view, setView] = useState<ConfirmOptions | null>(null);
  const [open, setOpen] = useState(false);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const stoppedLenis = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  const settle = useCallback((ok: boolean) => {
    const resolve = resolver.current;
    if (!resolve) return;
    resolver.current = null;
    resolve(ok);
    setOpen(false);
  }, []);

  const ask = useCallback<Ask>(
    (options) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false);
        resolver.current = resolve;
        returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setView(options);
        setOpen(true);
      }),
    [],
  );

  // Exit: let the dialog finish leaving, then unmount it and give focus back.
  useEffect(() => {
    if (open || !view) return;
    const id = setTimeout(() => {
      setView(null);
      returnTo.current?.focus({ preventScroll: true });
      returnTo.current = null;
    }, LEAVE_MS);
    return () => clearTimeout(id);
  }, [open, view]);

  // Scroll lock + initial focus while open.
  useEffect(() => {
    if (!open) return;
    const lenis = getLenis();
    if (lenis) {
      lenis.stop();
      stoppedLenis.current = true;
    }
    const raf = requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true }));
    return () => {
      cancelAnimationFrame(raf);
      if (stoppedLenis.current) {
        getLenis()?.start();
        stoppedLenis.current = false;
      }
    };
  }, [open]);

  // Anything still pending when the provider unmounts answers "no".
  useEffect(
    () => () => {
      resolver.current?.(false);
      resolver.current = null;
    },
    [],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      settle(false);
      return;
    }
    if (e.key !== "Tab") return;
    const stops = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? []);
    if (!stops.length) return;
    const first = stops[0];
    const last = stops[stops.length - 1];
    const here = document.activeElement;
    if (e.shiftKey && (here === first || !dialogRef.current?.contains(here))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (here === last || !dialogRef.current?.contains(here))) {
      e.preventDefault();
      first.focus();
    }
  };

  const value = useMemo(() => ask, [ask]);
  const state = open ? "open" : "closed";
  const danger = view?.tone === "danger";
  const button = "magnetic-btn inline-flex h-11 items-center justify-center rounded-none px-6 text-[11px] font-bold uppercase tracking-widest";

  return (
    <ConfirmContext.Provider value={value}>
      {children}
      {view && typeof document !== "undefined"
        ? createPortal(
            <>
              <div className="pk-scrim pk-scrim--modal" data-state={state} aria-hidden="true" onClick={() => settle(false)} />
              <div className="pk-dialog-wrap">
                <div
                  ref={dialogRef}
                  role="alertdialog"
                  aria-modal="true"
                  aria-labelledby={`${uid}-title`}
                  aria-describedby={view.body ? `${uid}-body` : undefined}
                  tabIndex={-1}
                  data-state={state}
                  data-tone={view.tone ?? "default"}
                  data-lenis-prevent=""
                  className="pk-dialog"
                  onKeyDown={onKeyDown}
                >
                  <div className="p-7 md:p-8">
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-[10px] uppercase tracking-[0.3em] text-[#FF4D00]">{view.eyebrow ?? (danger ? "Irreversible" : "Confirm")}</span>
                      <div className="h-px w-8 bg-[#FF4D00]" />
                    </div>
                    <h2 id={`${uid}-title`} className="mt-5 font-display text-[22px] font-black uppercase leading-[1.05] tracking-tight text-[#F5F3EF]">
                      {view.title}
                    </h2>
                    {view.body ? (
                      <div id={`${uid}-body`} className="mt-3 font-body text-[13px] leading-relaxed text-[#F5F3EF]/60">
                        {view.body}
                      </div>
                    ) : null}
                    <div className="mt-8 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                      <button type="button" data-autofocus="" onClick={() => settle(false)} className={`${button} magnetic-btn--dark`}>
                        <span className="relative z-10">{view.cancelLabel ?? "Cancel"}</span>
                      </button>
                      <button type="button" onClick={() => settle(true)} className={`${button} bg-[#F5F3EF] text-[#080808]`}>
                        <span className="relative z-10">{view.confirmLabel ?? "Confirm"}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </>,
            document.body,
          )
        : null}
    </ConfirmContext.Provider>
  );
}
