import { followProgress } from '@/lib/eraserProgress';
import { gridMetrics } from '@/lib/footerGridCore';
import { WORD_GLYPHS } from '@/lib/nemoWordLayout';
import { MARK_BASE, MARK_HILITE, MARK_INK } from '@/components/ui/nemoMarkPaths';
import {
  apply,
  cameraMatrix,
  compose,
  flattenSubpath,
  openness,
  poleOfInaccessibility,
  scale,
  solveCoverScale,
  splitSubpaths,
  translate,
  zoomScale,
  type Affine,
  type Pt,
} from '@/lib/nemoZoomCore';

/**
 * NEMO'S zoom: the last beat of the footer, and the way back into the page.
 *
 * Where it sits
 *   The footer eraser (lib/eraserWipe.ts) wipes the page, the badge opens to a full screen of paper (lib/eraserExpand.ts) and
 *   E M O ' S spell NEMO'S beside the N (lib/nemoWord.ts). When that has all landed, scrolling on drives this: the camera dives
 *   into the N, the black faces of the letters dissolve into windows, and through them the real hero is revealed, the hero as it
 *   is at the top of the page, un-drawn, exactly as a first-time visitor sees it before their first scroll. By the time the N
 *   has outgrown the screen nothing is left of the footer: the overlay is dismissed and the hero is simply the page.
 *
 * It is a stencil, not a picture of the hero
 *   Nothing here draws or copies the hero. Each letter is a sticker: a solid #080808 blob, an orange ring and a white edge
 *   over it, and the black face showing through the hole in the ring. This controller redraws that artwork as vectors (the
 *   same SVGs, public/nemo-word/, and the same N path data as the badge) and cuts the faces out of the paper: the paper is one
 *   rectangle with a mask whose holes are the faces. The #080808 faces are exactly the hero's own dark, so they dissolve into
 *   it without a visible change of colour; what is left is the rim of each letter as a frame around a live window.
 *
 * Focal point, and why it is the N
 *   The camera is a pure scale about one point, F, which is the pole of inaccessibility of the N's face: the centre of the
 *   biggest circle that fits in it, so it sits in the thickest part of the N (never on an edge) and stays at the same place on
 *   the screen while everything else rushes away from it. The scale that finishes the zoom is solved exactly: the smallest one
 *   at which the whole viewport is inside the N's face (lib/nemoZoomCore.ts), so the rim leaves the last corner of the screen
 *   as the zoom lands, with no dead scroll after it. The camera is exponential in the scroll, so the speed looks even.
 *
 * One way
 *   Scroll input only ever moves `pull` forward (0..range). The shown value follows it with an ease that never overshoots, so
 *   the zoom is scrubbed by the hand, but nothing reverses it: upward input is spent on nothing once it has begun. The
 *   switch to the hero is the point of no return (see `commit`). Before it, upward input cancels and the badge collapses
 *   as it always did.
 *
 * The hero underneath
 *   At the first frame of the zoom, while the overlay is still opaque everywhere (the faces are solid), the controller calls
 *   `hooks.onStart`: the wipe controller puts the page at the top and rewinds the hero's intro to its first state
 *   (heroIntro.rewind). The faces take a few frames to start dissolving, so the hero has painted before anything shows it.
 *
 * Sharpness
 *   The stage is inline SVG; the only per-frame writes are the camera matrix on two groups and the opacity of the faces. Every
 *   path is re-rasterised as a vector at its true size, so the rim is as crisp at 300x as at 1x.
 */

/* ------------------------------------------------------------------------------------------------------ tuning */
/** Downward travel (px) that must have built up before the zoom commits: a wheel tail or a nudge never starts it. */
export const COMMIT_PX = 44;
/** After the word has landed, input is ignored for this long, so the tail of the gesture that opened the badge is not read as a push. */
export const ARM_MS = 380;
/** Scroll travel for the whole zoom, in viewport heights, and its bounds in px. */
const RANGE_PER_H = 1.6;
const RANGE_MIN = 900;
const RANGE_MAX = 1700;
/** 1/s: how fast the shown progress follows the hand. */
const FOLLOW_RATE = 7;
/** The faces start to dissolve this long after the switch, and at most this fast: the hero beneath gets a few frames to paint. */
const REVEAL_HOLD_MS = 90;
const REVEAL_RAMP_MS = 300;
/** The mask's holes are grown by this much (screen px, total) so the paper's edge hides under the ring instead of meeting it. */
const HOLE_GROW_PX = 3;
/** The solved cover scale is padded by this, so the last sliver of rim is clear of the corner. */
const COVER_PAD = 1.02;

const NS = 'http://www.w3.org/2000/svg';
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const f3 = (v: number) => (Math.round(v * 1000) / 1000).toString();

/* ------------------------------------------------------------------------------------------------------- types */
export interface NemoZoomElements {
  /** The overlay root: carries data-zoom while the stage is up. */
  root: HTMLElement;
  /** The badge: its body gives the N's place on the screen. */
  orb: HTMLElement;
  /** The glyph container (components/ui/NemoWord.tsx): [data-glyph] children in reading order after the N. */
  word: HTMLElement;
  /** The stage (components/FooterEraser.tsx). */
  stage: SVGSVGElement;
  /** True once the badge is fully open and the word fully spelled: the only time the zoom may be pushed. */
  settled: () => boolean;
}

export interface NemoZoomHooks {
  /** The first frame of the zoom, the overlay still opaque: switch the page underneath to the hero. */
  onStart(): void;
  /** The zoom has finished and the stage is clear: hand the page over. */
  onDone(): void;
}

export interface NemoZoom {
  /** The zoom has begun: the page has been switched, and there is no way back. */
  readonly active: boolean;
  /** Shown progress 0..1. */
  readonly progress: number;
  /** Scroll travel for the whole zoom, px (valid once measured). */
  readonly range: number;
  /** Start loading the artwork. Cheap and idempotent; called as the badge opens. */
  warm(): void;
  /** Add downward travel (px). False when the zoom cannot run right now (not settled, artwork missing, reduced motion). */
  push(px: number): boolean;
  /** Forget any travel that has not committed yet (the hand went back up). No effect once active. */
  cancel(): void;
  /** The stage changed size: measure again and redraw. */
  refit(): void;
  /** Back to nothing, from any state. */
  reset(): void;
  destroy(): void;
}

/* -------------------------------------------------------------------------------------------------- artwork */
interface ArtPath {
  d: string;
  fill: string;
  transform: string;
}
interface Art {
  vb: readonly [number, number, number, number];
  paths: ArtPath[];
}

const artCache = new Map<string, Promise<Art | null>>();

function parseArt(text: string): Art | null {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  const vb = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(parseFloat);
  if (vb.length !== 4 || vb.some((n) => !Number.isFinite(n))) return null;
  const paths: ArtPath[] = Array.from(doc.querySelectorAll('path')).map((p) => ({
    d: p.getAttribute('d') ?? '',
    fill: p.getAttribute('fill') ?? '#000',
    transform: p.getAttribute('transform') ?? '',
  }));
  return paths.length ? { vb: [vb[0], vb[1], vb[2], vb[3]], paths } : null;
}

function loadArt(src: string): Promise<Art | null> {
  let p = artCache.get(src);
  if (!p) {
    p = fetch(src)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then(parseArt)
      .catch(() => {
        artCache.delete(src); // a later warm() may try again
        return null;
      });
    artCache.set(src, p);
  }
  return p;
}

/* ------------------------------------------------------------------------------------------------- pieces */
type LayerKind = 'blob' | 'rim' | 'detail';
interface Layer {
  kind: LayerKind;
  paths: { d: string; fill: string; transform?: string; stroke?: string }[];
}
interface Piece {
  /** Layers bottom to top, in the order the sticker is stacked. */
  layers: Layer[];
  face: { d: string; transform?: string };
  island?: { d: string; transform?: string };
  /** Sticker-local -> world, from where the word was laid out (set by place()). */
  place: Affine | null;
  /** Elements. */
  group: SVGGElement;
  fading: SVGGElement[];
  maskFace: SVGPathElement;
  maskIsland: SVGPathElement | null;
}

/** The N is the badge's own mark: the same three layers and path data as ui/OrbBadge.tsx, in its own 40-unit box. */
const MARK_TRANSFORM: Affine = compose(translate(-0.006521, -6.48619), scale(0.043306));
const MARK_UNITS = 40;

export function createNemoZoom(els: NemoZoomElements, hooks: NemoZoomHooks): NemoZoom {
  const { root, orb, word, stage, settled } = els;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  let arts: (Art | null)[] | null = null;
  let loading: Promise<void> | null = null;
  let built = false;
  let active = false;
  let alive = true;

  let pull = 0;
  let z = 0;
  let range = RANGE_MIN;
  let raf = 0;
  let lastT = 0;
  let committedAt = 0;
  let readySince = 0;

  let w = 0;
  let h = 0;
  let focal: Pt = [0, 0];
  let sEnd = 1;
  let pieces: Piece[] = [];
  let worldEl: SVGGElement | null = null;
  let maskWorld: SVGGElement | null = null;
  let maskRect: SVGRectElement | null = null;
  let paper: SVGRectElement | null = null;
  let gridPattern: SVGPatternElement | null = null;
  let gridRect: SVGRectElement | null = null;
  let lastOpen = -1;

  const make = <K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string> = {}, parent?: Element) => {
    const e = document.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    parent?.appendChild(e);
    return e;
  };

  /* ------------------------------------------------------------------------------------------- artwork */
  const warm = () => {
    if (arts || loading) return;
    loading = Promise.all(WORD_GLYPHS.map((g) => loadArt(g.src))).then((list) => {
      loading = null;
      if (alive && list.every(Boolean)) arts = list;
    });
  };

  /** Build the pieces from the artwork and the badge's tokens. N first, then the letters in reading order (the DOM's stacking order). */
  const buildPieces = (): Piece[] | null => {
    if (!arts) return null;
    const cs = getComputedStyle(orb);
    const token = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
    const base = token('--orb-badge-mark-base', '#080808');
    const hilite = token('--orb-badge-mark-hilite', '#ffffff');
    const ink = token('--orb-badge-mark-ink', '#fc6c28');
    const out: Piece[] = [];

    const stroke = (c: string) => ({ stroke: c });
    // The N: face plate (base), white edge, its highlights, orange ring. Same order as the badge draws them.
    const hi = splitSubpaths(MARK_HILITE);
    const ik = splitSubpaths(MARK_INK);
    out.push({
      layers: [
        { kind: 'blob', paths: [{ d: MARK_BASE, fill: base, ...stroke(base) }] },
        { kind: 'rim', paths: [{ d: hi.slice(0, 2).join(''), fill: hilite, ...stroke(hilite) }] },
        { kind: 'detail', paths: [{ d: hi.slice(2).join(''), fill: hilite, ...stroke(hilite) }] },
        { kind: 'rim', paths: [{ d: ik.join(''), fill: ink, ...stroke(ink) }] },
      ],
      face: { d: ik[1] },
      place: null,
      group: make('g'),
      fading: [],
      maskFace: make('path'),
      maskIsland: null,
    });

    WORD_GLYPHS.forEach((g, i) => {
      const art = arts![i]!;
      const rim = new Set(g.stencil.rim);
      const layers: Layer[] = [{ kind: 'blob', paths: [{ d: art.paths[0].d, fill: art.paths[0].fill, transform: art.paths[0].transform }] }];
      art.paths.forEach((p, idx) => {
        if (idx === 0) return;
        const kind: LayerKind = rim.has(idx) ? 'rim' : 'detail';
        const last = layers[layers.length - 1];
        if (last.kind === kind) last.paths.push({ d: p.d, fill: p.fill, transform: p.transform });
        else layers.push({ kind, paths: [{ d: p.d, fill: p.fill, transform: p.transform }] });
      });
      const sub = (ref: { path: number; sub: number }) => {
        const p = art.paths[ref.path];
        const d = p ? splitSubpaths(p.d)[ref.sub] : undefined;
        return p && d ? { d, transform: p.transform } : null;
      };
      const face = sub(g.stencil.face);
      const island = g.stencil.island ? sub(g.stencil.island) : null;
      out.push({
        layers,
        face: face ?? { d: art.paths[0].d, transform: art.paths[0].transform }, // an unexpected file: the whole blob is the window
        island: island ?? undefined,
        place: null,
        group: make('g'),
        fading: [],
        maskFace: make('path'),
        maskIsland: null,
      });
    });
    return out;
  };

  /* ------------------------------------------------------------------------------------------------ DOM */
  const build = (): boolean => {
    const list = buildPieces();
    if (!list) return false;
    pieces = list;
    stage.replaceChildren();

    const defs = make('defs', {}, stage);
    const mask = make('mask', { id: 'ew-zoom-hole', maskUnits: 'userSpaceOnUse' }, defs);
    maskRect = make('rect', { fill: '#fff' }, mask);
    maskWorld = make('g', {}, mask);
    paper = make('rect', { class: 'ew-zoom__paper', mask: 'url(#ew-zoom-hole)' }, stage);
    // The footer grid's lines (lib/footerGrid.ts) carry on over the paper, cut by the same windows, so the grid does not vanish
    // the moment the zoom takes over from the DOM grid.
    gridPattern = make('pattern', { id: 'ew-zoom-grid', patternUnits: 'userSpaceOnUse' }, defs);
    make('rect', { class: 'ew-zoom__gridline', x: '0', y: '0', height: '1' }, gridPattern);
    make('rect', { class: 'ew-zoom__gridline', x: '0', y: '0', width: '1' }, gridPattern);
    gridRect = make('rect', { fill: 'url(#ew-zoom-grid)', mask: 'url(#ew-zoom-hole)' }, stage);
    worldEl = make('g', { class: 'ew-zoom__world' }, stage);

    for (const pc of pieces) {
      pc.group = make('g', {}, worldEl);
      pc.fading = [];
      for (const layer of pc.layers) {
        // The N is drawn evenodd with a hairline stroke in its own colour, as the badge draws it (ui/OrbBadge.tsx); the letters are plain fills.
        const g = make('g', pc === pieces[0] ? { 'fill-rule': 'evenodd', 'stroke-width': '0.25', 'stroke-linejoin': 'round' } : {}, pc.group);
        for (const p of layer.paths) {
          const attrs: Record<string, string> = { d: p.d, fill: p.fill };
          if (p.transform) attrs.transform = p.transform;
          if (p.stroke) attrs.stroke = p.stroke;
          make('path', attrs, g);
        }
        if (layer.kind !== 'rim') pc.fading.push(g);
      }
    }
    // Mask: every face is a hole (black), grown by a hairline that does not scale; an island inside a face is paper again
    // (white) with its own edge grown the other way, so the hole's edge always lies under a ring and never on it.
    for (const pc of pieces) {
      pc.maskFace = make(
        'path',
        { d: pc.face.d, fill: '#000', stroke: '#000', 'stroke-width': String(HOLE_GROW_PX), 'vector-effect': 'non-scaling-stroke', 'fill-rule': 'evenodd', 'stroke-linejoin': 'round' },
        maskWorld
      );
    }
    for (const pc of pieces) {
      pc.maskIsland = pc.island
        ? make(
            'path',
            { d: pc.island.d, fill: '#fff', stroke: '#000', 'stroke-width': String(HOLE_GROW_PX), 'vector-effect': 'non-scaling-stroke', 'fill-rule': 'evenodd', 'stroke-linejoin': 'round' },
            maskWorld
          )
        : null;
    }
    lastOpen = -1;
    built = true;
    return true;
  };

  /**
   * Where everything is: read from the laid-out word (the DOM the visitor is looking at), so the stage starts exactly on top of
   * it. The N comes from the badge's body (a square of 2R, the mark half that), the letters from their boxes.
   */
  const layout = () => {
    if (!built || !worldEl || !maskWorld || !maskRect || !paper) return;
    const rr = root.getBoundingClientRect();
    w = Math.round(rr.width);
    h = Math.round(rr.height);
    range = clamp(h * RANGE_PER_H, RANGE_MIN, RANGE_MAX);
    stage.setAttribute('width', String(w));
    stage.setAttribute('height', String(h));
    maskRect.setAttribute('x', '-40');
    maskRect.setAttribute('y', '-40');
    maskRect.setAttribute('width', String(w + 80));
    maskRect.setAttribute('height', String(h + 80));
    const mask = maskRect.parentElement;
    mask?.setAttribute('x', '-40');
    mask?.setAttribute('y', '-40');
    mask?.setAttribute('width', String(w + 80));
    mask?.setAttribute('height', String(h + 80));
    paper.setAttribute('width', String(w));
    paper.setAttribute('height', String(h));
    if (gridPattern && gridRect) {
      const gm = gridMetrics(w, h);
      gridPattern.setAttribute('x', String(gm.ox));
      gridPattern.setAttribute('y', String(gm.oy));
      gridPattern.setAttribute('width', String(gm.s));
      gridPattern.setAttribute('height', String(gm.s));
      const [hLine, vLine] = Array.from(gridPattern.children);
      hLine?.setAttribute('width', String(gm.s));
      vLine?.setAttribute('height', String(gm.s));
      gridRect.setAttribute('width', String(w));
      gridRect.setAttribute('height', String(h));
    }

    // N
    const body = orb.querySelector<HTMLElement | SVGElement>('.ew-orb__body');
    const br = (body ?? orb).getBoundingClientRect();
    const r = br.width / 2; // badge radius; the mark is r square, centred
    const mark = r / MARK_UNITS;
    const nPlace: Affine = compose(translate(br.left - rr.left + r / 2, br.top - rr.top + br.height / 2 - r / 2), compose(scale(mark), MARK_TRANSFORM));
    pieces[0].place = nPlace;

    // Letters
    const boxes = Array.from(word.querySelectorAll<HTMLElement>('[data-glyph]'));
    WORD_GLYPHS.forEach((_, i) => {
      const art = arts![i]!;
      const box = boxes[i]?.getBoundingClientRect();
      if (!box) return;
      const k = Math.min(box.width / art.vb[2], box.height / art.vb[3]);
      const ox = box.left - rr.left + (box.width - art.vb[2] * k) / 2 - art.vb[0] * k;
      const oy = box.top - rr.top + (box.height - art.vb[3] * k) / 2 - art.vb[1] * k;
      pieces[i + 1].place = compose(translate(ox, oy), scale(k));
    });

    for (const pc of pieces) {
      if (!pc.place) continue;
      const m = `matrix(${pc.place.map(f3).join(' ')})`;
      pc.group.setAttribute('transform', m);
      pc.maskFace.setAttribute('transform', pc.face.transform ? `${m} ${pc.face.transform}` : m);
      if (pc.maskIsland && pc.island) pc.maskIsland.setAttribute('transform', pc.island.transform ? `${m} ${pc.island.transform}` : m);
    }

    // Focal point and the scale that clears the screen, both from the N's face.
    const ring = flattenSubpath(pieces[0].face.d).map((p) => apply(nPlace, p));
    const pole = poleOfInaccessibility(ring, 0.25);
    focal = [pole.x, pole.y];
    sEnd = Math.max(1.0001, solveCoverScale(ring, focal, w, h) * COVER_PAD);
  };

  /** Draw the stage for shown progress k. A pure function of k, the layout and the clock since the switch. */
  const render = (k: number) => {
    if (!built || !worldEl || !maskWorld) return;
    const m = cameraMatrix(focal, zoomScale(k, sEnd));
    const t = `matrix(${m.map(f3).join(' ')})`;
    worldEl.setAttribute('transform', t);
    maskWorld.setAttribute('transform', t);

    const since = performance.now() - committedAt;
    const timed = clamp((since - REVEAL_HOLD_MS) / REVEAL_RAMP_MS, 0, 1);
    const open = Math.min(openness(k), timed);
    if (Math.abs(open - lastOpen) > 0.002 || open === 0 || open === 1) {
      lastOpen = open;
      for (const pc of pieces) {
        for (const g of pc.fading) {
          if (open >= 1) g.setAttribute('display', 'none');
          else {
            g.removeAttribute('display');
            g.setAttribute('opacity', (1 - open).toFixed(3));
          }
        }
      }
    }
  };

  /* --------------------------------------------------------------------------------------------- loop */
  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  const loop = (t: number) => {
    raf = 0;
    if (!alive || !active) return;
    const dt = clamp((t - lastT) / 1000, 0.001, 0.05);
    lastT = t;
    const target = clamp(pull / range, 0, 1);
    z = followProgress(z, target, dt, FOLLOW_RATE);
    if (target >= 1 && z > 0.9975) z = 1;
    render(z);
    if (z >= 1) {
      finish();
      return;
    }
    raf = requestAnimationFrame(loop);
  };

  const ensureLoop = () => {
    if (!raf) {
      lastT = performance.now();
      raf = requestAnimationFrame(loop);
    }
  };

  const finish = () => {
    stop();
    hooks.onDone();
    reset(); // idempotent: the controller usually tears this down itself while handling onDone
  };

  /** The point of no return: the stage takes the screen, and the page underneath becomes the hero. */
  const commit = () => {
    if (!build()) return false;
    layout();
    active = true;
    committedAt = performance.now();
    z = clamp(pull / range, 0, 1);
    render(z);
    root.setAttribute('data-zoom', '');
    hooks.onStart();
    ensureLoop();
    return true;
  };

  function reset() {
    stop();
    active = false;
    built = false;
    pull = 0;
    z = 0;
    readySince = 0;
    lastOpen = -1;
    pieces = [];
    worldEl = maskWorld = maskRect = paper = null;
    gridPattern = null;
    gridRect = null;
    root.removeAttribute('data-zoom');
    stage.replaceChildren();
  }

  /* ------------------------------------------------------------------------------------------ control */
  return {
    get active() {
      return active;
    },
    get progress() {
      return z;
    },
    get range() {
      return range;
    },
    warm,
    push(px) {
      if (!alive || reduce.matches || !(px > 0)) return false;
      if (!active) {
        if (!settled()) {
          readySince = 0;
          return false;
        }
        warm();
        if (!arts) return false;
        const now = performance.now();
        if (!readySince) readySince = now;
        if (now - readySince < ARM_MS) return true; // consumed, ignored: the tail of the gesture that opened the badge
        // Measure now so `range` is right for this stage before pull is compared with it.
        const rr = root.getBoundingClientRect();
        range = clamp(rr.height * RANGE_PER_H, RANGE_MIN, RANGE_MAX);
      }
      pull = clamp(pull + px, 0, range);
      if (active) ensureLoop();
      else if (pull >= COMMIT_PX) return commit() || true;
      return true;
    },
    cancel() {
      if (!active) pull = 0;
    },
    refit() {
      if (!active) return;
      layout();
      render(z);
    },
    reset,
    destroy() {
      alive = false;
      reset();
    },
  };
}
