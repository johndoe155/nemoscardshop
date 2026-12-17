"use client";

import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import "./picker.css";

type Props = {
  /** Accepted MIME types. They filter the OS dialog; a dropped file bypasses that, so callers still validate. */
  accept: readonly string[];
  /** Called with the chosen or dropped file (single-file mode). */
  onFile?: (file: File) => void;
  /** Accept several files at once: the picker allows a multi-select and a drop may carry many. */
  multiple?: boolean;
  /** Multi-file mode: called once with every file of one pick or drop. Falls back to `onFile` per file. */
  onFiles?: (files: File[]) => void;
  /** `stage` is the big storefront drop target; `compact` is the admin field that also shows the chosen file. */
  variant?: "stage" | "compact";
  /** Compact only: the file currently chosen. */
  file?: File | null;
  onClear?: () => void;
  busy?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  title?: string;
  hint?: ReactNode;
  /** Accessible name for the browse button. */
  label?: string;
  describedBy?: string;
  className?: string;
};

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * Drop target + file picker. The browser's file input stays in the DOM only as the thing that opens the OS dialog (it
 * is visually removed and unreachable); everything you see and tab to is ours. Drag a file over and the corner marks
 * close in and the plus turns a quarter-turn; once chosen (compact) the file shows as a thumbnail row with Replace
 * and Remove.
 */
export function FileDrop({ accept, onFile, multiple = false, onFiles, variant = "stage", file = null, onClear, busy = false, disabled = false, invalid = false, title, hint, label, describedBy, className = "" }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const depth = useRef(0);
  const [over, setOver] = useState(false);
  const locked = busy || disabled;

  // Derived, not state: the preview URL is a pure function of `file`, so a memo avoids the extra
  // render an effect+setState pair would cost, and the cleanup revokes the previous blob.
  const thumb = useMemo(() => {
    if (!file || !file.type.startsWith("image/")) return null;
    return URL.createObjectURL(file);
  }, [file]);

  useEffect(() => {
    if (!thumb) return;
    return () => URL.revokeObjectURL(thumb);
  }, [thumb]);

  const browse = () => {
    if (!locked) inputRef.current?.click();
  };

  /** Hands one pick or drop to the caller: the whole list in multi mode, the first file otherwise. */
  const deliver = (files: File[]) => {
    if (files.length === 0) return;
    if (!multiple) onFile?.(files[0]);
    else if (onFiles) onFiles(files);
    else files.forEach((f) => onFile?.(f));
  };

  const drop = {
    onDragEnter: (e: DragEvent) => {
      if (locked || !hasFiles(e)) return;
      e.preventDefault();
      depth.current += 1;
      setOver(true);
    },
    onDragOver: (e: DragEvent) => {
      if (locked || !hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: () => {
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (locked) return;
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      deliver(Array.from(e.dataTransfer.files ?? []));
    },
  };

  const input = (
    <input
      ref={inputRef}
      type="file"
      accept={accept.join(",")}
      multiple={multiple}
      tabIndex={-1}
      aria-hidden="true"
      className="sr-only"
      onChange={(e) => {
        // Copy the list before clearing the input: clearing empties the live FileList.
        const files = Array.from(e.target.files ?? []);
        e.target.value = "";
        deliver(files);
      }}
    />
  );

  const corners = (["tl", "tr", "bl", "br"] as const).map((c) => <span key={c} data-c={c} aria-hidden="true" className="pk-drop-corner" />);

  if (variant === "compact" && file) {
    return (
      <div {...drop} data-over={over} className={`pk-drop flex items-center gap-4 border bg-[#141414] p-3 transition-colors duration-300 ${over ? "border-[#FF4D00]" : invalid ? "border-[#FF4D00]" : "border-[#2A2A2A]"} ${className}`}>
        {input}
        <div className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden border border-[#1A1A1A] bg-[#080808]">
          {thumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={thumb} alt="" className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="font-mono text-[9px] uppercase tracking-widest text-[#F5F3EF]/30">File</span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-[12px] text-[#F5F3EF]">{file.name}</div>
          <div className="tabular mt-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-[#F5F3EF]/35">{formatBytes(file.size)}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" disabled={locked} onClick={browse} className="h-8 px-3 font-mono text-[10px] uppercase tracking-wider text-[#F5F3EF]/60 transition-colors duration-300 hover:text-white disabled:opacity-50">
            Replace
          </button>
          <button type="button" disabled={locked} onClick={onClear} className="h-8 px-3 font-mono text-[10px] uppercase tracking-wider text-[#FF4D00]/80 transition-colors duration-300 hover:text-[#FF4D00] disabled:opacity-50">
            Remove
          </button>
        </div>
      </div>
    );
  }

  const stage = variant === "stage";
  return (
    <div
      {...drop}
      data-over={over}
      className={`pk-drop relative border border-dashed transition-colors duration-300 ${stage ? "h-[160px]" : "h-[104px]"} ${over ? "border-[#FF4D00] bg-[#111]" : invalid ? "border-[#FF4D00]" : "border-[#2A2A2A] bg-[#111]/50 hover:border-[#FF4D00]/50 hover:bg-[#111]"} ${className}`}
    >
      {input}
      {corners}
      <button
        type="button"
        disabled={locked}
        onClick={browse}
        aria-label={label ?? title ?? "Choose a file"}
        aria-describedby={describedBy}
        className="group flex h-full w-full cursor-pointer flex-col items-center justify-center px-4 text-center disabled:cursor-not-allowed"
      >
        <span className={`font-mono text-[10px] tracking-widest transition-colors duration-300 ${over ? "text-[#FF4D00]" : "text-[#F5F3EF]/40 group-hover:text-[#F5F3EF]/70"}`}>
          {over ? "RELEASE TO ADD" : (title ?? "DROP A FILE, OR CLICK")}
        </span>
        {hint ? <span className={`mt-1 font-mono text-[9px] ${stage ? "text-[#F5F3EF]/20" : "text-[#F5F3EF]/30"}`}>{hint}</span> : null}
        {stage ? (
          <span aria-hidden="true" className="pk-drop-plus mt-4 grid h-8 w-8 place-items-center border border-[#2A2A2A] font-mono text-[#F5F3EF]/60 group-hover:border-[#FF4D00]/50">
            +
          </span>
        ) : null}
      </button>
    </div>
  );
}
