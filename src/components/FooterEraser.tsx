'use client';
import './eraserWipe.css';
import './footerGrid.css';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useVaultStore } from '@/store/useVaultStore';
import { sounds } from '@/lib/sounds';
import { createEraserWipe, type EraserWipe } from '@/lib/eraserWipe';
import { EraserIcon } from '@/components/ui/EraserIcon';
import { PaintRollerIcon } from '@/components/ui/PaintRollerIcon';
import { OrbBadgeMark } from '@/components/ui/OrbBadge';
import { NemoWord } from '@/components/ui/NemoWord';

/**
 * Footer eraser wipe: scroll past the end of the page and an eraser wipes the screen down to the dark background.
 *
 * This component is only the markup. Behaviour lives in lib/eraserWipe.ts (input, momentum summon, scroll capture,
 * the erase canvas) and lib/eraserPath.ts (the organic zigzag); the progress / tool-direction maths is in
 * lib/eraserProgress.ts; the outro that replaces the eraser's exit (grey disc, bounces, a dash through the right edge and
 * back in from the left, then rest) lives in
 * lib/eraserOutro.ts + lib/eraserOutroCore.ts; the full-screen expansion that follows it (the badge's disc opening out behind
 * a growing N) is lib/eraserExpand.ts; the zoom that ends it (a scrubbed dive into the N, through whose letters the real hero shows,
 * and then the hero is the page) is lib/nemoZoom.ts, drawn on the stage below; the look lives in eraserWipe.css.
 *
 * The sprite holds both tools, stacked: the eraser (erasing, progress going up) and the paint roller (restoring,
 * progress going down). The controller sets data-tool on the sprite and the CSS crossfades between them.
 *
 * It renders into <body> through a portal so the fixed overlay is never affected by a transformed, filtered or
 * z-indexed ancestor, whatever the page tree around the footer does. Server snapshot is null: nothing renders on
 * the server, and the overlay mounts on the client in the same commit that hydrates.
 */

const subscribe = () => () => {};
const getHost = () => document.body;
const getServerHost = () => null;

export function FooterEraser() {
  const host = useSyncExternalStore(subscribe, getHost, getServerHost);
  const setCursor = useVaultStore((s) => s.setCursor);

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const spriteRef = useRef<HTMLDivElement>(null);
  const orbRef = useRef<HTMLDivElement>(null);
  const orbPathRef = useRef<SVGPathElement>(null);
  const expandRef = useRef<SVGSVGElement>(null);
  const expandFillRef = useRef<SVGCircleElement>(null);
  const expandRimRef = useRef<SVGCircleElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const wordRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<SVGSVGElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const wipeRef = useRef<EraserWipe | null>(null);

  useEffect(() => {
    if (!host) return;
    const root = rootRef.current;
    const canvas = canvasRef.current;
    const sprite = spriteRef.current;
    if (!root || !canvas || !sprite) return;
    const orb = orbRef.current;
    const orbPath = orbPathRef.current;
    const expand = expandRef.current;
    const expandFill = expandFillRef.current;
    const expandRim = expandRimRef.current;
    const grid = gridRef.current;
    const zoomStage = zoomRef.current;
    const wipe = createEraserWipe({
      root,
      canvas,
      sprite,
      status: statusRef.current,
      restore: restoreRef.current,
      outro:
        orb && orbPath
          ? { orb, orbPath, expand: expand && expandFill && expandRim ? { layer: expand, fill: expandFill, rim: expandRim, grid, word: wordRef.current, stage: zoomStage } : null }
          : null,
    });
    wipeRef.current = wipe;
    return () => {
      wipe.destroy();
      wipeRef.current = null;
    };
  }, [host]);

  if (!host) return null;

  return createPortal(
    <div ref={rootRef} className="ew-root" data-state="idle">
      <canvas ref={canvasRef} className="ew-canvas" aria-hidden="true" />
      <div ref={spriteRef} className="ew-sprite" data-tool="eraser" aria-hidden="true">
        <div className="ew-tool ew-tool--eraser">
          <EraserIcon />
        </div>
        <div className="ew-tool ew-tool--roller">
          <PaintRollerIcon />
        </div>
      </div>
      {/* The expansion's layer: behind the badge (so the N stays on top) and above the cleared page. Hidden until the badge
          opens. Its circle and ring are the resting badge's own disc and hairline (same tokens), redrawn at the growing
          radius by lib/eraserExpand.ts; as a vector circle it stays round and sharp all the way to full screen. */}
      <svg ref={expandRef} className="ew-expand" aria-hidden="true" focusable="false">
        <circle ref={expandFillRef} className="ew-expand__fill" />
        <circle ref={expandRimRef} className="ew-expand__rim" />
      </svg>
      {/* The NEMO'S page's background grid (lib/footerGrid.ts, components/footerGrid.css): above the paper's disc, below the badge and the
          word. Static hairlines clipped to the disc from its first frame; a cell fills only where a pointer or finger crosses it. */}
      <div ref={gridRef} className="ew-grid" aria-hidden="true">
        <div className="ew-grid__fills" />
        <div className="ew-grid__lines" />
      </div>
      <div ref={orbRef} className="ew-orb" data-phase="idle" aria-hidden="true">
        {/* The Nemo follower's corner badge (Providers.tsx), as the disc: a tile in the eraser's front-face grey, a 1px
            orange/20 ring and the black "N" at half the diameter (components/ui/OrbBadge.tsx, components/orbBadge.css). The
            physics-driven path lives in <defs> (the outro still writes its `d` and opacity) and is drawn twice with
            <use>: the grey fill at full size, and the ring inset by its own width so the outer edge stays exactly on the
            disc radius the physics pins to floor and wall. */}
        <svg className="ew-orb__body" viewBox="-1 -1 2 2" overflow="visible" focusable="false">
          <defs>
            <path ref={orbPathRef} id="ew-orb-shape" d="" />
          </defs>
          <use className="ew-orb__fill" href="#ew-orb-shape" />
          <use className="ew-orb__rim" href="#ew-orb-shape" transform="scale(0.95)" />
          <OrbBadgeMark className="ew-orb__mark" />
        </svg>
        {/* NEMO'S: the N above is the first letter; E M O ' S rise in beside it once the screen is full (lib/nemoWord.ts). */}
        <NemoWord ref={wordRef} />
      </div>

      {/* The NEMO'S zoom's stage (lib/nemoZoom.ts): empty until the zoom begins, then the badge, the word and the paper redrawn as one
          vector scene whose paper has the letters' faces cut out, so the real hero (the page, taken to the top) shows through them. */}
      <svg ref={zoomRef} className="ew-zoom" aria-hidden="true" focusable="false" />

      <p ref={statusRef} role="status" aria-live="polite" className="ew-sr" />
      <button
        ref={restoreRef}
        type="button"
        className="ew-restore cursor-none"
        onClick={() => {
          sounds.click();
          setCursor(false);
          wipeRef.current?.restore();
        }}
        onMouseEnter={() => setCursor(true, 'RESTORE')}
        onMouseLeave={() => setCursor(false)}
      >
        <span className="ew-restore__dot" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square">
            <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
          </svg>
        </span>
        <span className="ew-restore__label">Scroll up to restore</span>
      </button>
    </div>,
    host
  );
}
