import { MARK_BASE, MARK_HILITE, MARK_INK } from './nemoMarkPaths';

/**
 * The eraser, drawn as a small isometric block (after the reference icon) in the site's own materials:
 *   top    paper        (--paper  #F5F3EF)  lit face
 *   front  paper-dim    (--paper-dim #D8D5D0) carrying the orange "N" mark, like the stamp's tile
 *   side   orange       (--orange #FF4D00)  solid, the same flat orange as the stamp's corner square
 * Edges are 1.5px ink hairlines (non-scaling, so they stay hairlines at any sprite size, the way every border on
 * the site does). The ink only has to carry the silhouette against bright content; on the dark page the faces do.
 *
 * Geometry: a 100 x 64 front face with a (80, -76) depth. The ground contact (the base) is the parallelogram
 * (20,148) (120,148) (200,72) (100,72), whose centre (110, 110) is the anchor eraserWipe positions on the path.
 * The viewBox below is 192 x 152, so the anchor sits at exactly 50% / 71.05% of the box (see .ew-sprite in
 * eraserWipe.css, which relies on those two numbers).
 */
const INK = '#080808';
const PAPER = '#F5F3EF';
const PAPER_DIM = '#D8D5D0';
const ORANGE = '#FF4D00';

export function EraserIcon({ className }: { className?: string }) {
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
        <filter id="ew-shadow" x="-30%" y="-30%" width="160%" height="170%" colorInterpolationFilters="sRGB">
          <feGaussianBlur stdDeviation="7" />
        </filter>
      </defs>

      {/* Contact shadow: the base, pushed down and softened. Invisible on the dark page, grounds it on bright content. */}
      <polygon points="20,160 120,160 200,84 100,84" fill="#000" opacity="0.55" filter="url(#ew-shadow)" />

      <g strokeLinejoin="round" strokeLinecap="round" strokeWidth="1.5" stroke={INK}>
        {/* side (right) */}
        <polygon points="120,84 200,8 200,72 120,148" fill={ORANGE} vectorEffect="non-scaling-stroke" />
        {/* front */}
        <polygon points="20,84 120,84 120,148 20,148" fill={PAPER_DIM} vectorEffect="non-scaling-stroke" />
        {/* top */}
        <polygon points="20,84 120,84 200,8 100,8" fill={PAPER} vectorEffect="non-scaling-stroke" />
      </g>

      {/* The mark on the front face, centred (face is 100 x 64 at 20,84). */}
      <svg x="52" y="98" width="36" height="36" viewBox="0 0 40 40">
        <g transform="translate(-0.006521 -6.48619) scale(0.043306)" fillRule="evenodd" strokeWidth={0.25} strokeLinejoin="round">
          <path d={MARK_BASE} fill={ORANGE} stroke={ORANGE} />
          <path d={MARK_HILITE} fill="#ffffff" stroke="#ffffff" />
          <path d={MARK_INK} fill="#010101" stroke="#010101" />
        </g>
      </svg>
    </svg>
  );
}
