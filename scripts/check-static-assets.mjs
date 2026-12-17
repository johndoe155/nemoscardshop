#!/usr/bin/env node
/**
 * Static-asset audit: which files does `src/` expect to find in `public/` that are not there?
 *
 *   node scripts/check-static-assets.mjs          # exit 1 when something is missing
 *   node scripts/check-static-assets.mjs --warn   # report only, always exit 0
 *
 * The favicon / home-screen icon set is checked-in artwork (see README §"Site icons"; its integrity is
 * pinned by tests/site-icons.sha256), and the fonts are copied by `npm run fonts`. The photography
 * comes from the design bundle. A missing image only 404s, but a missing font face silently changes the typography of
 * every page, so the gap has to be visible before a deploy rather than discovered by a customer.
 *
 * LITERAL references are resolved (`"/cards/x.jpg"`, `url('/fonts/x.woff2')`), and so are templates
 * fed from a list of bare file names declared in the same file (`/gallery/${realImages[0]}` with
 * `const realImages = ['a.jpg', ...]`, which is how src/data/gallery.ts names its 42 photographs):
 * every name in such a list is checked. A path built at runtime from anything else cannot be
 * checked here; the report says how many of those were seen.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = join(ROOT, "public");
const SRC = join(ROOT, "src");
const WARN_ONLY = process.argv.includes("--warn");

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".css"]);
const ASSET_PATTERN = /\.(?:jpe?g|png|webp|avif|gif|svg|ico|woff2?|ttf|otf|mp4|webm|mov|webmanifest)$/i;
/** Literal root-relative asset path in quotes: "/cards/x.jpg" or '/fonts/x.woff2'. */
const QUOTED = /["'`](\/[A-Za-z0-9_][A-Za-z0-9_./-]*\.[A-Za-z0-9]+)["'`]/g;
/** url(/path) without quotes, as some CSS is written. */
const BARE_URL = /url\(\s*(\/[A-Za-z0-9_][A-Za-z0-9_./-]*\.[A-Za-z0-9]+)\s*\)/g;
/** `const realImages = ['a.jpg', 'b.jpg']`: a list of strings declared in a source file. */
const STRING_ARRAY = /\bconst\s+(\w+)\s*(?::[^=\n]+)?=\s*\[([^\]]*)\]/g;
const BARE_FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:jpe?g|png|webp|avif|gif|svg|ico|woff2?|mp4|webm|mov)$/i;
/** `/prefix/${...}suffix` in a template literal: the pieces around one interpolation. */
const PREFIXED_TEMPLATE = /`(\/[A-Za-z0-9_./-]*)\$\{([^}]*)\}([^`$]*)`/g;
/** A root-relative asset-looking path inside a template literal, e.g. `/hero/${name}.webp`. */
const TEMPLATED = /`[^`]*\/[A-Za-z0-9_./-]*\$\{[^`]*\.(?:jpe?g|png|webp|avif|gif|svg|ico|woff2?|mp4|webm|mov)[^`]*`/g;

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name))) yield full;
  }
}

/**
 * Paths named by `/prefix/${list[n]}` templates whose list is a string array of bare file names in the
 * same file. Which indexes are used is not tracked: every name in the list is treated as referenced.
 */
function* arrayFedPaths(text) {
  const lists = new Map();
  for (const match of text.matchAll(STRING_ARRAY)) {
    const names = [...match[2].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
    if (names.length > 0 && names.every((name) => BARE_FILE_NAME.test(name))) lists.set(match[1], names);
  }
  if (lists.size === 0) return;
  for (const match of text.matchAll(PREFIXED_TEMPLATE)) {
    for (const [listName, names] of lists) {
      if (!new RegExp(`\\b${listName}\\b`).test(match[2])) continue;
      for (const name of names) yield `${match[1]}${name}${match[3]}`;
    }
  }
}

const references = new Map();
let templated = 0;

for (const file of walk(SRC)) {
  const text = readFileSync(file, "utf8");
  const from = relative(ROOT, file);
  const addReference = (path) => {
    if (!ASSET_PATTERN.test(path)) return;
    const list = references.get(path) ?? [];
    if (!list.includes(from)) list.push(from);
    references.set(path, list);
  };
  for (const pattern of [QUOTED, BARE_URL]) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) addReference(match[1]);
  }
  for (const path of arrayFedPaths(text)) addReference(path);
  templated += (text.match(TEMPLATED) ?? []).length;
}

const present = [];
const missing = [];
for (const [path, sources] of [...references].sort(([a], [b]) => a.localeCompare(b))) {
  const target = join(PUBLIC, path.slice(1));
  (existsSync(target) && statSync(target).isFile() ? present : missing).push({ path, sources });
}

console.log(`Static assets referenced from src/: ${references.size} (${present.length} present, ${missing.length} missing)`);
if (templated > 0) console.log(`Runtime-built asset paths seen (not checkable here): ${templated}`);

if (missing.length === 0) {
  console.log("Every literal static asset reference resolves in public/.");
  process.exit(0);
}

console.log("\nMissing from public/:");
for (const { path, sources } of missing) {
  console.log(`  ${path}  ←  ${sources.slice(0, 2).join(", ")}${sources.length > 2 ? ` (+${sources.length - 2} more)` : ""}`);
}
const missingFonts = missing.filter(({ path }) => path.startsWith("/fonts/"));
console.log(
  missingFonts.length > 0
    ? "\nCopy these from the design bundle. Fonts are load-bearing: without them every page renders in a system fallback — `npm run fonts` restores the three brand families."
    : "\nCopy these from the design bundle (artwork and imagery; the fonts come from `npm run fonts`, the icon set from the checked-in files).",
);

if (WARN_ONLY) {
  console.log("--warn given: exiting 0.");
  process.exit(0);
}
process.exit(1);
