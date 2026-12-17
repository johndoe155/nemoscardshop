"use client";

import "./picker.css";

type Props = {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  id?: string;
  name?: string;
  invalid?: boolean;
  disabled?: boolean;
  describedBy?: string;
  /** Accessible name when the box is not wrapped in a <label>. */
  label?: string;
  className?: string;
};

/**
 * The square tick box. Unticked it is a #111 cell on the site's hairline; ticking wipes the orange fill in from the left
 * (the same draw as the .magnetic-btn hover) and strokes the tick over it. role="checkbox" on a real button, so
 * Space toggles, a wrapping <label> forwards its clicks, and the global focus ring applies.
 */
export function Checkbox({ checked, onCheckedChange, id, name, invalid = false, disabled = false, describedBy, label, className = "" }: Props) {
  return (
    <>
      <button
        id={id}
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        aria-label={label}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className={`pk-check cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
      >
        <svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square">
          <path d="M1.8 6.5l3 3L10.2 3" />
        </svg>
      </button>
      {name ? <input type="hidden" name={name} value={checked ? "on" : ""} /> : null}
    </>
  );
}
