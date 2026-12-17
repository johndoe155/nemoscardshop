/**
 * Inline SVG stand-in for the ◍ glyph (circle with vertical hatching), same drawing as HowItWorks' SubmitIcon.
 *
 * Neither Syne nor Mona Sans has U+25CD, so as text it falls back to whatever symbol font the device happens to
 * have (Android famously draws a plain white disc). Sized in em and coloured via currentColor, so it drops into any
 * `font-mono text-[Npx]` slot exactly where the character used to sit.
 */
export function DiskGlyph({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className={`block h-[0.9em] w-[0.9em] ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M6 4V20M9 2.46V21.54M12 2V22M15 2.46V21.54M18 4V20" />
    </svg>
  );
}
