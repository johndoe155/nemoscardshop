import { useId } from "react";

/**
 * Shopping-bag glyph (from bag-icon.svg) as inline SVG, same drawing and geometry as the supplied file.
 *
 * The handle is knocked out of the body with a mask, so it reads as a hole rather than a second colour.
 * Coloured via currentColor (the source file hard-codes #666666) so it follows the Shop link's text colour and
 * its hover state, like DiskGlyph does. Size it from the call site with `className` (e.g. `h-5 w-auto`).
 */
export function BagGlyph({ className = "" }: { className?: string }) {
  // Unique per instance so two glyphs on one page never share (and clobber) a mask id.
  const maskId = `bag-handle-${useId().replace(/:/g, "")}`;
  return (
    <svg
      viewBox="400 480 970 1040"
      aria-hidden="true"
      focusable="false"
      shapeRendering="geometricPrecision"
      className={`block shrink-0 ${className}`}
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="400" y="480" width="970" height="1040">
          <rect x="400" y="480" width="970" height="1040" fill="#fff" />
          <g fill="none" stroke="#000" strokeWidth="62" strokeLinecap="round" strokeLinejoin="round">
            <path d="M885 880 L885 950 C885 1040 940 1078 1008 1078 C1078 1078 1135 1030 1135 950 L1135 835" />
          </g>
        </mask>
      </defs>
      <path
        fill="currentColor"
        fillRule="evenodd"
        mask={`url(#${maskId})`}
        d="M470 612 L1150 515 Q1172 512 1175 535 L1185 595 Q1187 603 1198 605 L1318 625 Q1335 630 1335 648 L1335 1295 Q1335 1320 1310 1335 L790 1475 Q730 1490 700 1465 L672 1430 Q665 1412 640 1412 L510 1412 Q445 1410 445 1340 L445 640 Q445 618 470 612 Z M500 655 L1120 568 L1128 628 Q1130 636 1142 638 L1295 678 L1260 690 L745 778 L715 770 L700 706 Z"
      />
    </svg>
  );
}
