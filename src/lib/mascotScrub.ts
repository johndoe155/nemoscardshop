/**
 * Scroll-scrubbed stop-motion for the footer mascot (see components/FooterMascot.tsx).
 *
 * Everything here is framework-free and has no side effects on import: the mapping from scroll progress to a pose
 * (pure functions), the canvas painter, and the frame loader.
 *
 * Why a canvas and not stacked <img>s: the camera push-in scales the artwork by up to ZOOM_MAX. A canvas repaints the
 * bitmap at the zoomed size every time, so the face stays razor sharp at any zoom and any pixel ratio, where a scaled
 * DOM layer is either re-rasterised every frame or (with will-change) left blurry. A single canvas also cannot
 * cross-fade, flicker or show a half-decoded frame: a paint is "these decoded bitmaps, at this pose", or nothing
 * changes at all.
 *
 * The sequence: eight mascot frames (01 = Nemo wearing the cap, 02..08 = bare head, turning from three-quarter to
 * front) and five cap sprites. Frame 01 carries its own cap. From frame 02 on, the cap is a separate layer that lifts
 * off his head and hovers (see CAP below), and the camera pushes in on the gap that opens between his crown and it.
 */
import { CAP_SHADOW, CAP_SPRITES } from './mascotCapData';
import { mediaUrl } from '@/lib/site/media';

/** Frame names, in playback order (01 is the first frame, 08 the last). 01 is the original static footer mascot. */
export const FRAME_IDS = ['01', '02', '03', '04', '05', '06', '07', '08'] as const;
export const FRAME_COUNT = FRAME_IDS.length;
export const CAP_COUNT = CAP_SPRITES.length;

/**
 * Geometry, in SOURCE pixels: the 2048 x 2048 canvas the artwork was cut from. A mascot frame is that canvas's rows
 * 240..2047 (CANVAS_Y0..), so 2048 x 1808, scaled by 0.625 (1280 tier) or 0.390625 (800 tier). The cap sprites
 * (public/mascot/cap, scripts/mascot/build_cap.py) are cut from the same canvas, which is why a sprite needs nothing
 * but this mapping to land exactly where the cap sits on his head in frame 01.
 *
 * The camera window is the frame plus HEAD rows of headroom on top: room for the cap to hover in (and for the camera
 * to push in on the gap under it) without the window's top edge ever cutting anything at rest. The box is fixed, so
 * nothing moves in the layout while it plays. HEAD and WIN_H mirror --fm-ar in globals.css.
 */
export const SRC_W = 2048;
export const SRC_H = 1808;
export const CANVAS_Y0 = 240;
export const HEAD = 1088;
export const WIN_H = SRC_H + HEAD;
export const WINDOW_ASPECT = WIN_H / SRC_W; // 1.4141. Mirrors --fm-ar in globals.css.

/** The two rendition widths in /public/mascot/frames and /public/mascot/cap. */
export const FRAME_WIDTHS = { sm: 800, lg: 1280 } as const;
export type FrameTier = keyof typeof FRAME_WIDTHS;

/**
 * Frame 01 is shipped as the *poster*: frame 01 on the full camera window, with the cap's crown (which the shared
 * crop cuts off flat) put back. The poster is the <img> that stands in before the canvas paints AND frame 01's bitmap
 * in the canvas, so there is one file, one decode, and the swap from <img> to canvas cannot change a pixel.
 * Frames 02..08 are the frames as before (they cover rows HEAD.. of the window; the poster covers all of it).
 */
export const posterUrl = (tier: FrameTier) => mediaUrl(`/mascot/frames/nemo-poster-${FRAME_WIDTHS[tier]}.webp`);
export const frameUrl = (id: string, tier: FrameTier) =>
  id === FRAME_IDS[0] ? posterUrl(tier) : mediaUrl(`/mascot/frames/nemo-${id}-${FRAME_WIDTHS[tier]}.webp`);
export const capUrl = (n: number, tier: FrameTier) =>
  mediaUrl(`/mascot/cap/cap-${String(n + 1).padStart(2, '0')}-${FRAME_WIDTHS[tier]}.webp`);
export const shadowUrl = (tier: FrameTier) => mediaUrl(`/mascot/cap/cap-shadow-${FRAME_WIDTHS[tier]}.webp`);

/**
 * Where his crown is in each frame (source px, frame coordinates: x across, y down from the top of the frame).
 * Measured on the artwork (topmost head pixel, bare crown; 01 is registered to 02, so it shares 02's). The cap rides
 * these: it hovers over *his* crown, so when the stop-motion head steps, the cap steps with it and the gap between
 * the two does not jump.
 */
const CROWN: ReadonlyArray<readonly [number, number]> = [
  [1040, 109], // 01 (= 02)
  [1040, 109], // 02
  [1007, 80], //  03
  [1014, 107], // 04
  [970, 86], //   05
  [982, 53], //   06
  [1030, 101], // 07
  [1013, 88], //  08
];

/**
 * Which cap sprite each frame wears (-1: none, the cap is on his head in the frame itself).
 * The five poses go from the three-quarter cap of frame 01 to a front-on one, as his head turns to the front. They are
 * spread 1-1-1-2-2 over frames 02..08: a pose per step while the cap is being pulled away and the poses change fast,
 * then each pose held for two steps as it settles into the hover.
 */
const CAP_FOR_FRAME: ReadonlyArray<number> = [-1, 0, 1, 2, 3, 3, 4, 4];

/**
 * The brim's cast shadow. In frame 01 the brim shades his face (about 55% brightness just under it); frame 02, the
 * first bare frame, is evenly lit, so a cap that merely appears there would make his forehead pop brighter. The shadow
 * (CAP_SHADOW: frame 01 / frame 02 on the visible face, a black alpha mask, scripts/mascot/build_cap.py) is laid back
 * over frame 02 at full strength while the cap is seated, which reproduces frame 01's face exactly, then released as
 * the cap rises: it follows the brim up a little and fades, and is gone before the step to frame 03 (whose face is
 * turned differently, so the mask would not fit it).
 */
const SHADOW_FRAME = 1;
const SHADOW_FADE = 0.14; // flight progress at which it is gone: just inside the first step (1/7 = 0.143)
const SHADOW_FOLLOW = 0.75; // it rises at this fraction of the cap's speed

/**
 * The cap's flight. Everything is a pure function of scroll progress (no state, no time): the same scroll position
 * is always the same picture, forward or in reverse. Distances are source px.
 *
 *  - It starts at progress 1/8, the instant frame 02 shows, exactly where frame 01's cap sits (lift 0, no roll, no
 *    drift), so the handoff from frame 01 changes nothing but the cap leaving.
 *  - Lift: it starts from rest (the invisible force takes hold), accelerates, sweeps up, overshoots by a hair and
 *    settles a little above that, then keeps breathing: a slow bob, sway and roll that never fully stop.
 *  - LIFT is the distance that takes the cap's lowest point from "on his head" (it overlaps his crown) to GAP above it.
 */
const P0 = 1 / FRAME_COUNT;
/** How far the seated cap's lowest point is below his crown (frame 02): 724 - 109 = 615. */
const SEAT_OVERLAP = CAP_SPRITES[0].low - CANVAS_Y0 - CROWN[1][1];
/**
 * The open gap at rest, between his crown and the cap's lowest point (about 450 px on the 1280 tier). It was 150: just
 * a sliver. It is now sized for the vault slab that floats in it (CARD_W x CARD_W * CARD_ASPECT, about 637 px tall, centred in the gap
 * with ~40 px of air above and below). The cap's top button now lands above the window's top edge at rest; that is
 * by design, the hat leaves through the window's top: its canvases extend above the window (CAP_OVER) and sit outside
 * the window's dissolve (see .fm-cam), so it is neither faded nor cut.
 */
const GAP = 720;
const LIFT = SEAT_OVERLAP + GAP;
const PIVOT = 230; // roll pivots this far below the cap's top button: about the middle of the crown

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const deg = Math.PI / 180;

/** Lift as a fraction of LIFT, for flight progress u in 0..1. */
function liftAt(u: number): number {
  const v = 1 - Math.pow(1 - u, 1.9); // front-loaded: fast away, slow to settle
  const e = v * v * (3 - 2 * v); // zero velocity at u = 0
  return e + 0.045 * Math.sin(Math.PI * smooth(0.3, 0.95, u)); // the overshoot, gone again by u = 0.95
}

/**
 * Frame for a progress value. A pure function of progress, on purpose: the same scroll position always shows the
 * same frame, forward or in reverse, with no hysteresis or memory. Each frame owns an equal 1/8 of the range, and
 * progress 1 lands on the last frame.
 */
export function frameIndexAt(progress: number): number {
  return Math.min(FRAME_COUNT - 1, Math.floor(clamp01(progress) * FRAME_COUNT));
}

/**
 * Zoom at progress 1. The camera now pushes in about the card, which floats higher above his head than the old focal
 * point did, so the face travels further down for the same zoom: 1.3 keeps the chin inside the bottom dissolve.
 */
export const ZOOM_MAX = 1.3;

/** The one scroll ease (sine in-out, exactly 0 at progress 0 and 1): the zoom, the card's turn and its sheen all ride it. */
export const easeAt = (progress: number): number => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(progress));

/** Camera zoom for a progress value. Sine in-out: no hard start or stop, the push-in eases on and settles off. */
export function zoomAt(progress: number): number {
  return 1 + (ZOOM_MAX - 1) * easeAt(progress);
}

/**
 * The vault slab under the cap (components/canvas/slab, painted by lib/mascotSlab.ts). Window source px.
 * CARD_W is the slab's width at zoom 1; its height follows the slab spec (SLAB_SPEC.h / SLAB_SPEC.w = 1.677).
 *
 * Choreography, all a function of the flight progress u:
 *  1. Sealed. At u = 0 it is inside the seated cap (CARD_RIDE above the brim's lowest point), where the cap's front
 *     covers it entirely.
 *  2. Ride. It rises WITH the cap, always CARD_RIDE above the cap's lowest point, so it stays hidden and its lower edge
 *     is never below the cap, i.e. never over his face, until it comes to rest on his crown (CARD_SIT above it).
 *  3. Uncover. The cap keeps rising and leaves the slab sitting on his crown: it is revealed from its bottom edge up.
 *  4. Float. Once the hat has cleared, the slab lifts a little further (CARD_FLOAT) into the middle of the gap and
 *     breathes there.
 * It starts turned to the right with him (yaw) and a touch rolled, and the turn is the zoom's own ease, so it is
 * exactly front-on (0 / 0) at progress 1.
 */
export const CARD_W = 380;
export const CARD_ASPECT = 1.677;
const CARD_H = CARD_W * CARD_ASPECT;
const SEAT_LOW = HEAD + CAP_SPRITES[0].low - CANVAS_Y0; // the seated cap's lowest point, window px (frame 02)
const CARD_RIDE = 57; // px the slab's lower edge stays above the cap's lowest point while it rides inside it
const CARD_SIT = 8; // px between the slab's lower edge and his crown when it rests on his head
const CARD_FLOAT = 40; // px it then lifts, into the middle of the gap
const CARD_DX0 = 40; // px to the right of his crown at progress 0, to 0 at progress 1
const CARD_YAW0 = 34; // degrees, positive = facing right, the way he looks
const CARD_ROLL0 = -6; // degrees, the same sense as the cap's roll

export interface CardPose {
  /** The slab's centre in window source px: also the camera's focal point. */
  x: number;
  y: number;
  /** Degrees. */
  yaw: number;
  roll: number;
  opacity: number;
  /** 0..1: how far the specular band has swept across it. */
  sheen: number;
  /** 0..1: the shade on the far (receding) edge, 1 at the start, 0 when front-on. */
  shade: number;
}

export interface CapPose {
  sprite: number;
  /** Where the cap's top button is, in window source px. */
  x: number;
  y: number;
  /** Roll about the pivot, radians. */
  rot: number;
}

export interface ShadowPose {
  /** 0..1: how much of the brim's shadow is on his face. */
  alpha: number;
  /** Vertical offset of the mask, source px. */
  dy: number;
}

export interface Pose {
  /** The mascot frame. */
  index: number;
  zoom: number;
  /** The camera's focal point (window source px): the centre of the slab. */
  fx: number;
  fy: number;
  cap: CapPose | null;
  card: CardPose;
  shadow: ShadowPose | null;
}

/** Where the cap's button sits on frame 01, window source px: its sprite box origin is the registration mapping. */
const SEAT = { x: CAP_SPRITES[0].bx, y: HEAD + CAP_SPRITES[0].by - CANVAS_Y0 } as const;

/**
 * The whole scene for a progress value. `index` forces a frame (the loader's stand-in when the wanted frame is not
 * decoded yet): the frame-dependent parts (crown, cap pose) follow it, the continuous parts follow progress.
 */
export function poseAt(progress: number, index: number = frameIndexAt(progress)): Pose {
  const p = clamp01(progress);
  const zoom = zoomAt(p);
  const turn = easeAt(p);
  const [crownX, crownFrameY] = CROWN[index];
  const crownY = HEAD + crownFrameY;
  const sprite = CAP_FOR_FRAME[index];

  const u = clamp01((p - P0) / (1 - P0));
  const settle = smooth(0.45, 0.85, u); // the breathing fades in as the lift finishes

  // The slab. It rides his crown like the cap does, and is a pure function of progress. Frame 01 (u = 0) is its
  // sealed pose, so the focal point is continuous across the step from frame 01 to 02.
  // Lower edge: rides inside the cap (never below it), comes to rest on the crown, then floats up a little.
  const ride = SEAT_LOW + (crownFrameY - CROWN[1][1]) - LIFT * liftAt(u) - CARD_RIDE;
  const bottom = Math.max(ride, crownY - CARD_SIT) - CARD_FLOAT * smooth(0.3, 0.95, u);
  const card: CardPose = {
    x: crownX + CARD_DX0 * (1 - turn),
    y: bottom - CARD_H / 2 + 9 * Math.sin(2 * Math.PI * (1.3 * u) + 0.4) * settle,
    yaw: CARD_YAW0 * (1 - turn),
    roll: CARD_ROLL0 * (1 - turn),
    opacity: smooth(P0, P0 + 0.05, p), // belt and braces: hidden for the whole of frame 01, whatever the cap covers
    sheen: smooth(P0 + 0.02, 0.9, p),
    shade: 1 - turn,
  };

  if (sprite < 0) {
    // Frame 01: cap on his head, slab sealed under it.
    return { index, zoom, fx: card.x, fy: card.y, cap: null, shadow: null, card };
  }

  const [seatCx, seatCy] = CROWN[1];

  // Button position: the seat, carried by his crown (the head steps, the cap steps with it), minus the lift, plus drift.
  const x =
    SEAT.x + (crownX - seatCx) + 26 * smooth(0, 0.7, u) + 12 * Math.sin(2 * Math.PI * (1.1 * u) + 0.5) * settle;
  const y =
    SEAT.y +
    (crownFrameY - seatCy) -
    LIFT * liftAt(u) +
    15 * Math.sin(2 * Math.PI * (1.6 * u) + 0.9) * settle;
  const rot =
    (-4.6 * Math.sin(Math.PI * smooth(0, 0.62, u)) + 1.3 * Math.sin(2 * Math.PI * (0.9 * u) + 0.4) * settle - 0.7 * smooth(0.5, 1, u)) *
    deg;

  const lift = LIFT * liftAt(u);
  const shadow: ShadowPose | null =
    index === SHADOW_FRAME ? { alpha: 1 - smooth(0, SHADOW_FADE, u), dy: -SHADOW_FOLLOW * lift } : null;

  return { index, zoom, fx: card.x, fy: card.y, cap: { sprite, x, y, rot }, shadow, card };
}

/** Which rendition a canvas of this backing width needs: the sharpest zoom it can reach must not outgrow the file. */
export function tierFor(backingWidth: number): FrameTier {
  return backingWidth * ZOOM_MAX <= FRAME_WIDTHS.sm ? 'sm' : 'lg';
}

export type Frame = ImageBitmap | HTMLImageElement;

const frameSize = (f: Frame) => ('naturalWidth' in f ? { w: f.naturalWidth, h: f.naturalHeight } : { w: f.width, h: f.height });

/** A decodable set for one scene: the head frame, plus the cap atlas (and, on frame 02, the brim shadow). */
export interface Scene {
  index: number;
  head: Frame;
  atlas: Frame | null;
  shadow: Frame | null;
}

/**
 * The photo's own lower crop (a hard edge through the hoodie) is dissolved into the footer: alpha of the mask by the
 * fraction of the frame height. Same stops as the stylesheet's .fm-poster, so poster and canvas are identical.
 */
const HEM_STOPS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [0.58, 1],
  [0.68, 0.86],
  [0.78, 0.58],
  [0.89, 0.26],
  [1, 0],
];

/**
 * Paint one scene into a canvas whose backing store is `w` x `h` px (the whole camera window).
 *
 * Painting order is what makes the cap a physical object: cap BACK (the dark inner lining, which is behind his face),
 * then the head, then cap FRONT (crown, brim, everything he sits behind). Cap seated on his head, that is frame 01's
 * picture; lifted away, it is a hat floating off him. The whole stack shares one transform (zoom about the focal
 * point), so every bitmap is resampled once, at its final size.
 *
 * The scene is split over three canvases that share that transform (see FooterMascot): 'back' (the cap's lining) sits
 * behind the camera window, 'under' (his head, the brim's shadow, the hem dissolve) is the window's own canvas, and
 * 'over' (the cap's front) sits in front of it. Only 'under' is dissolved and clipped by the window: the two cap
 * canvases are taller than the window (CAP_OVER px of headroom above it, see capHeadroom) so the hat, which leaves
 * through the top of the window, is never darkened, faded or cut off on its way out.
 */
export type ScenePart = 'under' | 'back' | 'over';

/**
 * Headroom, in source px, that the cap's canvases extend above the camera window. The cap sprite's box reaches at
 * most ~685 px above the window's top over the whole flight (every progress, rotation and zoom included), so 800
 * leaves it clear of the canvas edge everywhere. Sideways it stays inside the window's width (180..1912 of 2048).
 */
export const CAP_OVER = 800;

/** The cap canvases' extra rows above the window, in backing px, for a window backing `w` px wide. */
export const capHeadroom = (w: number) => Math.round(CAP_OVER * (w / SRC_W));

export function paintScene(ctx: CanvasRenderingContext2D, scene: Scene, pose: Pose, w: number, h: number, part: ScenePart = 'under') {
  const k = w / SRC_W; // source px -> backing px
  const z = pose.zoom;
  const m = z * k;
  // `w` x `h` is the camera window. The cap's canvases ('back', 'over') have capHeadroom(w) more rows on top of it, so
  // the window's origin sits that far down their bitmap.
  const oy = part === 'under' ? 0 : capHeadroom(w);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, w, h + oy);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // Window source px -> backing px, zoomed about the focal point.
  ctx.setTransform(m, 0, 0, m, pose.fx * k * (1 - z), pose.fy * k * (1 - z) + oy);

  const cap = pose.cap;
  const atlas = scene.atlas;
  const layer = (which: 0 | 1) => {
    if (!cap || !atlas) return;
    const spr = CAP_SPRITES[cap.sprite];
    const { w: bw, h: bh } = frameSize(atlas);
    const half = bh / 2;
    ctx.save();
    ctx.translate(cap.x, cap.y + PIVOT);
    ctx.rotate(cap.rot);
    ctx.translate(0, -PIVOT);
    ctx.drawImage(atlas, 0, which * half, bw, half, spr.x - spr.bx, spr.y - spr.by, spr.w, spr.h);
    ctx.restore();
  };

  // The scene is painted into THREE canvases that share this one transform, with the vault slab (a DOM layer) between
  // the last two: 'back' = cap BACK, behind the camera window; 'under' = his head (+ the brim's shadow), the window's
  // own canvas; 'over' = cap FRONT, in front of the window. So the slab sits in front of his head and inside the cap,
  // and the hat's front still covers it. Frame 01's poster is one picture (cap included): all 'under'.
  if (part === 'back') layer(1); // BACK: behind his face
  if (part === 'under' && scene.index === 0) ctx.drawImage(scene.head, 0, 0, SRC_W, WIN_H); // the poster is the whole window
  else if (part === 'under') ctx.drawImage(scene.head, 0, HEAD, SRC_W, SRC_H);
  const sh = pose.shadow;
  if (part === 'under' && sh && scene.shadow && sh.alpha > 0.002) {
    // The brim's shadow: black at `alpha`, only where he is (source-atop), under the cap's front.
    ctx.globalCompositeOperation = 'source-atop';
    ctx.globalAlpha = sh.alpha;
    ctx.drawImage(scene.shadow, CAP_SHADOW.x, HEAD + CAP_SHADOW.y + sh.dy, CAP_SHADOW.w, CAP_SHADOW.h);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  if (part === 'over') layer(0); // FRONT: in front of him

  // The cap is never dissolved: only his own bitmap gets the hem fade below.
  if (part !== 'under') return;

  // Dissolve the photo's cropped lower edge. The gradient lives in the artwork's space, so the hem is dissolved at
  // every zoom (and leaves the window with the artwork as the camera pushes in).
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const top = (pose.fy * (1 - z) + z * HEAD) * k;
  const g = ctx.createLinearGradient(0, top, 0, top + z * SRC_H * k);
  for (const [at, alpha] of HEM_STOPS) g.addColorStop(at, `rgba(0,0,0,${1 - alpha})`);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'source-over';
}

async function loadBitmap(url: string): Promise<Frame | null> {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch {
    // decode() can reject for a file that is fine (or on browsers that do not implement it): fall back to onload.
    const ok = await new Promise<boolean>((resolve) => {
      if (img.complete && img.naturalWidth > 0) resolve(true);
      else {
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
      }
    });
    if (!ok) return null;
  }
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(img);
    } catch {
      /* keep the <img> */
    }
  }
  return img;
}

/**
 * Loads and keeps the frames and the cap sprites. They are decoded into ImageBitmaps where the browser can (a bitmap
 * stays decoded, where an <img>'s decoded pixels can be evicted under memory pressure and re-decoded in the middle of
 * a paint). A frame is only ever *ready* together with the cap sprite it wears: the head never paints without its cap.
 * `pick` never returns nothing once any frame is ready: it falls back to the nearest ready frame (and that frame's own
 * cap), so a fast scroll over frames that are still arriving shows the closest pose instead of a blank.
 */
export class FrameBank {
  private heads: Record<FrameTier, Array<Frame | null>> = {
    sm: new Array(FRAME_COUNT).fill(null),
    lg: new Array(FRAME_COUNT).fill(null),
  };
  private caps: Record<FrameTier, Array<Frame | null>> = {
    sm: new Array(CAP_COUNT).fill(null),
    lg: new Array(CAP_COUNT).fill(null),
  };
  private shadows: Record<FrameTier, Frame | null> = { sm: null, lg: null };
  private started: Record<FrameTier, boolean> = { sm: false, lg: false };
  private disposed = false;

  constructor(private onFrame: () => void) {}

  /** Start loading a tier (once). In playback order, each frame followed by the cap pose it first needs. */
  load(tier: FrameTier) {
    if (this.started[tier] || this.disposed) return;
    this.started[tier] = true;
    const queued = new Set<number>();
    FRAME_IDS.forEach((id, i) => {
      void this.fetch(this.heads[tier], i, frameUrl(id, tier));
      if (i === SHADOW_FRAME) void this.fetchOne((f) => (this.shadows[tier] = f), shadowUrl(tier));
      const c = CAP_FOR_FRAME[i];
      if (c >= 0 && !queued.has(c)) {
        queued.add(c);
        void this.fetch(this.caps[tier], c, capUrl(c, tier));
      }
    });
  }

  private async fetch(set: Array<Frame | null>, i: number, url: string) {
    await this.fetchOne((f) => (set[i] = f), url);
  }

  private async fetchOne(assign: (f: Frame) => void, url: string) {
    const frame = await loadBitmap(url);
    if (!frame) return;
    if (this.disposed) {
      if ('close' in frame) frame.close();
      return;
    }
    assign(frame);
    this.onFrame();
  }

  /** The scene for frame `i` exactly, if everything it needs is decoded (wanted tier first, then the other). */
  private scene(i: number, tier: FrameTier): Scene | null {
    const other: FrameTier = tier === 'sm' ? 'lg' : 'sm';
    const head = this.heads[tier][i] ?? this.heads[other][i];
    if (!head) return null;
    const c = CAP_FOR_FRAME[i];
    if (c < 0) return { index: i, head, atlas: null, shadow: null };
    const atlas = this.caps[tier][c] ?? this.caps[other][c];
    if (!atlas) return null;
    if (i !== SHADOW_FRAME) return { index: i, head, atlas, shadow: null };
    const shadow = this.shadows[tier] ?? this.shadows[other];
    return shadow ? { index: i, head, atlas, shadow } : null; // frame 02 is not ready without its shadow: it would pop
  }

  /** The best available scene for index `i`: that frame if ready, else the nearest ready one, lower index first. */
  pick(i: number, tier: FrameTier): Scene | null {
    for (let d = 0; d < FRAME_COUNT; d++) {
      const lo = i - d >= 0 ? this.scene(i - d, tier) : null;
      if (lo) return lo;
      const hi = d > 0 && i + d < FRAME_COUNT ? this.scene(i + d, tier) : null;
      if (hi) return hi;
    }
    return null;
  }

  /** True when frame `i` itself (not a stand-in), with its cap, is decoded. */
  ready(i: number) {
    return this.scene(i, 'lg') !== null;
  }

  /** True once every frame and cap pose of the tier is decoded. */
  complete(tier: FrameTier) {
    return this.heads[tier].every(Boolean) && this.caps[tier].every(Boolean) && this.shadows[tier] !== null;
  }

  dispose() {
    this.disposed = true;
    for (const t of ['sm', 'lg'] as const) {
      [...this.heads[t], ...this.caps[t], this.shadows[t]].forEach((f) => {
        if (f && 'close' in f) f.close();
      });
      this.heads[t].fill(null);
      this.caps[t].fill(null);
      this.shadows[t] = null;
    }
  }
}
