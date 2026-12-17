'use client';
import type { SVGProps } from 'react';
import '../orbBadge.css';
import { MARK_BASE, MARK_HILITE, MARK_INK } from './nemoMarkPaths';

/**
 * The N of the orb badge, as drawn by the footer eraser outro: the three-layer "N" at half the diameter, in the black-N
 * colourway (logo-mark-black-n.svg: black body, white sticker edge, orange face). The outlines are the shared ones
 * (nemoMarkPaths.ts), byte for byte; only the layer colours differ from the orange mark. Styling lives in
 * components/orbBadge.css (tokens on :root), shared with the footer disc's tile and ring (components/eraserWipe.css).
 *
 * In the unit space of the badge (radius 1, viewBox -1 -1 2 2) so the footer's numbers apply as they are.
 */

/** The N at half the diameter. Paints with the --orb-badge-mark-* tokens. */
export function OrbBadgeMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg x="-0.5" y="-0.5" width="1" height="1" viewBox="0 0 40 40" shapeRendering="geometricPrecision" {...props}>
      <g transform="translate(-0.006521 -6.48619) scale(0.043306)" fillRule="evenodd" strokeWidth={0.25} strokeLinejoin="round">
        <path className="orb-badge__mark-base" d={MARK_BASE} />
        <path className="orb-badge__mark-hilite" d={MARK_HILITE} />
        <path className="orb-badge__mark-ink" d={MARK_INK} />
      </g>
    </svg>
  );
}
