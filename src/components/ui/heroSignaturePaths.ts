/**
 * Geometry of the hero signature, from the supplied nemo-signature.svg (viewBox 0 0 640 260, group rotated -4deg about 320 130).
 * Two continuous pen strokes: the name, then the flourish that sweeps back under it. The ink dot is a circle (SIGNATURE_DOT).
 */
export const SIGNATURE_VIEWBOX = '0 0 640 260';
export const SIGNATURE_TILT = 'rotate(-4 320 130)';

/** N-e-m-o, written in one flowing stroke. */
export const SIGNATURE_NAME =
  'M 60 195 ' +
  'C 75 160, 90 100, 100 62 ' +
  'C 104 48, 112 52, 110 74 ' +
  'C 108 110, 110 160, 124 178 ' +
  'C 134 188, 142 150, 150 118 ' +
  'C 156 94, 164 78, 174 80 ' +
  'C 186 84, 176 130, 176 160 ' +
  'C 176 176, 186 182, 200 170 ' +
  'C 218 154, 232 128, 218 122 ' +
  'C 204 116, 190 142, 196 160 ' +
  'C 202 178, 228 178, 246 160 ' +
  'C 258 148, 262 128, 270 120 ' +
  'C 276 114, 282 120, 280 134 ' +
  'C 278 150, 276 166, 284 170 ' +
  'C 292 174, 298 140, 306 124 ' +
  'C 312 112, 322 114, 320 130 ' +
  'C 318 148, 316 164, 326 168 ' +
  'C 336 172, 344 150, 352 140 ' +
  'C 358 132, 366 128, 374 130 ' +
  'C 392 134, 392 168, 372 172 ' +
  'C 354 174, 348 150, 362 136 ' +
  'C 372 128, 392 130, 400 140 ' +
  'C 410 152, 440 140, 470 130';

/** Closing flourish: starts where the name ends (470 130) and sweeps back under it. */
export const SIGNATURE_FLOURISH =
  'M 470 130 ' +
  'C 520 116, 565 118, 572 140 ' +
  'C 578 160, 540 176, 440 198 ' +
  'C 300 230, 140 234, 48 216';

export const SIGNATURE_DOT = { cx: 596, cy: 196, r: 4.5 } as const;
