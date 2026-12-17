import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The three brand typefaces (F-01).
 *
 * The site has no `next/font` and no CDN: `globals.css` declares the faces with `url('/fonts/…')`
 * and `layout.tsx` preloads three of them, so a missing file does not fail the build — every page
 * just renders in Arial. These tests make the files a build-time contract: they exist, they are
 * real variable WOFF2s, the weights the CSS asks for are inside the file's axis, the preloads point
 * at files that exist, and the files are reproducible from pinned packages.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const css = readFileSync(join(root, "src/app/globals.css"), "utf8");
const layout = readFileSync(join(root, "src/app/layout.tsx"), "utf8");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { devDependencies?: Record<string, string>; scripts?: Record<string, string> };

interface Face {
  family: string;
  weight: string;
  format: string;
  url: string;
}

const faces: Face[] = [...css.matchAll(/@font-face\s*{([^}]*)}/g)]
  .map((match) => match[1])
  .filter((block) => block.includes("url('/fonts/"))
  .map((block) => ({
    family: /font-family:\s*'([^']+)'/.exec(block)?.[1] ?? "",
    weight: /font-weight:\s*([\d ]+);/.exec(block)?.[1]?.trim() ?? "",
    format: /format\('([^']+)'\)/.exec(block)?.[1] ?? "",
    url: /url\('([^']+)'\)/.exec(block)?.[1] ?? "",
  }));

const publicPath = (url: string) => join(root, "public", url.replace(/^\//, ""));

/** Table tags in the WOFF2 table directory (the directory stores known tags as a 6-bit index). */
const KNOWN_TAGS = ["cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill"];

function tableTags(bytes: Buffer): string[] {
  expect(bytes.subarray(0, 4).toString("latin1")).toBe("wOF2");
  const numTables = bytes.readUInt16BE(12);
  let offset = 48; // the WOFF2 header is 48 bytes; the table directory follows
  const base128 = () => {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const byte = bytes[offset++];
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
    throw new Error("malformed UIntBase128");
  };
  const tags: string[] = [];
  for (let table = 0; table < numTables; table++) {
    const flags = bytes[offset++];
    const index = flags & 0x3f;
    const transform = flags >> 6;
    let tag: string;
    if (index === 63) {
      tag = bytes.subarray(offset, offset + 4).toString("latin1");
      offset += 4;
    } else {
      tag = KNOWN_TAGS[index];
    }
    base128(); // origLength
    // glyf/loca (transform 0) and hmtx (transform 1) carry a second length when transformed.
    if ((tag === "glyf" || tag === "loca") && transform === 0) base128();
    else if (tag === "hmtx" && transform === 1) base128();
    tags.push(tag);
  }
  return tags;
}
const preloads = [...layout.matchAll(/<link rel="preload" href="(\/fonts\/[^"]+)"/g)].map((m) => m[1]);

describe("font faces declared in globals.css", () => {
  it("declares the three brand families as variable fonts", () => {
    expect([...new Set(faces.map((f) => f.family))].sort()).toEqual(["Manrope", "Mona Sans", "Syne"]);
    for (const face of faces) {
      expect(face.format, face.url).toBe("woff2-variations");
      // A weight RANGE (two numbers) is what makes the file a variable font; a single weight would
      // mean the browser synthesises every other weight.
      const range = face.weight.split(/\s+/).map(Number);
      expect(range, face.url).toHaveLength(2);
      expect(range[1], face.url).toBeGreaterThan(range[0]);
    }
  });

  it("names only files that exist, are WOFF2, and carry a variation axis", () => {
    expect(faces.length).toBeGreaterThanOrEqual(3);
    for (const face of faces) {
      const file = publicPath(face.url);
      expect(existsSync(file), `${face.url} is missing — run \`npm run fonts\``).toBe(true);
      const bytes = readFileSync(file);
      expect(statSync(file).size, face.url).toBeGreaterThan(5_000);
      const tags = tableTags(bytes);
      // `fvar` holds the variation axes: its presence proves the file is the variable build and not
      // a static instance (which the browser would have to fake-bold for every other weight).
      expect(tags, face.url).toContain("fvar");
      expect(tags, face.url).toContain("name");
    }
  });

  it("covers the weights the design uses", () => {
    const range = (family: string) => {
      const weights = faces.filter((f) => f.family === family).flatMap((f) => f.weight.split(/\s+/).map(Number));
      return [Math.min(...weights), Math.max(...weights)];
    };
    expect(range("Manrope")).toEqual([200, 800]);
    expect(range("Mona Sans")).toEqual([200, 900]);
    expect(range("Syne")).toEqual([400, 800]);
  });
});

describe("preloads in layout.tsx", () => {
  it("preload the latin file of each family — and nothing else", () => {
    expect(preloads.sort()).toEqual(["/fonts/manrope/manrope-latin-wght-normal.woff2", "/fonts/mona-sans/mona-sans-latin-wght-normal.woff2", "/fonts/syne/syne-latin-wght-normal.woff2"]);
    for (const href of preloads) {
      expect(existsSync(publicPath(href)), href).toBe(true);
      expect(faces.some((f) => f.url === href), `${href} is preloaded but not declared`).toBe(true);
    }
  });
});

describe("the files are reproducible, not vendored by hand", () => {
  it("pins the three @fontsource-variable packages exactly", () => {
    for (const name of ["@fontsource-variable/manrope", "@fontsource-variable/mona-sans", "@fontsource-variable/syne"]) {
      expect(pkg.devDependencies?.[name], name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it("runs the copy step before every build and every test run", () => {
    for (const script of ["prebuild", "pretest"]) {
      expect(pkg.scripts?.[script], script).toContain("scripts/copy-fonts.mjs --strict");
    }
    // postinstall must not fail an install that has no dev dependencies.
    expect(pkg.scripts?.postinstall).toContain("scripts/copy-fonts.mjs");
    expect(pkg.scripts?.postinstall).not.toContain("--strict");
  });

  it("ships the SIL OFL licence next to each family", () => {
    for (const family of ["manrope", "mona-sans", "syne"]) {
      const licence = join(root, "public", "fonts", family, "LICENSE.txt");
      expect(existsSync(licence), `${family} licence`).toBe(true);
      expect(readFileSync(licence, "utf8")).toMatch(/SIL OPEN FONT LICENSE/i);
    }
  });
});
