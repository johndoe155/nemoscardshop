#!/usr/bin/env node
/**
 * Copies the three brand typefaces into `public/fonts/` from their `@fontsource-variable` packages.
 *
 * Why a copy step: the site declares its faces with plain `@font-face` rules in `src/app/globals.css`
 * and preloads three of them from `src/app/layout.tsx`, so the files have to exist at `/fonts/...` in
 * the deployed output. All three families are open source (SIL OFL 1.1) and published on npm, so
 * pinning the packages in `devDependencies` keeps the binaries out of the repository
 * and makes the exact files reproducible from the lockfile. `npm run fonts` (and `prebuild` /
 * `pretest`) run this; a deploy that installs with `--omit=dev` can run it in a build step that has
 * the dev dependencies, or drop the design bundle's own files in at the same paths.
 *
 *   node scripts/copy-fonts.mjs            # warn and continue when a package is missing (postinstall)
 *   node scripts/copy-fonts.mjs --strict   # fail: never ship system-fallback fonts silently
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const strict = process.argv.includes("--strict");

/** `to` is relative to `public/fonts/`. Keep in sync with the `url()`s in `src/app/globals.css`. */
const FONTS = [
  { pkg: "@fontsource-variable/manrope", file: "manrope-latin-wght-normal.woff2", to: "manrope/manrope-latin-wght-normal.woff2" },
  { pkg: "@fontsource-variable/manrope", file: "manrope-latin-ext-wght-normal.woff2", to: "manrope/manrope-latin-ext-wght-normal.woff2" },
  { pkg: "@fontsource-variable/manrope", file: "manrope-vietnamese-wght-normal.woff2", to: "manrope/manrope-vietnamese-wght-normal.woff2" },
  { pkg: "@fontsource-variable/mona-sans", file: "mona-sans-latin-wght-normal.woff2", to: "mona-sans/mona-sans-latin-wght-normal.woff2" },
  { pkg: "@fontsource-variable/syne", file: "syne-latin-wght-normal.woff2", to: "syne/syne-latin-wght-normal.woff2" },
];

function packageRoot(pkg) {
  try {
    return dirname(require.resolve(`${pkg}/package.json`));
  } catch {
    return null;
  }
}

const missing = [];
let copied = 0;
const licenses = new Set();

for (const font of FONTS) {
  const pkgRoot = packageRoot(font.pkg);
  const source = pkgRoot ? join(pkgRoot, "files", font.file) : null;
  if (!source || !existsSync(source)) {
    missing.push(`${font.pkg}/files/${font.file}`);
    continue;
  }
  const target = join(root, "public", "fonts", font.to);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  copied++;
  // SIL OFL: the licence travels with the font files wherever they are redistributed.
  licenses.add(JSON.stringify({ pkgRoot, to: font.to.split("/")[0] }));
}

for (const entry of licenses) {
  const { pkgRoot, to } = JSON.parse(entry);
  const licence = join(pkgRoot, "LICENSE");
  if (existsSync(licence)) copyFileSync(licence, join(root, "public", "fonts", to, "LICENSE.txt"));
}

if (missing.length > 0) {
  const message = `[fonts] ${missing.length} font file(s) could not be copied — the site would render in a system fallback:\n${missing.map((m) => `  • ${m}`).join("\n")}\n  Install the dev dependencies (npm install) or copy the design bundle's files into public/fonts/.`;
  if (strict) {
    console.error(message);
    process.exit(1);
  }
  console.warn(message);
} else {
  const bytes = FONTS.reduce((sum, font) => sum + statSync(join(root, "public", "fonts", font.to)).size, 0);
  console.log(`fonts: ${copied}/${FONTS.length} files copied to public/fonts (${Math.round(bytes / 1024)} KB)`);
}
