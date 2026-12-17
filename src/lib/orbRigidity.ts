/**
 * Rigidity constants and helpers of the footer outro disc.
 *
 * The footer eraser outro (lib/eraserOutroCore.ts) is the source of truth: its orb reads as a firm, dense object. The
 * constants below are moved here VERBATIM from that file (and the footer imports them back).
 *
 * The model, as the footer states it:
 *   - squash & stretch is ONE number, q. The orb is drawn at scale (e^q, e^-q) about its centre: area is preserved and
 *     q > 0 means longer along the axis;
 *   - q chases a target on a stiff, close-to-critically-damped spring (W_Q, Z_Q), so it returns to circular without
 *     wobbling, and it is hard-clamped to +-Q_LIMIT (rate-limited to +-QV_LIMIT), whatever the speed or impact history;
 *   - during a contact q is prescribed (a brief, shallow flatten that eases back to round);
 *   - integration is fixed-step (1/240 s), so the result does not depend on the frame rate.
 */

/* ------------------------------------------------------------------------------------------ footer constants (verbatim) */
export const DT = 1 / 240;

// Squash & stretch spring
export const W_Q = 42; // rad/s, squash & stretch spring: stiff, so any deformation is recovered quickly ...
export const Z_Q = 0.92; // ... and close to critically damped: no overshoot, so no jelly oscillation

// Squash & stretch (q = ln of the horizontal scale)
// (about a third of the previous soft-body values: the silhouette stays a solid, near-round disc)
export const Q_STRETCH_FALL = 0.07;
export const Q_STRETCH_RISE = 0.035;
export const Q_STRETCH_DASH = 0.1;
export const Q_COIL = -0.06;
export const Q_FLOOR_MIN = 0.035;
export const Q_FLOOR_MAX = 0.11;
export const Q_WALL_MIN = 0.045;
export const Q_WALL_MAX = 0.12;
export const Q_SAG = 0.035;
export const Q_LIMIT = 0.13; // hard ceiling on |q| (a ~14% axis change), whatever the speed or impact history
export const QV_LIMIT = 6; // 1/s, ceiling on the rate of change of q: a velocity spike cannot snap the shape

// Contact dwell (seconds) and collision recoil
export const T_LAND = 0.085; // firm: a short dwell on the floor
export const T_HIT = 0.08; // ... and on the wall
export const E_FLOOR = 0.5; // share of the impact speed kept going up
export const E_WALL = [0.42, 0.3] as const; // share of the impact speed kept going back

/* ------------------------------------------------------------------------------------------------------------ maths */
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Acceleration of a damped spring pulling `pos` (moving at `vel`) toward `target`. */
export const spring = (pos: number, vel: number, target: number, wn: number, z: number) => -wn * wn * (pos - target) - 2 * z * wn * vel;

/** Contact profile: q goes from q0 to the peak qp quickly (40% of the contact), then eases back to round. */
export const contactQ = (tau: number, q0: number, qp: number) => {
  const a = 0.4;
  if (tau < a) return q0 + (qp - q0) * Math.sin((Math.PI / 2) * (tau / a));
  return qp * Math.cos((Math.PI / 2) * Math.min(1, (tau - a) / (1 - a)));
};
