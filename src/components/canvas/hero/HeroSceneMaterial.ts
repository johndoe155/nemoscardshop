import * as THREE from 'three';
import { HERO_FOIL_GLSL } from './heroFoilChunk';
import { HERO_BASE_HEX, HERO_SCENE, HERO_STROKES } from './heroConfig';

/**
 * One full-bleed pass that composites the three hero layers (bottom to top: background, mountain, cloud).
 * A single cover transform feeds all three samplers, so framing can never drift between layers.
 *
 *  - layer displacement  : cloud pulled down / mountain pushed up are UV shifts (GPU-cheap, no geometry moves)
 *  - scene fog           : each layer is fogged from the scene's own <fog> uniforms at its own depth
 *  - crossfade           : the (background + cloud) composite eases in over the flat base colour as ONE image (uReveal), through a
 *                          mip-bias focus pull (uBlur) that resolves as it lands: the stroke intro's closing stage, see HERO_STROKES
 *  - hero foil shader    : the shared HERO_FOIL_GLSL, run in display space (as the slab did), present from the first frame (uFoilMix)
 *  - grade + scrim       : keeps cream type legible and the look in the site's dark register
 */
const vertexShader = /* glsl */ `
  varying vec2 vUv;
  #include <fog_pars_vertex>
  void main() {
    vUv = uv;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D uBackground;
  uniform sampler2D uMountain;
  uniform sampler2D uCloud;

  uniform vec2 uCoverScale;
  uniform vec2 uCoverOffset;
  uniform float uCloudShift;
  uniform float uMountainShift;
  uniform float uMountainVisible;
  uniform vec3 uLayerDepth;
  uniform vec3 uZoom;      // per-layer zoom (overscan x dolly): background, mountain, cloud
  uniform vec2 uParBg;     // per-layer parallax offsets (pointer + float)
  uniform vec2 uParMt;
  uniform vec2 uParCl;
  uniform vec2 uFoilScale; // viewport -> the slab's card space (see HERO_SCENE.foilSpace)

  uniform float uAspect;
  uniform float uReveal; // 0..1: how much of the layered scene shows over the base colour (the eased crossfade)
  uniform float uBlur; //   focus pull in mip levels: HERO_STROKES.blurBias at the start of the crossfade, 0 once it has landed

  uniform float uFoilMix; // how much of the foil is applied (HERO_SCENE.foil.floor .. 1, see HeroScene)
  uniform float uTime;
  uniform vec2 uPointer;
  uniform float uFinish;
  uniform float uIntensity;
  uniform float uScan;

  uniform vec3 uBase;
  uniform vec3 uGrade;   // exposure, saturation, vibrance
  uniform vec4 uScrim;   // horizontal strength, horizontal reach, vertical strength, portrait mix

  varying vec2 vUv;

  #include <common>
  #include <dithering_pars_fragment>
  #include <fog_pars_fragment>

  ${HERO_FOIL_GLSL}

  // The scene's fog at this layer's depth (mirrors three's own fog_fragment, per layer)
  vec3 layerFog(vec3 c, float depthOffset) {
    #ifdef USE_FOG
      #ifdef FOG_EXP2
        float d = vFogDepth + depthOffset;
        float f = 1.0 - exp(-fogDensity * fogDensity * d * d);
      #else
        float f = smoothstep(fogNear, fogFar, vFogDepth + depthOffset);
      #endif
      return mix(c, fogColor, f);
    #else
      return c;
    #endif
  }

  // Sample a layer through the shared cover transform. shiftV displaces it DOWN by that fraction of the viewport;
  // zoom/par are the layer's own overscan + parallax. Every layer takes the SAME cover transform: only depth differs.
  vec4 layer(sampler2D tex, float shiftV, float zoom, vec2 par) {
    vec2 v = (vUv - 0.5) / zoom + 0.5 + par;
    vec2 iuv = uCoverOffset + vec2(v.x, v.y + shiftV) * uCoverScale;
    vec4 c = texture2D(tex, iuv, uBlur);
    c.a *= step(0.0, iuv.y) * step(iuv.y, 1.0);
    return c;
  }

  void main() {
    // 1. composite, back to front, each layer fogged at its own depth
    vec4 bg = layer(uBackground, 0.0, uZoom.x, uParBg);
    vec4 mt = layer(uMountain, uMountainShift, uZoom.y, uParMt);
    vec4 cl = layer(uCloud, uCloudShift, uZoom.z, uParCl);
    mt.a *= uMountainVisible;

    vec3 C = layerFog(bg.rgb, uLayerDepth.x);
    C = mix(C, layerFog(mt.rgb, uLayerDepth.y), mt.a);
    C = mix(C, layerFog(cl.rgb, uLayerDepth.z), cl.a);

    // 2. grade (saturation + vibrance: muted colours are lifted more than saturated ones) + scrim
    float lum = dot(C, vec3(0.2126, 0.7152, 0.0722));
    float chroma = (max(C.r, max(C.g, C.b)) - min(C.r, min(C.g, C.b))) / max(max(C.r, max(C.g, C.b)), 1e-4);
    C = mix(vec3(lum), C, uGrade.y * (1.0 + uGrade.z * (1.0 - chroma))) * uGrade.x;
    float scrimH = uScrim.x * (1.0 - smoothstep(0.0, uScrim.y, vUv.x));
    float scrimV = uScrim.z * (0.55 + 0.45 * sin(vUv.y * 3.14159265));
    C *= 1.0 - mix(scrimH, scrimV, uScrim.w);

    // 3. hero foil shader (the slab's own GLSL). The swirl runs in the slab's card space, so it keeps its original
    //    proportions; the real fresnel on the slab was ~0 (it never tilts past ~20 deg), so it is 0 here.
    //    Like the slab it runs in DISPLAY (sRGB) space: its palette and mix ratios were authored there, and doing the
    //    maths in linear then letting colorspace_fragment encode lifts every foil colour toward pastel.
    //    The vignette is evaluated in viewport space (it was a per-card vignette; in card space it would darken the
    //    outer third of a full-bleed image). The scanline keeps card space so its pitch matches the slab's.
    vec2 fUv = (vUv - 0.5) * vec2(uAspect, 1.0) * uFoilScale + 0.5;
    vec2 fPt = (uPointer - 0.5) * vec2(uAspect, 1.0) * uFoilScale + 0.5;
    vec3 fx = heroFoil(heroToDisplay(C), fUv, fPt, 0.0, uTime, uFinish, uIntensity);
    fx = heroScanline(heroVignette(fx, vUv), fUv, uScan);
    C = mix(C, heroFromDisplay(fx), uFoilMix);

    // 4. crossfade over the flat base colour (the stroke canvas sits above this and fades out as it lands)
    gl_FragColor = vec4(mix(uBase, C, uReveal), 1.0);

    #include <colorspace_fragment>
    #include <dithering_fragment>
  }
`;

export type HeroSceneMaterial = THREE.ShaderMaterial & { uniforms: Record<string, THREE.IUniform> };

export function createHeroSceneMaterial(): HeroSceneMaterial {
  const uniforms: Record<string, THREE.IUniform> = {
    ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
    uBackground: { value: null },
    uMountain: { value: null },
    uCloud: { value: null },
    uCoverScale: { value: new THREE.Vector2(1, 1) },
    uCoverOffset: { value: new THREE.Vector2(0, 0) },
    uCloudShift: { value: 0 },
    uMountainShift: { value: 1 },
    uMountainVisible: { value: 0 },
    uZoom: { value: new THREE.Vector3(1, 1, 1) },
    uParBg: { value: new THREE.Vector2() },
    uParMt: { value: new THREE.Vector2() },
    uParCl: { value: new THREE.Vector2() },
    uFoilScale: { value: new THREE.Vector2(1, 1) },
    uLayerDepth: {
      value: new THREE.Vector3(HERO_SCENE.layerDepth.background, HERO_SCENE.layerDepth.mountain, HERO_SCENE.layerDepth.cloud),
    },
    uAspect: { value: 1 },
    uReveal: { value: 0 },
    uBlur: { value: HERO_STROKES.blurBias },
    uFoilMix: { value: HERO_SCENE.foil.floor },
    uTime: { value: 0 },
    uPointer: { value: new THREE.Vector2(0.5, 0.5) },
    uFinish: { value: 1 },
    uIntensity: { value: HERO_SCENE.foil.intensity },
    uScan: { value: HERO_SCENE.foil.scanline },
    uBase: { value: new THREE.Color(HERO_BASE_HEX) }, // converted to linear by three, like the scene fog
    uGrade: { value: new THREE.Vector3(HERO_SCENE.grade.exposure, HERO_SCENE.grade.saturation, HERO_SCENE.grade.vibrance) },
    uScrim: { value: new THREE.Vector4(HERO_SCENE.scrim.horizontal, HERO_SCENE.scrim.reach, HERO_SCENE.scrim.vertical, 0) },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    fog: true,
    dithering: true, // kills banding in the dark graded sky
    depthTest: false,
    depthWrite: false,
    toneMapped: false, // photographic layers: no ACES
  });
  return mat as HeroSceneMaterial;
}
