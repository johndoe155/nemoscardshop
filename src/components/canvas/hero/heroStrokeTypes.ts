/**
 * Contour data traced from the hero art by scripts/hero/build_hero_contours.py.
 *
 * `levels[i]` is the i-th contour ladder rung (0 = broad silhouette ... 3 = fine detail). Each polyline is flat:
 *   [layer, x0, y0, dx1, dy1, dx2, dy2, ...]
 * layer 0 = background, 1 = cloud; x / y are integer art units in the layer's own image space (`width` x `height`, the donor's
 * 1600x900 on desktop, 900x1600 on mobile); every vertex after the first is a delta from the one before it.
 */
export type HeroContourPoly = number[];

export interface HeroContourSet {
  width: number;
  height: number;
  levels: HeroContourPoly[][];
}
