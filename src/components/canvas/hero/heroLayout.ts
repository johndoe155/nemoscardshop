import type { HeroLayerName, HeroSetName } from './heroAssets';
import { HERO_PARALLAX_MAX_Y, HERO_SCENE, HERO_SET_SWITCH, resolveHeroPhases } from './heroConfig';

export interface CoverTransform {
  scale: [number, number];
  offset: [number, number];
}

/**
 * background-size: cover, as a UV transform: viewport uv (0..1) -> image uv = offset + uv * scale.
 * ONE transform is shared by all three layers (they have identical aspect), so their relative
 * positions are locked at every viewport size.
 */
export function coverTransform(
  viewAspect: number,
  imageAspect: number,
  anchor: readonly [number, number] = HERO_SCENE.anchor
): CoverTransform {
  let sx = 1, sy = 1;
  if (viewAspect > imageAspect) sy = imageAspect / viewAspect; // viewport wider: crop top/bottom
  else sx = viewAspect / imageAspect; //                          viewport narrower: crop left/right
  return { scale: [sx, sy], offset: [(1 - sx) * anchor[0], (1 - sy) * anchor[1]] };
}

/**
 * How far (in layer-space viewport heights) a layer must be displaced downward to sit fully below the frame.
 * Derived from the layer's measured top edge (`top`, fraction of image height from the top), so it is exact at
 * every aspect ratio. `zoom` is the layer's smallest zoom (the overscan): the screen position of the top edge is
 * (topInView - shift - 0.5) * zoom + 0.5, which must end up below -margin. Padded by the parallax reach so a
 * pointer-shifted layer never peeks back in. Used for the cloud's exit and the mountain's starting position.
 */
export function layerTravel(
  top: number,
  cover: CoverTransform,
  zoom: number = HERO_SCENE.parallax.zoom,
  margin: number = HERO_SCENE.travelMargin + HERO_PARALLAX_MAX_Y
): number {
  const topInView = (1 - top - cover.offset[1]) / cover.scale[1]; // layer-space v of the layer's top edge (0 bottom, 1 top)
  return Math.max(0, topInView - 0.5 + (0.5 + margin) / zoom);
}

/**
 * desktop | mobile by viewport aspect (the art is 16:9 / 9:16), with a hysteresis band so a resize hovering near square never
 * flip-flops. Pure form of the rule HeroScene applies to its textures: the stroke overlay asks the same question.
 */
export function nextHeroSet(current: HeroSetName | null, aspect: number): HeroSetName {
  if (current === 'desktop' && aspect < HERO_SET_SWITCH.toMobileBelow) return 'mobile';
  if (current === 'mobile' && aspect > HERO_SET_SWITCH.toDesktopAbove) return 'desktop';
  return current ?? (aspect >= 1 ? 'desktop' : 'mobile');
}

/**
 * A layer's zoom at a given hero progress with parallax neutral: the overscan x the dolly. The same product HeroScene feeds the
 * shader as `uZoom` (it adds the post-lock scroll recede on top, which is 1 during the draw).
 */
export function heroLayerZoom(layer: HeroLayerName, progress: number): number {
  const P = HERO_SCENE.parallax;
  return P.zoom * (1 + P.dolly[layer] * (1 - resolveHeroPhases(progress).settle));
}
