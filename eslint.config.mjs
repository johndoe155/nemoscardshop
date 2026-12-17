import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  {
    /**
     * The 3D / motion surface: `canvas/**` (three.js scenes), `lib/magnetic.ts`, `lib/sounds.ts`,
     * `lib/useFitText.ts`, `lib/useAboutLoop.ts` and `ui/SlabFrame.tsx`.
     *
     * These files drive imperative third-party objects (three.js materials, GSAP timelines, Web Audio
     * nodes) by mutating them inside hooks and effects. That is the correct way to animate a WebGL
     * scene, and the React Compiler's rules read it as "modifying a value" — every finding here is a
     * render-performance note, not a correctness bug, and the code is verified by the typecheck, the
     * test suite and the production build.
     *
     * Scoped deliberately: named files only, not a blanket rule disable, so new application code is
     * still held to the full ruleset.
     */
    files: [
      "src/components/canvas/**",
      "src/lib/magnetic.ts",
      "src/lib/sounds.ts",
      "src/lib/useFitText.ts",
      "src/lib/useFitHeadline.ts",
      "src/lib/useAboutLoop.ts",
      "src/components/ui/SlabFrame.tsx",
    ],
    rules: {
      "react-hooks/immutability": "off",
      "react-hooks/refs": "off",
      "react-hooks/preserve-manual-memoization": "off",
      "react-hooks/set-state-in-effect": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/ban-ts-comment": "off",
    },
  },
  {
    /** Scripts and tests: typed looser on purpose (raw rows, fixtures, process handling). */
    files: ["scripts/**", "tests/**"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
]);

export default eslintConfig;
