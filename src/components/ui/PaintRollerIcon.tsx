import { MARK_BASE, MARK_HILITE, MARK_INK } from './nemoMarkPaths';

/**
 * The paint roller, the eraser's counterpart: the tool the footer wipe swaps to while it is restoring the page
 * (components/FooterEraser.tsx, lib/eraserWipe.ts). Drawn after the reference icon (a drum on a wire frame with a
 * grip) in the same vocabulary as EraserIcon:
 *   drum      paper-dim  (--paper-dim #D8D5D0) with a paper highlight and the orange "N" mark, like the eraser's face
 *   end cap   orange     (--orange #FF4D00)     the same flat orange as the eraser's side
 *   grip      orange, with ink ridges
 *   frame     a paper core inside an ink outline, so the thin wire reads on the dark page (where ink would vanish)
 *             and on bright content (where paper would)
 * Edges are the same 1.5px ink hairlines (non-scaling, so they stay hairlines at any sprite size). The frame's outline
 * is two of them either side of its core: 7px of ink around 4px of paper.
 *
 * Geometry: the same 192 x 152 box as EraserIcon, so the two swap in place. The drum's centre (110, 110) is the ground
 * contact, the anchor lib/eraserWipe.ts positions on the path, which sits at exactly 50% / 71.05% of the box (see
 * .ew-sprite in eraserWipe.css). The drum is 140 wide (about the width of the eraser's base) and 56 tall.
 */
const INK = '#080808';
const PAPER = '#F5F3EF';
const PAPER_DIM = '#D8D5D0';
const ORANGE = '#FF4D00';

/**
 * The frame: it starts on the orange end cap, runs out, up, back over the drum, then up again as a neck that ends square
 * against the base of the grip.
 */
const FRAME = 'M173 110H196V68H110V52';
/**
 * The frame's end on the cap: a squashed half-ellipse (3 wide, 3.5 tall, the end cap's own squashed proportion) bulging
 * back along the wire, in ink with a smaller paper one inside it, so the end carries the same ink outline as the wire.
 */
const END_INK = 'M173 106.5A3 3.5 0 0 0 173 113.5Z';
const END_CORE = 'M173 108A1.5 2 0 0 0 173 112Z';

/** The drum's silhouette: a rounded cylinder, 46..174 along x with 12 x 28 end arcs. */
const DRUM = 'M46 82H174A12 28 0 0 1 174 138H46A12 28 0 0 1 46 82Z';

export function PaintRollerIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="14 2 192 152"
      className={className}
      aria-hidden="true"
      focusable="false"
      overflow="visible"
    >
      <defs>
        <filter id="ew-roller-shadow" x="-30%" y="-90%" width="160%" height="280%" colorInterpolationFilters="sRGB">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>

      {/* Contact shadow, as on the eraser: invisible on the dark page, grounds it on bright content. */}
      <ellipse cx="110" cy="146" rx="72" ry="9" fill="#000" opacity="0.55" filter="url(#ew-roller-shadow)" />

      {/* Drum, then its end cap and highlight. */}
      <g strokeLinejoin="round" strokeLinecap="round" strokeWidth="1.5" stroke={INK}>
        <path d={DRUM} fill={PAPER_DIM} vectorEffect="non-scaling-stroke" />
        <ellipse cx="174" cy="110" rx="12" ry="28" fill={ORANGE} vectorEffect="non-scaling-stroke" />
      </g>
      <path d="M56 92H160" fill="none" stroke={PAPER} strokeWidth="5" strokeLinecap="round" opacity="0.95" />

      {/* Frame: lies on the orange end cap and ends there in a curved, outlined end. Ink outline, paper core. */}
      <g fill="none" strokeLinecap="butt" strokeLinejoin="round">
        <path d={FRAME} stroke={INK} strokeWidth="7" vectorEffect="non-scaling-stroke" />
        <path d={FRAME} stroke={PAPER_DIM} strokeWidth="4" vectorEffect="non-scaling-stroke" />
      </g>
      <path d={END_INK} fill={INK} />
      <path d={END_CORE} fill={PAPER_DIM} />

      {/* The mark, centred on the grey face: the body runs x = 34 to the cap's near edge at 162, so its centre is 98. */}
      <svg x="81" y="93" width="34" height="34" viewBox="0 0 40 40">
        <g transform="translate(-0.006521 -6.48619) scale(0.043306)" fillRule="evenodd" strokeWidth={0.25} strokeLinejoin="round">
          <path d={MARK_BASE} fill={ORANGE} stroke={ORANGE} />
          <path d={MARK_HILITE} fill="#ffffff" stroke="#ffffff" />
          <path d={MARK_INK} fill="#010101" stroke="#010101" />
        </g>
      </svg>

      {/* Grip: a plain rectangle standing straight on the frame's neck, with ink ridges. */}
      <g transform="translate(110 52)" strokeLinejoin="miter" strokeWidth="1.5" stroke={INK}>
        <rect x="-8" y="-48" width="16" height="48" fill={ORANGE} vectorEffect="non-scaling-stroke" />
        <path d="M-8 -10H8M-8 -18H8M-8 -26H8M-8 -34H8M-8 -42H8" fill="none" strokeOpacity="0.4" vectorEffect="non-scaling-stroke" />
      </g>
    </svg>
  );
}
