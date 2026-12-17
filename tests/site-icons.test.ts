import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SITE_MEDIA_MAP } from "@/lib/site/registry";

/**
 * The favicon / home-screen icon set is static: files in public/, linked from src/app/layout.tsx and
 * described by public/site.webmanifest. Nothing type-checks that those three agree (or that a file
 * was exported at the size its name promises), so this does.
 */

const root = (rel: string) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const pub = (name: string) => root(`public/${name}`);

/** Width x height from a PNG's IHDR chunk. */
function pngSize(buf: Buffer): [number, number] {
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

const PNGS: Record<string, number> = {
  "favicon-16x16.png": 16,
  "favicon-32x32.png": 32,
  "favicon-48x48.png": 48,
  "favicon-96x96.png": 96,
  "apple-touch-icon.png": 180,
  "icon-192.png": 192,
  "icon-512.png": 512,
  "icon-maskable-512.png": 512,
};

describe("site icon files", () => {
  it.each(Object.entries(PNGS))("%s is a square %i px PNG", (name, size) => {
    expect(existsSync(pub(name))).toBe(true);
    expect(pngSize(readFileSync(pub(name)))).toEqual([size, size]);
  });

  it("favicon.ico carries the 16, 32 and 48 px frames", () => {
    const ico = readFileSync(pub("favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0); // reserved
    expect(ico.readUInt16LE(2)).toBe(1); // type: icon
    const count = ico.readUInt16LE(4);
    const sizes = Array.from({ length: count }, (_, i) => ico.readUInt8(6 + i * 16)).sort((a, b) => a - b);
    expect(sizes).toEqual([16, 32, 48]);
  });

  it("favicon.svg exists and is an SVG", () => {
    expect(readFileSync(pub("favicon.svg"), "utf8")).toContain("<svg");
  });
});

describe("site.webmanifest", () => {
  const manifest = JSON.parse(readFileSync(pub("site.webmanifest"), "utf8")) as {
    theme_color: string;
    background_color: string;
    icons: { src: string; sizes: string; type: string; purpose: string }[];
  };

  it("only lists icons that exist, at the size it claims", () => {
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      expect(existsSync(pub(icon.src.replace(/^\//, ""))), icon.src).toBe(true);
      if (icon.type === "image/png") {
        const n = Number(icon.sizes.split("x")[0]);
        expect(pngSize(readFileSync(pub(icon.src.replace(/^\//, ""))))).toEqual([n, n]);
      }
    }
  });

  it("offers a maskable icon (Android crops these to a circle or squircle)", () => {
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);
  });

  it("uses the same colour as the layout's themeColor", () => {
    const layout = readFileSync(root("src/app/layout.tsx"), "utf8");
    const themeColor = /themeColor:\s*"(#[0-9a-fA-F]{6})"/.exec(layout)?.[1];
    expect(themeColor).toBeDefined();
    expect(manifest.theme_color).toBe(themeColor);
    expect(manifest.background_color).toBe(themeColor);
  });
});

describe("icon wiring", () => {
  const layout = readFileSync(root("src/app/layout.tsx"), "utf8");

  it("layout links the manifest and every icon file", () => {
    for (const href of [
      "/favicon.ico",
      "/favicon.svg",
      "/favicon-32x32.png",
      "/favicon-96x96.png",
      "/favicon-16x16.png",
      "/apple-touch-icon.png",
      "/site.webmanifest",
    ]) {
      expect(layout, href).toContain(`"${href}"`);
      expect(existsSync(pub(href.slice(1))), href).toBe(true);
    }
  });

  it("src/app has no icon files of its own (Next would add a second, conflicting set)", () => {
    const stray = readdirSync(root("src/app")).filter((f) => /^(favicon\.ico|icon\d*\.\w+|apple-icon\d*\.\w+)$/.test(f));
    expect(stray).toEqual([]);
  });

  it("the favicon is not an admin-editable media slot", () => {
    expect(SITE_MEDIA_MAP["/favicon.svg"]).toBeUndefined();
    expect(SITE_MEDIA_MAP["/logo-mark.svg"]).toBeUndefined();
  });
});

describe("the icon set is the checked-in artwork, never generated", () => {
  it("has no icon generator script and no package script or hook that runs one", () => {
    expect(existsSync(root("scripts/generate-icons.mjs"))).toBe(false);
    const pkg = JSON.parse(readFileSync(root("package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(Object.keys(pkg.scripts)).not.toContain("icons");
    for (const [name, cmd] of Object.entries(pkg.scripts)) {
      expect(cmd, `package.json script "${name}"`).not.toMatch(/generate-icons|icons?\.mjs/);
    }
  });

  // tests/site-icons.sha256 is in `sha256sum` format, so `sha256sum -c tests/site-icons.sha256`
  // (run from the project root) checks the same thing from a shell.
  const pins = readFileSync(root("tests/site-icons.sha256"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, file] = line.split(/\s+/);
      return [file, hash] as const;
    });

  it("pins every icon file", () => {
    expect(pins.map(([file]) => file).sort()).toEqual(
      [...Object.keys(PNGS), "favicon.ico", "favicon.svg", "site.webmanifest"].map((n) => `public/${n}`).sort(),
    );
  });

  it.each(pins)("%s is unchanged", (file, hash) => {
    expect(createHash("sha256").update(readFileSync(root(file))).digest("hex")).toBe(hash);
  });
});
