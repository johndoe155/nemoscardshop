import { cubicBezier } from '@/lib/cubicBezier';
import {
  FILL_VARIANTS,
  cellCenter,
  cellKey,
  cellsAlong,
  fillMarkup,
  gridMetrics,
  retouch,
  startMotion,
  stepMotion,
  type CellMotion,
  type CellRef,
  type GridMetrics,
} from '@/lib/footerGridCore';

/**
 * Footer grid: the interactive background of the NEMO'S page (components/FooterEraser.tsx, lib/eraserExpand.ts).
 *
 * What it is
 *   A fixed grid of hairlines, drawn once as a CSS background (components/footerGrid.css), clipped to the badge's disc as it opens
 *   out so it is part of the paper from the very first frame, never animated in. At rest no cell is filled. A pointer crossing a
 *   cell, or a finger touching or dragging over it, fills that one cell: a pixel-art tile wipes in from the cell's left edge to its
 *   right border (clip only, no opacity), holds briefly, then leaves by its left edge being dragged to the right border.
 *
 * Input
 *   Passive window listeners only (pointermove / pointerdown for mouse and pen, touchstart / touchmove for fingers). Nothing is
 *   prevented, captured or hit-tested through the grid, which has no pointer events, so scrolling, the eraser's own gesture
 *   handling and the controls above it behave exactly as before. A point only counts inside the paper's disc.
 *
 * Re-touching
 *   Every state continues from where its edges are (lib/footerGridCore.ts retouch): a cell caught mid-exit has its left edge turn
 *   round and come back, then holds again; one that is entering or holding simply holds again from the start of the hold.
 */

export interface FooterGrid {
  /** The paper's disc, or null once it covers the screen. */
  setCircle(cx: number, cy: number, r: number | null): void;
  /** The grid is part of the picture (the badge is open) or not. Off clears every fill. */
  setVisible(on: boolean): void;
  /** The viewport size (CSS px). */
  fit(w: number, h: number): void;
  /** Drop every fill at once. */
  reset(): void;
  destroy(): void;
}

const EASE = cubicBezier(0.76, 0, 0.24, 1);

interface Live {
  ref: CellRef;
  el: HTMLElement;
  m: CellMotion;
  variant: number;
}

export function createFooterGrid(root: HTMLElement, el: HTMLElement): FooterGrid {
  const fills = el.querySelector<HTMLElement>('.ew-grid__fills');
  let metrics: GridMetrics = gridMetrics(window.innerWidth, window.innerHeight);
  let on = false;
  let circle: { cx: number; cy: number; r: number } | null = null;
  const live = new Map<string, Live>();
  const pool: HTMLElement[] = [];
  let raf = 0;
  let lastT = 0;
  let lastVariant = -1;

  // Pointer memory: where the last sample was and which cell it was in, so a stay inside one cell does not retrigger it.
  let px = NaN;
  let py = NaN;
  let pKey = '';

  const active = () => on && !root.hasAttribute('data-zoom');
  const inside = (x: number, y: number) => !circle || Math.hypot(x - circle.cx, y - circle.cy) <= circle.r;

  /* ------------------------------------------------------------------------------------------------ cells */
  const place = (l: Live) => {
    const s = metrics.s;
    l.el.style.left = `${metrics.ox + l.ref.col * s}px`;
    l.el.style.top = `${metrics.oy + l.ref.row * s}px`;
    l.el.style.width = `${s}px`;
    l.el.style.height = `${s}px`;
  };

  /** Left and right edges of the visible part, in px from the cell's left. */
  const paint = (l: Live) => {
    const s = metrics.s;
    const b = EASE(l.m.u);
    const a = EASE(l.m.v);
    l.el.style.clipPath = `inset(0 ${((1 - b) * s).toFixed(2)}px 0 ${(a * s).toFixed(2)}px)`;
  };

  const release = (key: string, l: Live) => {
    live.delete(key);
    l.el.remove();
    l.el.style.clipPath = '';
    if (pool.length < 48) pool.push(l.el);
  };

  const trigger = (ref: CellRef) => {
    if (!fills) return;
    const key = cellKey(ref);
    const cur = live.get(key);
    if (cur) {
      retouch(cur.m);
      return;
    }
    const cell = pool.pop() ?? document.createElement('div');
    cell.className = 'ew-grid__cell';
    let variant = Math.floor(Math.random() * FILL_VARIANTS.length);
    if (variant === lastVariant) variant = (variant + 1) % FILL_VARIANTS.length;
    lastVariant = variant;
    cell.innerHTML = fillMarkup(variant);
    const l: Live = { ref, el: cell, m: startMotion(), variant };
    place(l);
    paint(l); // fully clipped: nothing shows until the first step
    fills.appendChild(cell);
    live.set(key, l);
    ensureLoop();
  };

  /* ------------------------------------------------------------------------------------------------- loop */
  const loop = (t: number) => {
    raf = 0;
    const dt = Math.min(50, Math.max(0, t - lastT)); // a stalled tab must not jump the clock
    lastT = t;
    for (const [key, l] of live) {
      if (stepMotion(l.m, dt)) paint(l);
      else release(key, l);
    }
    if (live.size) raf = requestAnimationFrame(loop);
  };
  const ensureLoop = () => {
    if (raf || !live.size) return;
    lastT = performance.now();
    raf = requestAnimationFrame(loop);
  };

  const reset = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    for (const [key, l] of [...live]) release(key, l);
    px = py = NaN;
    pKey = '';
  };

  /* ------------------------------------------------------------------------------------------------ input */
  const touchAt = (x: number, y: number, fresh: boolean) => {
    if (!active()) return;
    const from = fresh || Number.isNaN(px) ? null : { x: px, y: py };
    px = x;
    py = y;
    const cells = from ? cellsAlong(metrics, from.x, from.y, x, y) : cellsAlong(metrics, x, y, x, y);
    for (const c of cells) {
      const k = cellKey(c);
      if (!fresh && k === pKey) continue; // still in the cell the last sample was in
      const ctr = cellCenter(metrics, c);
      if (!inside(ctr.x, ctr.y) && !inside(x, y)) continue;
      trigger(c);
    }
    const here = cells[cells.length - 1];
    pKey = here ? cellKey(here) : '';
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return; // fingers are read from the touch events
    touchAt(e.clientX, e.clientY, false);
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    touchAt(e.clientX, e.clientY, true);
  };
  const onPointerLeave = () => {
    px = py = NaN;
    pKey = '';
  };
  const onTouchStart = (e: TouchEvent) => {
    const t = e.touches[0];
    if (t) touchAt(t.clientX, t.clientY, true);
  };
  const onTouchMove = (e: TouchEvent) => {
    const t = e.touches[0];
    if (t) touchAt(t.clientX, t.clientY, false);
  };
  const onTouchEnd = onPointerLeave;

  const opts = { passive: true } as const;
  window.addEventListener('pointermove', onPointerMove, opts);
  window.addEventListener('pointerdown', onPointerDown, opts);
  document.documentElement.addEventListener('pointerleave', onPointerLeave, opts);
  window.addEventListener('touchstart', onTouchStart, opts);
  window.addEventListener('touchmove', onTouchMove, opts);
  window.addEventListener('touchend', onTouchEnd, opts);
  window.addEventListener('touchcancel', onTouchEnd, opts);

  /* ---------------------------------------------------------------------------------------------- control */
  const writeMetrics = () => {
    el.style.setProperty('--ew-gs', `${metrics.s}px`);
    el.style.setProperty('--ew-gx', `${metrics.ox}px`);
    el.style.setProperty('--ew-gy', `${metrics.oy}px`);
  };
  writeMetrics();

  return {
    setCircle(cx, cy, r) {
      circle = r === null ? null : { cx, cy, r };
      el.style.clipPath = r === null ? '' : `circle(${r.toFixed(2)}px at ${cx.toFixed(2)}px ${cy.toFixed(2)}px)`;
    },
    setVisible(next) {
      if (next === on) return;
      on = next;
      if (on) el.setAttribute('data-on', '');
      else {
        el.removeAttribute('data-on');
        el.style.clipPath = '';
        circle = null;
        reset();
      }
    },
    fit(w, h) {
      const next = gridMetrics(w, h);
      if (next.s === metrics.s && next.ox === metrics.ox && next.oy === metrics.oy) return;
      metrics = next;
      writeMetrics();
      for (const l of live.values()) place(l); // cells keep their (col, row); only their place and size follow
      for (const l of live.values()) paint(l);
    },
    reset,
    destroy() {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      on = false;
      reset();
      el.removeAttribute('data-on');
      el.style.clipPath = '';
    },
  };
}
