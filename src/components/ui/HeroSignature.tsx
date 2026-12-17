import {
  SIGNATURE_DOT,
  SIGNATURE_FLOURISH,
  SIGNATURE_NAME,
  SIGNATURE_TILT,
  SIGNATURE_VIEWBOX,
} from './heroSignaturePaths';
import '../heroSignature.css';

/**
 * The hand-signed "Nemo" that closes the hero intro, as inline SVG (crisp at every size, no raster).
 *
 * Presentation only: the scroll-linked writing is driven by lib/heroSignature.ts through the custom properties and `data-state` that
 * components/heroSignature.css reads. Both pen strokes carry `pathLength="1"`, so the dash maths is resolution independent. The thin
 * offset copy under each stroke is the asset's "pen pressure" line.
 *
 * Sizing is the caller's job (`className`): the mark fills its box (`preserveAspectRatio` keeps it whole and right-aligned).
 *
 * `placement` picks which driver owns the mark: 'hero' (default) is written by the hero's scroll progress (lib/heroSignature.ts,
 * [data-hero-sign]); 'about' is a second copy that writes itself once, when it scrolls fully into view (lib/useAboutSignature.ts,
 * [data-about-sign], components/aboutSignature.css).
 */
export function HeroSignature({ className = '', placement = 'hero' }: { className?: string; placement?: 'hero' | 'about' }) {
  const hook = placement === 'about' ? { 'data-about-sign': true } : { 'data-hero-sign': true };
  return (
    <div className={`hero-sign ${className}`} {...hook} data-state="pending">
      <svg
        className="hero-sign__svg"
        xmlns="http://www.w3.org/2000/svg"
        viewBox={SIGNATURE_VIEWBOX}
        preserveAspectRatio="xMaxYMid meet"
        role="img"
        aria-label="Nemo signature"
        focusable="false"
      >
        <g transform={SIGNATURE_TILT}>
          <path className="hero-sign__ink hero-sign__ink--shade hero-sign__ink--name" pathLength={1} transform="translate(1.6 1.2)" d={SIGNATURE_NAME} />
          <path className="hero-sign__ink hero-sign__ink--name" pathLength={1} d={SIGNATURE_NAME} />
          <path className="hero-sign__ink hero-sign__ink--shade hero-sign__ink--flourish" pathLength={1} transform="translate(1.4 1.6)" d={SIGNATURE_FLOURISH} />
          <path className="hero-sign__ink hero-sign__ink--flourish" pathLength={1} d={SIGNATURE_FLOURISH} />
          <circle className="hero-sign__dot" cx={SIGNATURE_DOT.cx} cy={SIGNATURE_DOT.cy} r={SIGNATURE_DOT.r} />
        </g>
      </svg>
    </div>
  );
}
