"use client";

import { useId, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { Select, type SelectOption } from "@/components/picker/Select";
import { Checkbox } from "@/components/picker/Checkbox";

/**
 * Form primitives that match the Forge / OrderStatus inputs exactly: 48px tall, #111 fill,
 * #2A2A2A border, Mona Sans 12px, orange focus border, Mona Sans 10px uppercase labels.
 * Error state: orange border + orange 10px message wired through aria-invalid / aria-describedby.
 *
 * Text entry stays a real <input>/<textarea> (the keyboard and IME need one); every choosing control (select, checkbox)
 * is drawn by components/picker instead of the browser.
 */

export const inputBase =
  "w-full h-12 px-4 bg-[#111] border font-mono text-[12px] text-[#F5F3EF] placeholder:text-[#F5F3EF]/20 outline-none transition-colors duration-300 focus:border-[#FF4D00]/60 disabled:opacity-60";

export const inputTone = (error?: string | null, extra = "") =>
  `${inputBase} ${error ? "border-[#FF4D00]" : "border-[#2A2A2A]"} ${extra}`.trim();

export const labelClass = "flex items-baseline justify-between gap-3 font-mono text-[10px] tracking-widest text-[#F5F3EF]/50 mb-2 uppercase";

export function FieldLabel({ htmlFor, hint, children }: { htmlFor?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className={labelClass}>
      <span>{children}</span>
      {hint ? <span className="normal-case tracking-normal text-[#F5F3EF]/30 font-medium">{hint}</span> : null}
    </label>
  );
}

export function FieldError({ id, children }: { id: string; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 font-mono text-[10px] leading-snug text-[#FF4D00]">
      {children}
    </p>
  );
}

type BaseProps = { label: ReactNode; error?: string | null; hint?: ReactNode; className?: string; id?: string };

export function TextField({ label, error, hint, className = "", id, ...props }: BaseProps & InputHTMLAttributes<HTMLInputElement>) {
  const auto = useId();
  const inputId = id ?? auto;
  const errorId = `${inputId}-error`;
  return (
    <div className={className}>
      <FieldLabel htmlFor={inputId} hint={hint}>
        {label}
      </FieldLabel>
      <input id={inputId} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} className={inputTone(error)} {...props} />
      <FieldError id={errorId}>{error}</FieldError>
    </div>
  );
}

export function TextAreaField({ label, error, hint, className = "", id, ...props }: BaseProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const auto = useId();
  const inputId = id ?? auto;
  const errorId = `${inputId}-error`;
  return (
    <div className={className}>
      <FieldLabel htmlFor={inputId} hint={hint}>
        {label}
      </FieldLabel>
      <textarea
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className={inputTone(error, "h-auto min-h-[120px] py-3.5 leading-relaxed resize-none")}
        {...props}
      />
      <FieldError id={errorId}>{error}</FieldError>
    </div>
  );
}

type SelectFieldProps = BaseProps & {
  options: readonly SelectOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  name?: string;
  searchable?: boolean;
};

export function SelectField({ label, error, hint, className = "", id, options, value, onValueChange, placeholder, required, disabled, name, searchable }: SelectFieldProps) {
  const auto = useId();
  const inputId = id ?? auto;
  const errorId = `${inputId}-error`;
  return (
    <div className={className}>
      <FieldLabel htmlFor={inputId} hint={hint}>
        {label}
      </FieldLabel>
      <Select
        id={inputId}
        name={name}
        label={typeof label === "string" ? label : undefined}
        options={options}
        value={value}
        onValueChange={onValueChange}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        searchable={searchable}
        invalid={Boolean(error)}
        describedBy={error ? errorId : undefined}
      />
      <FieldError id={errorId}>{error}</FieldError>
    </div>
  );
}

type CheckboxFieldProps = BaseProps & { checked: boolean; onCheckedChange: (checked: boolean) => void; disabled?: boolean; name?: string };

export function CheckboxField({ label, error, hint, className = "", id, checked, onCheckedChange, disabled, name }: CheckboxFieldProps) {
  const auto = useId();
  const inputId = id ?? auto;
  const errorId = `${inputId}-error`;
  return (
    <div className={className}>
      <label htmlFor={inputId} className="flex items-start gap-3 cursor-pointer select-none">
        <Checkbox id={inputId} name={name} checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} invalid={Boolean(error)} describedBy={error ? errorId : undefined} className="mt-px" />
        <span className="font-body text-[12px] leading-relaxed text-[#F5F3EF]/70">
          {label}
          {hint ? <span className="block text-[#F5F3EF]/40">{hint}</span> : null}
        </span>
      </label>
      <FieldError id={errorId}>{error}</FieldError>
    </div>
  );
}

/**
 * Honeypot: visually removed, unreachable by keyboard, labelled like a real field so bots fill it.
 * The server treats any non-empty value as a scripted submit.
 */
export function Honeypot({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div aria-hidden="true" className="absolute -left-[9999px] top-auto h-px w-px overflow-hidden">
      <label htmlFor="website">Website</label>
      <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** Inline status panel used by every form (success / error / info / loading). */
export function FormNotice({ tone, title, children, className = "" }: { tone: "success" | "error" | "info" | "loading"; title: string; children?: ReactNode; className?: string }) {
  const tones = {
    success: "border-[#F5F3EF]/30 bg-[#F5F3EF]/5",
    error: "border-[#FF4D00]/50 bg-[#FF4D00]/10",
    info: "border-[#2A2A2A] bg-[#111]",
    loading: "border-[#2A2A2A] bg-[#111]",
  } as const;
  const labelTones = {
    success: "text-[#F5F3EF]",
    error: "text-[#FF4D00]",
    info: "text-[#F5F3EF]/60",
    loading: "text-[#FF4D00]",
  } as const;
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      aria-live="polite"
      className={`p-4 border ${tones[tone]} ${className}`}
    >
      <div className={`flex items-center gap-2 font-mono text-[10px] tracking-widest uppercase ${labelTones[tone]}`}>
        {tone === "loading" ? <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#FF4D00] animate-pulse" /> : null}
        {tone === "success" ? <span aria-hidden="true">✓</span> : null}
        {tone === "error" ? <span aria-hidden="true">!</span> : null}
        {title}
      </div>
      {children ? <div className="mt-1.5 font-body text-[13px] leading-relaxed text-[#F5F3EF]/70">{children}</div> : null}
    </div>
  );
}
