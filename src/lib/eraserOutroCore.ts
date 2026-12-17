import { cubicBezier } from '@/lib/cubicBezier';
import {
  DT,
  E_FLOOR,
  E_WALL,
  Q_COIL,
  Q_FLOOR_MAX,
  Q_FLOOR_MIN,
  Q_LIMIT,
  Q_SAG,
  Q_STRETCH_DASH,
  Q_STRETCH_FALL,
  Q_STRETCH_RISE,
  Q_WALL_MAX,
  Q_WALL_MIN,
  QV_LIMIT,
  T_HIT,
  T_LAND,
  W_Q,
  Z_Q,
  contactQ,
  spring,
} from '@/lib/orbRigidity';

/**
 * Footer eraser outro: the physics. Pure maths, no DOM, so the sequence is a deterministic function of the time
 * stepped into it (the DOM side is lib/eraserOutro.ts; the look is components/eraserWipe.css).
 *
 * The beat sheet, in the order it plays. Every step is a small physical rule, not a keyframe:
 *
 *   morph    the eraser's silhouette collapses into a solid grey disc and glides into view from the corner
 *   drop     gravity. The fall time is fixed (so it feels the same on every screen); g is derived from the distance.
 *            The disc also drifts left on a critically damped spring so the dashes later have a runway
 *   land     impact on an invisible floor at 76% of the viewport height: flattened against it, then released
 *   rise     launched upward at a fraction of the impact speed into a damped spring toward a hover height: it
 *            overshoots, arcs and settles ("flies", slightly)
 *   coil     anticipation: pulls back and compresses along the axis it is about to travel
 *   dash     constant acceleration to the right. The stretch grows with speed
 *   hit      the first dash meets the invisible wall at the right edge of the viewport. Flattened against it, then
 *            released
 *   recoil   leaves with a fraction of the impact speed and drags to a stop, then coils for a second dash
 *   wrap     the second dash does not stop: the edge lets it through. It leaves the viewport on the right at full
 *            speed and is gone for a beat
 *   enter    it comes back in from the opposite (left) edge, high up the screen, carrying a share of the speed it left
 *            with, and glides to a halt on a critically damped spring (so it eases out and never overshoots in x)
 *   defeat   a beat of deflation: sinks a little, sags, shrinks (the exhale)
 *   rest     eases back to a round, full-size disc and stays exactly where it is. The sequence ends here: the disc
 *            lingers, still, until the page is restored (there is nothing left to play)
 *
 * Squash and stretch is one number, q. The disc is drawn at scale (e^q, e^-q), so area is preserved and q > 0
 * means wider and shorter. The orb reads as a firm, dense object, so q is kept small: it chases a target (stretch
 * along the direction of travel) on a stiff, close-to-critically-damped spring, so it returns to circular without
 * wobbling, and it is hard-clamped to +-Q_LIMIT so no speed spike or back-to-back impact can ever exceed the budget.
 * During a contact q is prescribed (a brief, shallow flatten, then release) and the disc is pinned so its edge sits
 * exactly on the surface it is hitting.
 *
 * Integration is fixed-step (1/240 s), so the result does not depend on the frame rate.
 *
 * The rigidity constants (W_Q, Z_Q, Q_*, QV_LIMIT, T_LAND, T_HIT, E_*) and the contact profile live in lib/orbRigidity.ts, shared
 * with the Hero, How it works and About orbs, so every orb on the site is the same solid object.
 */

export type OutroStep =
  | 'morph'
  | 'drop'
  | 'land'
  | 'rise'
  | 'coil'
  | 'dash'
  | 'hit'
  | 'recoil'
  | 'wrap'
  | 'enter'
  | 'defeat'
  | 'rest'
  | 'done';

export interface OutroSpec {
  /** Viewport size in CSS px. */
  w: number;
  h: number;
  /** Eraser sprite width in CSS px (EraserPath.sprite). */
  sprite: number;
  /** Where the eraser's base anchor is parked when the wipe completes, and how it leans (radians). */
  anchorX: number;
  anchorY: number;
  lean: number;
}

export type OutroEventKind = 'settle';

export interface OutroEvent {
  kind: OutroEventKind;
  x: number;
  y: number;
}

export interface OutroFrame {
  step: OutroStep;
  /** Orb centre, CSS px. */
  cx: number;
  cy: number;
  /** Squash & stretch, already multiplied by the uniform scale. */
  sx: number;
  sy: number;
  rot: number;
  /** Shape clock for the silhouette -> circle morph (eased, may overshoot 1 slightly). */
  shape: number;
  /** True once the shape has settled on a perfect circle (the path no longer needs rebuilding). */
  shapeDone: boolean;
  /** Opacity of the grey orb as it ignites under the eraser's faces. */
  fill: number;
  /** Opacity and scale of the eraser sprite while it dissolves; sprite centre pose is (cx, cy, rot). */
  faces: number;
  facesScale: number;
  /** Warm glow behind the orb, 0..1. */
  halo: number;
}

export interface OutroSim {
  readonly radius: number;
  /** Where the invisible floor is (the bottom edge of the resting orb), CSS px. */
  readonly floorLine: number;
  readonly step: OutroStep;
  readonly time: number;
  /** Hex centre offset from the sprite anchor, in CSS px along the sprite's own up axis. */
  readonly hexDrop: number;
  advance(dt: number): void;
  frame(): OutroFrame;
  /** SVG path (unit radius = the final disc, viewBox -1 -1 2 2) for the morph at shape clock t. */
  shapePath(t: number): string;
  /** Returns and clears the events raised since the last call. */
  drain(out: OutroEvent[]): void;
}

/* ------------------------------------------------------------------------------------------------------ tuning */

// Geometry
const R_PER_SPRITE = 0.19; // orb radius as a share of the eraser sprite's width ...
const R_MIN = 30; // ... clamped (CSS px)
const R_MAX = 64;
const FLOOR = 0.76; // invisible floor, share of viewport height: below the 50% line, well clear of the bottom edge
const HOVER = 0.13; // hover height above the floor, share of viewport height (clamped to the orb size below)
const RUNWAY = 0.36; // dash runway, share of viewport width (clamped to the orb size below)
const WRAP_Y = 0.17; // height the orb comes back in at, share of viewport height: the top area of the screen
const REST_X = 0.2; // where it comes to rest after re-entering, share of viewport width (measured from the left edge)

// Timing (seconds)
const T_MORPH = 0.46; // glide from the corner into view
const T_SHAPE = 0.7; // silhouette -> disc clock (runs on into the drop)
const T_FALL = 0.52;
const T_RISE_MIN = 0.28;
const T_RISE_MAX = 0.6;
const T_COIL = [0.17, 0.2];
const T_DASH = [0.36, 0.3]; // time to reach the right edge; the second charge is from closer, so it is slower
const T_RECOIL = 0.32;
const T_WRAP = 0.34; // off screen: long enough to register that it has gone through, short enough to stay one gesture
const T_ENTER_MIN = 0.45;
const T_ENTER_MAX = 1.6;
const T_DEFEAT = 0.44;
const T_REST_CUE = 0.5; // after the disc starts to rest: the page may show its restore cue
const T_REST_MAX = 1.8; // the rest springs are done long before this; it only bounds a pathological stage

// Physics
const W_HOVER = 9.5; // rad/s, vertical hover spring
const Z_HOVER = 0.5; // underdamped: overshoots and arcs
const W_SIDE = 4.4; // rad/s, lateral drift during the drop (critically damped)
const W_COIL = 22;
const Z_COIL = 0.85;
const COIL_BACK = [0.75, 1]; // pull-back distance, in orb radii
const DRAG = 5; // 1/s, horizontal drag after a recoil
const W_ENTER = 9; // rad/s, lateral glide after re-entering (critically damped: an ease-out that never overshoots)
const ENTER_SHARE = 0.6; // share of the speed it left with that it comes back in at (capped so the glide cannot overshoot)
const ENTER_DROP = 0.7; // orb radii above its resting height when it re-enters: the hover spring floats it down into place

// Defeat, rest
const DEFEAT_SINK = 0.5; // orb radii
const DEFEAT_SCALE = 0.92;
const W_SCALE = 9; // rad/s, the uniform scale spring (defeat, then back to full size at rest)
const Z_SCALE = 0.9;

/* The eraser's silhouette in the icon's own units (components/ui/EraserIcon.tsx): the outline of its three faces. */
const ICON_W = 192; // viewBox width
const HEX: ReadonlyArray<readonly [number, number]> = [
  [20, 84],
  [100, 8],
  [200, 8],
  [200, 72],
  [120, 148],
  [20, 148],
];
const HEX_CX = 110; // bounding-box centre
const HEX_CY = 78;
const ANCHOR_Y = 110; // the anchor (centre of the base) sits at y = 110 in the same units
const SHAPE_STEPS = 96;

const easeOut = cubicBezier(0.22, 1, 0.36, 1); // the site's soft ease-out
const easeShape = cubicBezier(0.6, 0, 0.2, 1.12); // in-out with a small overshoot: the disc "pops" into form

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export function createOutroSim(spec: OutroSpec): OutroSim {
  const { w, h } = spec;
  const R = clamp(spec.sprite * R_PER_SPRITE, R_MIN, R_MAX);
  const k = spec.sprite / ICON_W; // icon units -> CSS px
  const edge = Math.max(20, Math.min(w, h) * 0.04);

  /* ---- where the morph starts: the centre of the eraser's silhouette, which sits above its anchor ---- */
  const hexDrop = (ANCHOR_Y - HEX_CY) * k;
  const hx0 = spec.anchorX + Math.sin(spec.lean) * hexDrop;
  const hy0 = spec.anchorY - Math.cos(spec.lean) * hexDrop;

  /* ---- the stage ---- */
  const ox = clamp(hx0, edge + R, w - edge - R); // where the drop begins
  const oy = clamp(hy0, edge + R * 1.6, Math.max(edge + R * 1.6, h * 0.2));
  const floorLine = h * FLOOR;
  const floorY = floorLine - R; // centre height resting on the floor
  const fall = Math.max(R, floorY - oy);
  const g = (2 * fall) / (T_FALL * T_FALL);
  const vImpact = g * T_FALL;
  const hoverY = floorY - clamp(HOVER * h, R * 1.2, R * 3.2);
  const runway = clamp(RUNWAY * w, R * 5, w * 0.55);
  const restX = clamp(w - R - runway, R + edge, w - R - edge);
  const vRefX = w * 2; // wall speed that earns the full compression and stretch
  // After the wrap: the top area of the screen (never below the hover height), and the spot it glides to on the left.
  const wrapY = Math.min(hoverY, Math.max(edge + R * 1.6, h * WRAP_Y));
  const enterX = -R * Math.exp(Q_STRETCH_DASH) - 2; // just clear of the left edge, even at full stretch
  const landX = clamp(w * REST_X, edge + R * 2, w - edge - R); // where the glide in from the left comes to rest
  // The glide is a critically damped spring from enterX to landX. With the entry speed capped at 0.9 * W_ENTER * distance
  // it provably never crosses landX, so it eases out into place instead of swinging past it.
  const enterVMax = 0.9 * W_ENTER * (landX - enterX);

  /* ---- the silhouette, as radii from its centre along evenly spaced angles (a corner is always a sample) ---- */
  const vtx = HEX.map(([x, y]) => [x - HEX_CX, y - HEX_CY] as const);
  const rayHit = (theta: number) => {
    const dx = Math.cos(theta);
    const dy = Math.sin(theta);
    let best = Infinity;
    for (let i = 0; i < vtx.length; i++) {
      const a = vtx[i];
      const b = vtx[(i + 1) % vtx.length];
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = (a[0] * ey - a[1] * ex) / den;
      const u = (a[0] * dy - a[1] * dx) / den;
      if (t > 0 && u >= -1e-9 && u <= 1 + 1e-9 && t < best) best = t;
    }
    return best;
  };
  const angles: number[] = [];
  for (let i = 0; i < SHAPE_STEPS; i++) angles.push(-Math.PI + (i / SHAPE_STEPS) * Math.PI * 2);
  for (const v of vtx) angles.push(Math.atan2(v[1], v[0]));
  angles.sort((a, b) => a - b);
  const cos = angles.map(Math.cos);
  const sin = angles.map(Math.sin);
  const hexR = angles.map((a) => (rayHit(a) * k) / R); // in orb radii
  const hexMean = hexR.reduce((acc, r) => acc + r, 0) / hexR.length;

  /* ---- state ---- */
  let step: OutroStep = 'morph';
  let stepT = 0;
  let t = 0;
  let acc = 0;
  let attempt = 0; // 0 first dash (the wall), 1 second (the way through)
  let x = hx0;
  let y = hy0;
  let vx = 0;
  let vy = 0;
  let q = 0;
  let qv = 0;
  let s = 1; // uniform scale
  let sv = 0;
  let hoverTarget = hoverY;
  let wHover = W_HOVER;
  let zHover = Z_HOVER;
  let coilX = 0;
  let accel = 0;
  let contactQ0 = 0;
  let contactQp = 0;
  let vIn = 0;
  let vOut = 0; // the speed it left the screen with
  let cued = false;
  const events: OutroEvent[] = [];
  const out: OutroFrame = {
    step,
    cx: x,
    cy: y,
    sx: 1,
    sy: 1,
    rot: spec.lean,
    shape: 0,
    shapeDone: false,
    fill: 0,
    faces: 1,
    facesScale: 1,
    halo: 0,
  };

  const go = (next: OutroStep) => {
    step = next;
    stepT = 0;
  };

  /** Stretch along the direction of travel, from the current velocity. */
  const stretch = () => {
    const horizontal = Q_STRETCH_DASH * smoothstep(0.1, 0.8, Math.abs(vx) / vRefX);
    const vertical = (step === 'drop' ? Q_STRETCH_FALL : Q_STRETCH_RISE) * clamp(Math.abs(vy) / vImpact, 0, 1);
    return clamp(horizontal - vertical, -Q_LIMIT, Q_LIMIT);
  };

  /* --------------------------------------------------------------------------------------------- physics */
  const tick = (dt: number) => {
    t += dt;
    stepT += dt;
    const qPrev = q;
    let qTarget = 0;
    let free = true; // q is driven by its spring (not prescribed by a contact)

    switch (step) {
      case 'morph': {
        const u = clamp(stepT / T_MORPH, 0, 1);
        const e = easeOut(u);
        x = lerp(hx0, ox, e);
        y = lerp(hy0, oy, e);
        if (u >= 1) {
          vx = 0;
          vy = 0;
          go('drop');
        }
        break;
      }

      case 'drop': {
        vy += g * dt;
        y += vy * dt;
        vx += spring(x, vx, restX, W_SIDE, 1) * dt;
        x += vx * dt;
        qTarget = stretch();
        if (y + R * Math.exp(-q) >= floorLine) {
          vIn = vy;
          const power = clamp(vIn / vImpact, 0, 1.2);
          contactQ0 = clamp(q, -Q_LIMIT, Q_LIMIT);
          contactQp = clamp(lerp(Q_FLOOR_MIN, Q_FLOOR_MAX, clamp(power, 0, 1)), 0, Q_LIMIT);
          y = floorLine - R * Math.exp(-q);
          vy = 0;
          go('land');
        }
        break;
      }

      case 'land': {
        const tau = clamp(stepT / T_LAND, 0, 1);
        free = false;
        q = contactQ(tau, contactQ0, contactQp);
        qv = (q - qPrev) / dt;
        y = floorLine - R * Math.exp(-q);
        vx *= 1 - Math.min(1, 8 * dt); // the floor takes the edge off the slide
        vx += spring(x, vx, restX, W_SIDE, 1) * dt;
        x += vx * dt;
        if (tau >= 1) {
          vy = -E_FLOOR * vIn;
          go('rise');
        }
        break;
      }

      case 'rise': {
        vy += spring(y, vy, hoverTarget, wHover, zHover) * dt;
        y += vy * dt;
        vx += spring(x, vx, restX, W_SIDE, 1) * dt;
        x += vx * dt;
        qTarget = stretch();
        const calm = Math.abs(y - hoverTarget) < h * 0.01 && Math.abs(vy) < h * 0.12;
        if ((stepT >= T_RISE_MIN && calm) || stepT >= T_RISE_MAX) {
          coilX = x - R * COIL_BACK[attempt];
          go('coil');
        }
        break;
      }

      case 'coil': {
        vy += spring(y, vy, hoverTarget, wHover, zHover) * dt;
        y += vy * dt;
        vx += spring(x, vx, coilX, W_COIL, Z_COIL) * dt;
        x += vx * dt;
        qTarget = Q_COIL;
        if (stepT >= T_COIL[attempt]) {
          const dist = Math.max(R, w - R * Math.exp(Q_STRETCH_DASH) - x);
          accel = (2 * dist) / (T_DASH[attempt] * T_DASH[attempt]);
          go('dash');
        }
        break;
      }

      case 'dash': {
        vy += spring(y, vy, hoverTarget, wHover, zHover) * dt;
        y += vy * dt;
        vx += accel * dt;
        x += vx * dt;
        qTarget = stretch();
        if (attempt === 0) {
          // The first time the edge is a wall.
          if (x + R * Math.exp(q) >= w) {
            vIn = vx;
            const power = clamp(vIn / vRefX, 0, 1);
            contactQ0 = clamp(q, -Q_LIMIT, Q_LIMIT);
            contactQp = -clamp(lerp(Q_WALL_MIN, Q_WALL_MAX, power), 0, Q_LIMIT);
            x = w - R * Math.exp(q);
            vx = 0;
            go('hit');
          }
        } else if (x - R * Math.exp(q) >= w) {
          // The second time it is not: the disc has passed clean through, and is off the screen.
          vOut = vx;
          go('wrap');
        }
        break;
      }

      case 'hit': {
        const tau = clamp(stepT / T_HIT, 0, 1);
        free = false;
        q = contactQ(tau, contactQ0, contactQp);
        qv = (q - qPrev) / dt;
        x = w - R * Math.exp(q);
        vy += spring(y, vy, hoverTarget, wHover, zHover) * dt;
        y += vy * dt;
        if (tau >= 1) {
          vx = -E_WALL[0] * vIn;
          go('recoil');
        }
        break;
      }

      case 'recoil': {
        vx *= Math.exp(-DRAG * dt);
        x += vx * dt;
        vy += spring(y, vy, hoverTarget, wHover, zHover) * dt;
        y += vy * dt;
        qTarget = stretch();
        if (stepT >= T_RECOIL) {
          attempt = 1;
          coilX = x - R * COIL_BACK[attempt];
          go('coil');
        }
        break;
      }

      case 'wrap': {
        // Off screen (the stage clips it). Nothing is drawn, so the only thing that matters is when it comes back.
        x += vx * dt;
        if (stepT >= T_WRAP) {
          x = enterX;
          y = wrapY - R * ENTER_DROP;
          vx = Math.min(vOut * ENTER_SHARE, enterVMax);
          vy = 0;
          hoverTarget = wrapY;
          wHover = W_HOVER;
          zHover = Z_HOVER;
          go('enter');
        }
        break;
      }

      case 'enter': {
        vx += spring(x, vx, landX, W_ENTER, 1) * dt;
        x += vx * dt;
        vy += spring(y, vy, hoverTarget, wHover, zHover) * dt;
        y += vy * dt;
        qTarget = stretch();
        const calm = Math.abs(x - landX) < 2 && Math.abs(vx) < 30; // the last pixels are left to the defeat's drag
        if ((stepT >= T_ENTER_MIN && calm) || stepT >= T_ENTER_MAX) {
          hoverTarget = wrapY + R * DEFEAT_SINK;
          wHover = 6;
          zHover = 0.8;
          go('defeat');
        }
        break;
      }

      case 'defeat': {
        vx *= Math.exp(-DRAG * dt);
        x += vx * dt;
        vy += spring(y, vy, hoverTarget, wHover, zHover) * dt;
        y += vy * dt;
        qTarget = Q_SAG;
        sv += spring(s, sv, DEFEAT_SCALE, W_SCALE, Z_SCALE) * dt;
        s += sv * dt;
        if (stepT >= T_DEFEAT) go('rest');
        break;
      }

      case 'rest': {
        // Back to a round, full-size disc, and to a stop. Everything is a spring, so it settles without a seam.
        vx *= Math.exp(-DRAG * dt);
        x += vx * dt;
        vy += spring(y, vy, hoverTarget, wHover, zHover) * dt;
        y += vy * dt;
        sv += spring(s, sv, 1, W_SCALE, Z_SCALE) * dt;
        s += sv * dt;
        if (!cued && stepT >= T_REST_CUE) {
          cued = true;
          events.push({ kind: 'settle', x, y });
        }
        const still =
          Math.abs(vx) < 0.05 &&
          Math.abs(vy) < 0.05 &&
          Math.abs(y - hoverTarget) < 0.01 &&
          Math.abs(s - 1) < 0.0005 &&
          Math.abs(sv) < 0.005 &&
          Math.abs(q) < 0.0005 &&
          Math.abs(qv) < 0.005;
        if (cued && (still || stepT >= T_REST_MAX)) {
          // Land on the exact resting pose: a round disc at full size, so it is drawn pixel-true and stays that way.
          y = hoverTarget;
          vx = vy = 0;
          s = 1;
          sv = 0;
          q = 0;
          qv = 0;
          go('done');
        }
        break;
      }

      case 'done':
        break;
    }

    if (free) {
      qv += spring(q, qv, qTarget, W_Q, Z_Q) * dt;
      qv = clamp(qv, -QV_LIMIT, QV_LIMIT);
      q += qv * dt;
    }
    // Whatever drove q (the spring, or the carry-over into a contact), it never leaves the rigidity budget.
    // On the clamp the rate is zeroed so the spring does not wind up against the limit.
    if (q > Q_LIMIT || q < -Q_LIMIT) {
      q = clamp(q, -Q_LIMIT, Q_LIMIT);
      qv = 0;
    }
  };

  const advance = (dt: number) => {
    acc += clamp(dt, 0, 0.1);
    while (acc >= DT) {
      acc -= DT;
      if (step === 'done') {
        acc = 0;
        break;
      }
      tick(DT);
    }
  };

  const frame = (): OutroFrame => {
    const tn = clamp(t / T_SHAPE, 0, 1);
    const shape = easeShape(tn);
    const morphing = step === 'morph';
    const u = clamp(t / T_MORPH, 0, 1);

    out.step = step;
    out.shape = shape;
    out.shapeDone = tn >= 1;
    out.fill = smoothstep(0, 0.12, tn);
    out.faces = 1 - smoothstep(0.04, 0.5, tn);
    out.facesScale = lerp(hexMean, 1, shape) / hexMean;
    out.rot = morphing || step === 'drop' ? spec.lean * (1 - easeOut(u)) : 0;
    out.cx = x;
    out.cy = y;
    out.sx = Math.exp(q) * s;
    out.sy = Math.exp(-q) * s;
    out.halo = 0.5 * smoothstep(0, 0.6, tn);
    return out;
  };

  const shapePath = (tt: number) => {
    let d = '';
    for (let i = 0; i < angles.length; i++) {
      const r = lerp(hexR[i], 1, tt);
      d += `${i ? 'L' : 'M'}${(cos[i] * r).toFixed(3)} ${(sin[i] * r).toFixed(3)}`;
    }
    return `${d}Z`;
  };

  return {
    radius: R,
    floorLine,
    hexDrop,
    get step() {
      return step;
    },
    get time() {
      return t;
    },
    advance,
    frame,
    shapePath,
    drain(outEvents) {
      for (const e of events) outEvents.push(e);
      events.length = 0;
    },
  };
}
