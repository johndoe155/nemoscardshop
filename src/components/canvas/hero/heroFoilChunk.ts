/**
 * The hero foil effect, factored out of HeroHoloMaterial so the original slab shader and the layered
 * hero scene run the SAME GLSL. The maths is the original, verbatim; only the uniforms became parameters
 * (and random/noise gained a `hero` prefix so they cannot collide with three.js chunks).
 */
export const HERO_FOIL_GLSL = /* glsl */ `
  float heroRandom(vec2 st) {
    return fract(sin(dot(st.xy, vec2(12.9898,78.233))) * 43758.5453123);
  }

  float heroNoise(vec2 st) {
    vec2 i = floor(st);
    vec2 f = fract(st);
    float a = heroRandom(i);
    float b = heroRandom(i + vec2(1.0, 0.0));
    float c = heroRandom(i + vec2(0.0, 1.0));
    float d = heroRandom(i + vec2(1.0, 1.0));
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(a, b, u.x) + (c - a)* u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
  }

  vec3 heroHoloGradient(float t) {
    vec3 c1 = vec3(1.0, 0.3, 0.0); // orange
    vec3 c2 = vec3(0.0, 0.9, 1.0); // cyan
    vec3 c3 = vec3(1.0, 0.9, 0.0); // yellow
    vec3 c4 = vec3(1.0, 0.0, 0.9); // magenta
    float t2 = fract(t);
    if(t2 < 0.33) return mix(c1, c2, t2/0.33);
    else if(t2 < 0.66) return mix(c2, c3, (t2-0.33)/0.33);
    else return mix(c3, c4, (t2-0.66)/0.34);
  }

  // finish: 0 base, 1 holo, 2 cracked ice, 3 star, 4 sparkle
  vec3 heroFoil(vec3 finalColor, vec2 uv, vec2 pointer, float fresnel, float time, float finish, float intensity) {
    float dist = distance(uv, pointer);
    float pointerGlow = 1.0 - smoothstep(0.0, 0.6, dist);

    if(finish > 0.5 && finish < 1.5) {
      // HOLO
      float angle = atan(uv.y - pointer.y, uv.x - pointer.x);
      float holo = sin(angle * 6.0 + time * 0.5 + dist * 10.0) * 0.5 + 0.5;
      vec3 holoCol = heroHoloGradient(holo + time * 0.05 + pointer.x);
      float holoMask = fresnel * 0.8 + pointerGlow * 0.6 + 0.1;
      holoMask *= (0.5 + heroNoise(uv * 8.0 + time * 0.1) * 0.5);
      finalColor = mix(finalColor, holoCol, holoMask * 0.7 * intensity);
      finalColor += holoCol * fresnel * 0.4 * intensity;
    }
    else if(finish > 1.5 && finish < 2.5) {
      // CRACKED ICE
      vec2 crackedUv = uv * 12.0;
      float n = heroNoise(crackedUv);
      float cracks = smoothstep(0.3, 0.31, fract(n * 10.0));
      vec3 ice = vec3(0.8, 0.9, 1.0);
      float iceMask = (1.0 - cracks) * 0.3 + fresnel * 0.5;
      finalColor = mix(finalColor, ice, iceMask * 0.4);
      finalColor += vec3(1.0) * (1.0 - cracks) * 0.15 * pointerGlow;
      finalColor += vec3(1.0) * fresnel * 0.3;
    }
    else if(finish > 2.5 && finish < 3.5) {
      // STAR
      vec3 star1 = vec3(1.0, 0.84, 0.0);
      vec3 star2 = vec3(0.85, 0.65, 0.13);
      vec3 starGrad = mix(star2, star1, sin(uv.y * 3.0 + time * 0.2) * 0.5 + 0.5);
      float starMask = fresnel * 0.9 + pointerGlow * 0.5;
      starMask += heroNoise(uv * 20.0) * 0.1;
      finalColor = mix(finalColor, starGrad, starMask * 0.5 * intensity);
      finalColor += starGrad * fresnel * 0.6;
    }
    else if(finish > 3.5) {
      // SPARKLE: fine dot-matrix of twinkling foil specks, art left untouched
      vec2 g = uv * vec2(120.0, 170.0);
      vec2 id = floor(g);
      vec2 f = fract(g) - 0.5;
      vec2 jr = vec2(heroRandom(id + 1.7), heroRandom(id + 5.1)) - 0.5;
      float shape = 1.0 - smoothstep(0.20, 0.46, length(f - jr * 0.35));
      float h1 = heroRandom(id);
      float h2 = heroRandom(id + 7.31);
      float tw = 0.5 + 0.5 * sin(time * 1.0 + pointerGlow * 3.6 + h1 * 6.2831);
      float spark = shape * (0.03 + 0.97 * h2 * h2 * (0.25 + 0.75 * tw));
      vec3 pal = 0.55 + 0.45 * cos(6.2831 * (h2 + time * 0.05 + vec3(0.0, 0.33, 0.67)));
      vec3 tint = mix(vec3(1.0), pal * pal, step(0.74, h1) * 0.85);
      finalColor += tint * spark * (0.25 + 0.75 * pointerGlow + fresnel) * intensity;

      vec2 gg = uv * vec2(90.0, 130.0);
      vec2 gid = floor(gg);
      float gh = heroRandom(gid + 3.7);
      float gtw = 0.5 + 0.5 * sin(time * 2.6 + gh * 40.0);
      float spot = 1.0 - smoothstep(0.10, 0.40, length(fract(gg) - 0.5));
      vec3 gcol = mix(vec3(1.0, 0.55, 0.15), vec3(1.0), step(0.5, heroRandom(gid + 8.2)));
      finalColor += gcol * step(0.975, gh) * spot * (0.3 + 1.2 * gtw) * intensity;
    }
    return finalColor;
  }

  // Vignette + micro scratches, then the subtle scanline. scanAmt = 1.0 is the original.
  // Split into two pieces so the layered scene can place the vignette in viewport space and the scanline in card space.
  vec3 heroVignette(vec3 finalColor, vec2 uv) {
    float vignette = 1.0 - smoothstep(0.5, 1.2, length(uv - 0.5) * 1.5);
    return finalColor * (0.85 + vignette * 0.15);
  }

  vec3 heroScanline(vec3 finalColor, vec2 uv, float scanAmt) {
    float scan = sin(uv.y * 800.0) * 0.02 * scanAmt + (1.0 - 0.02 * scanAmt);
    return finalColor * scan;
  }

  vec3 heroFinish(vec3 finalColor, vec2 uv, float scanAmt) {
    return heroScanline(heroVignette(finalColor, uv), uv, scanAmt);
  }

  // The foil palette and mix ratios were authored against the slab shader, which wrote its values straight to the
  // framebuffer (no colour-space encode). A scene that ends in colorspace_fragment re-encodes linear -> sRGB, which
  // lifts and pastel-izes those colours. These let the scene run the foil in display (sRGB) space, so every foil
  // colour lands on screen exactly as authored, while the photographic layers stay colour-managed.
  vec3 heroToDisplay(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }

  vec3 heroFromDisplay(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  }
`;
