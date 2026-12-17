"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export type ToastTone = "success" | "error" | "info";

export interface ToastOptions {
  tone?: ToastTone;
  title: string;
  body?: ReactNode;
  /** One optional button, e.g. "Undo". Pressing it dismisses the toast. */
  action?: { label: string; onClick: () => void };
  /** How long it stays, in ms. `0` keeps it until dismissed. Defaults: 5 s, 9 s for errors. */
  durationMs?: number;
}

interface ToastEntry extends ToastOptions {
  id: number;
}

interface ToastApi {
  show: (options: ToastOptions) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

/** `const toast = useToast(); toast.show({ tone: "success", title: "Saved" });` */
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast must be used inside <ToastProvider>.");
  return api;
}

const MAX_VISIBLE = 4;

const TONE_STYLES: Record<ToastTone, { frame: string; label: string }> = {
  success: { frame: "border-[#00E5FF]/40", label: "text-[#00E5FF]" },
  error: { frame: "border-[#FF4D00]/60", label: "text-[#FF4D00]" },
  info: { frame: "border-[#2A2A2A]", label: "text-[#F5F3EF]/60" },
};

function ToastCard({ toast, onDismiss }: { toast: ToastEntry; onDismiss: (id: number) => void }) {
  const tone = toast.tone ?? "info";
  const style = TONE_STYLES[tone];
  const duration = toast.durationMs ?? (tone === "error" ? 9000 : 5000);
  const [paused, setPaused] = useState(false);

  // Auto-dismiss, paused while the pointer or keyboard focus is on the toast so an action stays reachable.
  useEffect(() => {
    if (duration === 0 || paused) return;
    const timer = setTimeout(() => onDismiss(toast.id), duration);
    return () => clearTimeout(timer);
  }, [duration, paused, onDismiss, toast.id]);

  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`pointer-events-auto w-full max-w-[380px] border bg-[#0F0F0F]/95 backdrop-blur px-4 py-3 shadow-[0_12px_40px_rgba(0,0,0,0.5)] font-mono ${style.frame}`}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className={`text-[10px] font-bold uppercase tracking-widest ${style.label}`}>{toast.title}</div>
          {toast.body ? <div className="mt-1 text-[11px] leading-snug text-[#F5F3EF]/70 break-words">{toast.body}</div> : null}
          {toast.action ? (
            <button
              type="button"
              onClick={() => {
                toast.action?.onClick();
                onDismiss(toast.id);
              }}
              className="mt-2 h-7 px-3 border border-[#2A2A2A] bg-[#141414] text-[10px] uppercase tracking-wider text-[#F5F3EF]/80 hover:text-white hover:border-[#FF4D00]/50 transition-colors"
            >
              {toast.action.label}
            </button>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => onDismiss(toast.id)}
          aria-label="Dismiss notification"
          className="-mr-1 -mt-1 h-6 w-6 shrink-0 text-[#F5F3EF]/40 hover:text-white transition-colors"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
    </div>
  );
}

/**
 * One toast stack for the admin area. Confirmations ("Saved", "Uploaded 8 of 10") need to be seen
 * without moving the page, and a list the admin is working down must not reflow because a banner
 * appeared above it, so feedback lives in a fixed corner stack instead of inline notices.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);
  const show = useCallback((options: ToastOptions) => {
    const id = nextId.current++;
    setToasts((list) => [...list, { ...options, id }].slice(-MAX_VISIBLE));
    return id;
  }, []);

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-end gap-2 p-4 sm:p-6" aria-live="polite">
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}
