// Hero-only foil material: the ORIGINAL holo shader, unchanged in output (its effect code now lives in
// hero/heroFoilChunk.ts so the layered hero scene runs the very same GLSL).
// The Forge preview and the gallery pit use the shared, reworked shader in
// HoloMaterial.tsx (registered as <holoShaderMaterial>). The hero slab keeps
// this one, registered under its own element name so the two never collide.
'use client';
import * as THREE from 'three';
import { shaderMaterial } from '@react-three/drei';
import { extend } from '@react-three/fiber';
import { HERO_FOIL_GLSL } from './hero/heroFoilChunk';

const HeroHoloShaderMaterial = shaderMaterial(
  {
    uTime: 0,
    uPointer: new THREE.Vector2(0.5, 0.5),
    uImage: null,
    uFinish: 0, // 0 base, 1 holo, 2 cracked, 3 star, 4 sparkle
    uIntensity: 1,
  },
  // vertex
  `
    varying vec2 vUv;
    varying vec3 vNormal;
    varying vec3 vViewDir;
    void main() {
      vUv = uv;
      vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
      vNormal = normalize(normalMatrix * normal);
      vViewDir = normalize(-mvPos.xyz);
      gl_Position = projectionMatrix * mvPos;
    }
  `,
  // fragment
  `
    uniform float uTime;
    uniform vec2 uPointer;
    uniform sampler2D uImage;
    uniform float uFinish;
    uniform float uIntensity;
    
    varying vec2 vUv;
    varying vec3 vNormal;
    varying vec3 vViewDir;

    ${HERO_FOIL_GLSL}

    void main() {
      vec2 uv = vUv;

      // Base image
      vec4 img = texture2D(uImage, uv);

      // Fresnel
      float fresnel = pow(1.0 - max(dot(vNormal, vViewDir), 0.0), 3.0);

      // Finish (holo / ice / star / sparkle), then vignette + scanline: shared with the hero scene
      vec3 finalColor = heroFoil(img.rgb, uv, uPointer, fresnel, uTime, uFinish, uIntensity);
      finalColor = heroFinish(finalColor, uv, 1.0);

      gl_FragColor = vec4(finalColor, 1.0);
    }
  `
);

extend({ HeroHoloShaderMaterial });

declare module '@react-three/fiber' {
  interface ThreeElements {
    // untyped on purpose, like the original declaration: the uniforms are set as
    // props (uImage is a Texture, its default is null) and this keeps every
    // call site type-checking exactly as before
    heroHoloShaderMaterial: any;
  }
}

export { HeroHoloShaderMaterial };
