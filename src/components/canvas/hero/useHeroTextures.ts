import { useEffect, useState } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { heroIntro } from '@/lib/heroIntro';
import { HERO_ASSETS, type HeroSetName } from './heroAssets';
import { mediaUrl } from '@/lib/site/media';

export interface HeroTextures {
  set: HeroSetName;
  background: THREE.Texture;
  mountain: THREE.Texture;
  cloud: THREE.Texture;
}

/**
 * Loads one asset set (desktop | mobile). Uses the default THREE loading manager so drei's useProgress
 * (and therefore the Preloader) waits for the hero art. On a set change the PREVIOUS textures stay on
 * screen until the new ones are fully loaded, so a resize across the breakpoint never blanks the scene.
 */
export function useHeroTextures(set: HeroSetName): HeroTextures | null {
  const gl = useThree((s) => s.gl);
  const [textures, setTextures] = useState<HeroTextures | null>(null);

  // The intro clock waits for the first set of layers, so the crossfade never reveals an empty scene. Released as soon as they are in
  // (or the hero is skipped, or this unmounts); a no-op once the intro has started, so a later set switch never holds anything.
  useEffect(() => {
    heroIntro.hold('textures');
    return () => heroIntro.release('textures');
  }, []);
  useEffect(() => {
    if (textures) heroIntro.release('textures');
  }, [textures]);

  useEffect(() => {
    let alive = true;
    const loader = new THREE.TextureLoader();
    const aniso = Math.min(8, gl.capabilities.getMaxAnisotropy());
    const assets = HERO_ASSETS[set];
    const load = (url: string) =>
      new Promise<THREE.Texture>((resolve, reject) => {
        loader.load(
          url,
          (t) => {
            t.colorSpace = THREE.SRGBColorSpace;
            t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
            t.minFilter = THREE.LinearMipmapLinearFilter;
            t.magFilter = THREE.LinearFilter;
            t.anisotropy = aniso;
            resolve(t);
          },
          undefined,
          reject
        );
      });

    Promise.all([load(mediaUrl(assets.background.url)), load(mediaUrl(assets.mountain.url)), load(mediaUrl(assets.cloud.url))])
      .then(([background, mountain, cloud]) => {
        const next: HeroTextures = { set, background, mountain, cloud };
        if (!alive) {
          [background, mountain, cloud].forEach((t) => t.dispose());
          return;
        }
        setTextures(next);
      })
      .catch((err) => {
        // nothing to reveal: finish the intro (which also releases the scroll lock) rather than leave an empty hero locked on screen
        console.warn('[hero] failed to load layer textures, skipping the intro', err);
        heroIntro.skip();
      });

    return () => {
      alive = false;
    };
  }, [set, gl]);

  // free the superseded set (after a beat, so no frame samples a disposed texture)
  useEffect(() => {
    if (!textures) return;
    const prev = textures;
    return () => {
      window.setTimeout(() => [prev.background, prev.mountain, prev.cloud].forEach((t) => t.dispose()), 400);
    };
  }, [textures]);

  return textures;
}
