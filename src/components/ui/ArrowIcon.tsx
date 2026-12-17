/**
 * ArrowIcon — the site's one arrow. Replaces every text glyph (→ ← ↗ ↔) with an inline <svg>.
 *
 * Same vocabulary as the Field.tsx select chevron and HowItWorks' SubmitIcon: stroke-only, 1.5 weight on a
 * 24-unit grid, butt caps + mitred joins (square, to match `rounded-none` buttons), `currentColor` so it takes the
 * label's colour on hover / disabled / adaptive-blend states, and sized in `em` so it tracks the adjacent type.
 *
 * Decorative by default (`aria-hidden`, because the arrow always sits beside a text label). Pass `label` only when
 * the arrow is the sole content of a control; it then becomes `role="img"` with an accessible name.
 */
type Direction = 'right' | 'left' | 'up-right' | 'left-right';

const PATHS: Record<Direction, string> = {
  right: 'M3 12h18M14 5l7 7-7 7',
  left: 'M21 12H3M10 5l-7 7 7 7',
  'up-right': 'M6 18L18 6M8 6h10v10',
  'left-right': 'M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4',
};

interface Props {
  direction?: Direction;
  /** Extra classes: spacing from the label (`ml-2`), colour, transforms. */
  className?: string;
  /** Tailwind size classes. Default tracks the surrounding font size. */
  sizeClass?: string;
  strokeWidth?: number;
  /** Accessible name. Omit when the arrow is next to visible text. */
  label?: string;
}

export function ArrowIcon({
  direction = 'right',
  className = '',
  sizeClass = 'h-[1em] w-[1em]',
  strokeWidth = 1.5,
  label,
}: Props) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      className={`inline-block shrink-0 align-[-0.125em] ${sizeClass} ${className}`.trim()}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true, focusable: 'false' })}
    >
      <path d={PATHS[direction]} />
    </svg>
  );
}
