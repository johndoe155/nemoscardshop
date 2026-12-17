'use client';
import { useLayoutEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { EffectComposer, ToneMapping } from '@react-three/postprocessing';
import { Effect, EffectAttribute, ToneMappingMode } from 'postprocessing';
import { MASK_LAYER, MAX_BLUR_PX } from '@/components/canvas/vaultFx';

/**
 * Proximity blur for the vault: every slab softens on its own curve as the lens closes on it
 * (see vaultFx.ts, blurAt), so one slab can stay almost sharp while its neighbour goes properly out of focus.
 * A global depth-of-field cannot do that (one focus band, one strength for everything), so this is a small
 * two-step pass instead:
 *
 *   1. mask    each slab carries an invisible silhouette on MASK_LAYER (Card, GalleryPitPhysics.tsx), coloured
 *              with that slab's current blur radius (R) and view depth (G). The effect renders those, and
 *              only those, to a half-resolution target just before it blurs.
 *   2. blur    a variable-radius disc gather: each pixel blurs by the radius under it. A slab that is
 *              nearer *and* blurrier than a pixel also bleeds over it, so a soft slab has a soft edge
 *              instead of a hard rim; a nearer, sharper slab is never smeared into the one behind it.
 *
 * Radii are in px on a 900px-tall frame, so the look is the same at any resolution / pixel ratio.
 * Loaded on demand by GalleryPitPhysics (desktop only) and wrapped there so a failure here only
 * costs the blur, never the vault.
 *
 * Rendering through a composer skips the renderer's tone mapping (it only applies to the screen),
 * so ACES is re-applied last to keep the slabs looking exactly as they do without this pass.
 */

const MASK_SCALE = 0.5;

const FRAG = /* glsl */ `
  uniform sampler2D tMask;
  uniform float uScale;
  uniform float uMaxPx;

  #define OWN_TAPS 24
  #define BLEED_TAPS 20

  // mask R holds sqrt(radius / max), so the near-imperceptible end keeps its precision in 8 bits
  float decodeRadius(float m) {
    return m * m * uMaxPx * uScale;
  }

  vec2 diskTap(int i, int n, float rot) {
    float r = sqrt((float(i) + 0.5) / float(n));
    float a = float(i) * 2.39996323 + rot;
    return vec2(cos(a), sin(a)) * r;
  }

  void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
    vec4 mc = texture2D(tMask, uv);
    float rC = decodeRadius(mc.r);
    float dC = mc.g;

    // the strongest blur anywhere within reach: most of the frame has none and leaves right here
    float reach = uMaxPx * uScale;
    float rN = rC;
    for (int k = 0; k < 8; k++) {
      float a = float(k) * 0.785398;
      vec2 dir = vec2(cos(a), sin(a));
      rN = max(rN, decodeRadius(texture2D(tMask, uv + dir * reach * 0.5 * texelSize).r));
      rN = max(rN, decodeRadius(texture2D(tMask, uv + dir * reach * texelSize).r));
    }
    if (rN < 0.45) {
      outputColor = inputColor;
      return;
    }

    // per-pixel rotation turns the disc's sampling pattern into fine noise instead of banding
    float rot = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

    // this pixel's own blur: a disc of its own radius
    vec4 own = inputColor;
    if (rC > 0.45) {
      vec4 acc = vec4(0.0);
      float wsum = 0.0;
      for (int i = 0; i < OWN_TAPS; i++) {
        vec2 suv = uv + diskTap(i, OWN_TAPS, rot) * rC * texelSize;
        vec2 ms = texture2D(tMask, suv).rg;
        float rS = decodeRadius(ms.r);
        // a nearer, sharper slab must not smear into the one behind it
        float nearer = smoothstep(0.0, 0.02, dC - ms.g);
        float w = 1.0 - nearer * step(rS + 0.45, rC);
        acc += texture2D(inputBuffer, suv) * w;
        wsum += w;
      }
      own = wsum > 0.001 ? acc / wsum : inputColor;
    }

    // a nearer, blurrier slab spreads over this pixel: coverage = how much of its disc lands here
    vec4 result = own;
    if (rN > rC + 0.45) {
      vec4 acc = vec4(0.0);
      float cov = 0.0;
      for (int i = 0; i < BLEED_TAPS; i++) {
        vec2 o = diskTap(i, BLEED_TAPS, rot + 1.7) * rN;
        vec2 suv = uv + o * texelSize;
        vec2 ms = texture2D(tMask, suv).rg;
        float rS = decodeRadius(ms.r);
        float front = smoothstep(0.0, 0.02, dC - ms.g);
        float w = front * clamp(rS - length(o) + 1.0, 0.0, 1.0) * step(rC + 0.45, rS);
        acc += texture2D(inputBuffer, suv) * w;
        cov += w;
      }
      if (cov > 0.001) result = mix(own, acc / cov, cov / float(BLEED_TAPS));
    }
    outputColor = result;
  }
`;

/** Renders the slabs' blur proxies to a small target, then blurs each pixel by the radius under it. */
export class CardBlurEffect extends Effect {
  /** the vault's scene + lens, set by <FocalBlur> */
  maskScene: THREE.Scene | null = null;
  maskCamera: THREE.Camera | null = null;
  private maskTarget: THREE.WebGLRenderTarget;
  private readonly clearColor = new THREE.Color(0, 1, 0); // R 0 = no blur, G 1 = infinitely far
  private readonly savedColor = new THREE.Color();

  constructor() {
    const maskTarget = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
    });
    super('CardBlurEffect', FRAG, {
      // it reads neighbouring pixels of the previous result, so it needs a pass of its own
      attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, THREE.Uniform>([
        ['tMask', new THREE.Uniform(maskTarget.texture)],
        ['uScale', new THREE.Uniform(1)],
        ['uMaxPx', new THREE.Uniform(MAX_BLUR_PX)],
      ]),
    });
    this.maskTarget = maskTarget;
  }

  update(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget) {
    const scene = this.maskScene;
    const camera = this.maskCamera;
    if (!scene || !camera) return;

    const w = Math.max(2, Math.round(inputBuffer.width * MASK_SCALE));
    const h = Math.max(2, Math.round(inputBuffer.height * MASK_SCALE));
    if (this.maskTarget.width !== w || this.maskTarget.height !== h) this.maskTarget.setSize(w, h);
    this.uniforms.get('tMask')!.value = this.maskTarget.texture;
    this.uniforms.get('uScale')!.value = inputBuffer.height / 900;

    // draw only the proxies: the camera sees MASK_LAYER alone for this one render
    const prevTarget = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.savedColor);
    const prevLayers = camera.layers.mask;
    const prevBackground = scene.background;

    scene.background = null;
    camera.layers.set(MASK_LAYER);
    renderer.setRenderTarget(this.maskTarget);
    renderer.setClearColor(this.clearColor, 1);
    renderer.autoClear = true;
    renderer.render(scene, camera);

    camera.layers.mask = prevLayers;
    scene.background = prevBackground;
    renderer.autoClear = prevAuto;
    renderer.setClearColor(this.savedColor, prevAlpha);
    renderer.setRenderTarget(prevTarget);
  }

  dispose() {
    this.maskTarget.dispose();
    super.dispose();
  }
}

export default function FocalBlur() {
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const effect = useMemo(() => new CardBlurEffect(), []);
  useLayoutEffect(() => {
    effect.maskScene = scene;
    effect.maskCamera = camera;
  }, [effect, scene, camera]);

  return (
    <EffectComposer multisampling={4} enableNormalPass={false}>
      <primitive object={effect} dispose={null} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
    </EffectComposer>
  );
}
