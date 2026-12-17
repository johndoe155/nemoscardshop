'use client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { easing } from 'maath';
import { useVaultStore } from '@/store/useVaultStore';
import { heroIntro } from '@/lib/heroIntro';
import { HERO_ASSETS, type HeroSetName } from './heroAssets';
import { HERO_SCENE, HERO_SET_SWITCH, HERO_STROKES, resolveHeroPhases } from './heroConfig';
import { coverTransform, layerTravel } from './heroLayout';
import { createHeroSceneMaterial } from './HeroSceneMaterial';
import { useHeroTextures } from './useHeroTextures';

const FINISH_MAP: Record<string, number> = { base: 0, holo: 1, 'cracked-ice': 2, star: 3, sparkle: 4 };

/** desktop | mobile by viewport aspect (the art is 16:9 / 9:16), with hysteresis so resizing near square never flip-flops. */
function useHeroSetName(aspect: number): HeroSetName {
  const [set, setSet] = useState<HeroSetName>(aspect >= 1 ? 'desktop' : 'mobile');
  useEffect(() => {
    if (set === 'desktop' && aspect < HERO_SET_SWITCH.toMobileBelow) setSet('mobile');
    else if (set === 'mobile' && aspect > HERO_SET_SWITCH.toDesktopAbove) setSet('desktop');
  }, [aspect, set]);
  return set;
}

/**
 * The layered hero: one full-bleed plane in the existing fixed canvas, driven entirely by
 * heroIntro.progress (the draw clock, then the scroll position over the pinned runway). Every value is a pure function of progress.
 */
export function HeroScene() {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);
  const finishType = useVaultStore((s) => s.finishType);
  const aspect = size.width / size.height;

  const setName = useHeroSetName(aspect);
  const textures = useHeroTextures(setName);
  const material = useMemo(() => createHeroSceneMaterial(), []);
  const meshRef = useRef<THREE.Mesh>(null);
  const pointer = useRef(new THREE.Vector2(0.5, 0.5));
  const away = useRef({ v: 0 }); // damped recede as the hero scrolls away once its pinned runway has ended, 0..1
  // Pointer parallax + idle float are held neutral until the stroke crossfade has landed, so the scene sits exactly where the strokes were
  // drawn (they are registered to the neutral pose); then the depth wakes up. -1 = not yet initialised (a skipped intro starts awake).
  const live = useRef({ v: -1 });
  const epoch = useRef(heroIntro.epoch); // the hero started over (the footer's zoom looped back into it): damped state starts over too
  const tilt = useRef(new THREE.Vector2()); // damped pointer deflection, -1..1 (the slab's group rotation, as parallax)
  const isCoarse = useMemo(() => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches, []);

  // everything that depends on the viewport / asset set, solved once per change (not per frame)
  const layout = useMemo(() => {
    const assets = HERO_ASSETS[(textures?.set ?? setName) as HeroSetName];
    const cover = coverTransform(aspect, assets.aspect);
    return {
      cover,
      cloudTravel: layerTravel(assets.cloud.top, cover),
      mountainTravel: layerTravel(assets.mountain.top, cover),
    };
  }, [aspect, setName, textures?.set]);

  // keep the plane exactly full-bleed at its distance for the current fov / aspect
  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const h = 2 * HERO_SCENE.planeDistance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    mesh.scale.set(h * aspect, h, 1);
    mesh.position.set(0, 0, camera.position.z - HERO_SCENE.planeDistance);
  }, [aspect, camera, camera.fov]);

  useLayoutEffect(() => {
    const u = material.uniforms;
    u.uCoverScale.value.set(...layout.cover.scale);
    u.uCoverOffset.value.set(...layout.cover.offset);
    u.uAspect.value = aspect;
    // the slab's card space, at the slab's distance from the camera: swirl proportions come from here
    const viewH = 2 * HERO_SCENE.foilSpace.slabDistance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    u.uFoilScale.value.set(viewH / HERO_SCENE.foilSpace.slabWidth, viewH / HERO_SCENE.foilSpace.slabHeight);
    const portrait = 1 - THREE.MathUtils.smoothstep(aspect, 0.85, 1.15); // 0 landscape .. 1 portrait, blended near square
    u.uScrim.value.w = portrait;
  }, [layout, material, aspect, camera]);

  useLayoutEffect(() => {
    if (!textures) return;
    material.uniforms.uBackground.value = textures.background;
    material.uniforms.uMountain.value = textures.mountain;
    material.uniforms.uCloud.value = textures.cloud;
  }, [textures, material]);

  useEffect(() => () => material.dispose(), [material]);

  // Failsafe: if the scene can never draw (shader fails to compile on this GPU), do not trap the user behind a scroll lock
  // for an intro nobody can see. Finish the intro (which releases the page) and fall back to the plain dark page.
  useEffect(() => {
    const prev = gl.debug.onShaderError;
    gl.debug.onShaderError = (...args) => {
      console.error('[hero] shader failed to compile, skipping the intro');
      heroIntro.skip();
      prev?.(...args);
    };
    return () => {
      gl.debug.onShaderError = prev;
    };
  }, [gl]);

  useFrame((state, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;
    // The canvas is fixed behind the page: once the hero has scrolled clear, stop drawing it
    mesh.visible = !!textures && heroIntro.inView();
    if (!mesh.visible) return;

    const u = material.uniforms;
    const P = HERO_SCENE.parallax;
    const ph = resolveHeroPhases(heroIntro.progress);
    if (epoch.current !== heroIntro.epoch) {
      epoch.current = heroIntro.epoch;
      away.current.v = 0; // not left over from the scroll that took the first run away
      live.current.v = -1; // asleep again until the crossfade has landed
    }

    // the stroke intro's closing stage: the scene eases in over the base colour (the stroke canvas fades out above it), resolving
    // from a mip-bias focus pull: the donor's smoothstep fade + blur(6px) -> 0
    u.uReveal.value = ph.reveal;
    u.uBlur.value = HERO_STROKES.blurBias * (1 - ph.reveal);
    // the foil is on from the first frame (like the slab's); `floor` < 1 would ease part of it in with the crossfade
    u.uFoilMix.value = HERO_SCENE.foil.floor + (1 - HERO_SCENE.foil.floor) * ph.reveal;
    u.uCloudShift.value = layout.cloudTravel * ph.cloud;
    u.uMountainShift.value = layout.mountainTravel * (1 - ph.mountain);
    u.uMountainVisible.value = ph.mountain > 0 ? 1 : 0; // withheld until its push-up begins

    // Pointer: foil sheen follows the cursor, and the layers shift by depth (the slab tilted toward it).
    // Read from the store, imperatively, exactly as the slab did: Providers feeds it from a window pointermove listener.
    // (R3F's own state.pointer only updates from events on the canvas, and this canvas is pointer-events-none, so it
    // never leaves 0,0.) Touch skips both, as the slab did: pointermove fires mid-scroll with huge jumps.
    const t = state.clock.elapsedTime;
    const cursor = useVaultStore.getState().pointer; // 0..1, y down
    const tx = isCoarse ? 0.5 : Math.min(1, Math.max(0, cursor.x));
    const ty = isCoarse ? 0.5 : 1 - Math.min(1, Math.max(0, cursor.y)); // flipped to y up, like the slab's uPointer
    easing.damp2(pointer.current, [tx, ty], 0.25, delta);
    u.uPointer.value.copy(pointer.current);
    easing.damp2(tilt.current, [(tx - 0.5) * 2, (ty - 0.5) * 2], P.damp, delta); // -1..1, +x right, +y up

    // once the intro is done, scrolling the hero away keeps driving depth parallax (growth + drift), damped like the slab's recede
    easing.damp(away.current, 'v', heroIntro.getState().away, P.away.damp, delta);
    const a = away.current.v;

    if (live.current.v < 0) live.current.v = ph.reveal >= 1 ? 1 : 0;
    easing.damp(live.current, 'v', ph.reveal >= 1 ? 1 : 0, HERO_STROKES.parallaxWake, delta);
    const wake = live.current.v;

    const bob = Math.sin(t * P.float.speed); // idle float
    const par = (v: THREE.Vector2, k: 'background' | 'mountain' | 'cloud') =>
      v.set(
        tilt.current.x * P.pointer[k] * wake,
        (tilt.current.y * P.pointer[k] * P.vertical + bob * P.float[k]) * wake + P.away.drift[k] * a
      );
    par(u.uParBg.value, 'background');
    par(u.uParMt.value, 'mountain');
    par(u.uParCl.value, 'cloud');

    // dolly: the slab receded as you scrolled; layers start slightly closer and settle, nearer layers moving more
    const back = 1 - ph.settle;
    u.uZoom.value.set(
      P.zoom * (1 + P.dolly.background * back) * (1 + P.away.zoom.background * a),
      P.zoom * (1 + P.dolly.mountain * back) * (1 + P.away.zoom.mountain * a),
      P.zoom * (1 + P.dolly.cloud * back) * (1 + P.away.zoom.cloud * a)
    );

    u.uTime.value = t;
    u.uFinish.value = FINISH_MAP[finishType] ?? 1;
  });

  return (
    <mesh ref={meshRef} frustumCulled={false} renderOrder={-1} visible={false}>
      <planeGeometry args={[1, 1]} />
      <primitive object={material} attach="material" />
    </mesh>
  );
}
