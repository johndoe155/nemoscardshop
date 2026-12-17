#!/usr/bin/env node
/**
 * Renders the email brand text to PNGs with the site's own font files, in headless Chrome, so it is
 * pixel-true to the site. Run `npm run email:images`, then commit public/email/ and art.generated.ts.
 * Re-run after changing a heading, button or label. No npm dependencies (needs Node 22 + Chrome).
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const chrome = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env["PROGRAMFILES(X86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
].find((p) => p && existsSync(p));
if (!chrome) throw new Error("Chrome not found. Set CHROME_PATH to a Chrome, Chromium or Edge executable.");

const face = (name, file) =>
  `@font-face{font-family:'${name}';font-weight:200 900;src:url(data:font/woff2;base64,${readFileSync(join("public/fonts", file)).toString("base64")})}`;
const FACES =
  face("Manrope", "manrope/manrope-latin-wght-normal.woff2") +
  face("Mona Sans", "mona-sans/mona-sans-latin-wght-normal.woff2") +
  face("Syne", "syne/syne-latin-wght-normal.woff2");

/* Keep colours and sizes in step with templates.ts. */
const micro = { font: "500 10px 'Mona Sans'", height: 14 };
const STYLES = {
  head: { font: "800 28px 'Syne'", height: 30, spacing: "-0.02em", color: "#F5F3EF", bg: "#111111" },
  brand: { ...micro, spacing: "0.3em", color: "#FF4D00", bg: "#111111" },
  row: { ...micro, spacing: "0.16em", color: "rgba(245,243,239,0.4)", bg: "#111111" },
  rowAlt: { ...micro, spacing: "0.16em", color: "rgba(245,243,239,0.4)", bg: "#1A1A1A" },
  cta: { font: "600 12px 'Manrope'", height: 16, spacing: "0.14em", color: "#FFFFFF", bg: "#FF4D00" },
};

/* Strings are read from the templates, so there is no second list to maintain. */
const source = readFileSync("src/lib/email/templates.ts", "utf8");
const find = (re) => [...source.matchAll(re)].map((m) => m[1]);
const rows = find(/\["([A-Z][^"]*)",/g);
const wanted = {
  head: find(/heading: "([^"]+)"/g),
  brand: ["NEMO'S CARD SHOP • TOUCH GRASS. TOUCH SLABS.", ...find(/label\("([^"]+)"\)/g)],
  row: rows,
  rowAlt: rows,
  cta: find(/label: "([^"']+)"/g),
};

/* Same splitting as chunks() in templates.ts. */
function chunks(style, text) {
  const words = text.split(" ");
  const tail = words.slice(-2).join(" ");
  if ((style === "head" || style === "cta") && words.length > 2 && tail.length <= 12) words.splice(-2, 2, tail);
  return words;
}

const profile = mkdtempSync(join(tmpdir(), "email-art-"));
const flags = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`];
flags.push("--disable-gpu", "--disable-dev-shm-usage", "--no-first-run");
if (process.getuid?.() === 0) flags.push("--no-sandbox", "--no-zygote");
const browser = spawn(chrome, flags);
let log = "";
let exited = null;
browser.on("exit", (code, signal) => (exited = signal ?? `code ${code}`));
const failure = (what) => new Error(`${what} (${chrome}${exited ? `, exited with ${exited}` : ""}). Chrome said:\n${log.slice(-3000)}`);
const endpoint = await new Promise((resolve, reject) => {
  browser.stderr.on("data", (d) => {
    const m = /DevTools listening on (ws:\S+)/.exec((log += d));
    if (m) resolve(m[1]);
  });
  browser.on("error", reject);
  browser.on("close", () => reject(failure("Chrome quit before it was ready")));
});
const ws = new WebSocket(endpoint);
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(failure("Timed out connecting to Chrome")), 30_000);
  ws.onopen = () => resolve(clearTimeout(timer));
  ws.onerror = ws.onclose = () => {
    clearTimeout(timer);
    // Give a crashing Chrome a moment to flush its error output.
    setTimeout(() => reject(failure("Could not connect to Chrome")), 1000);
  };
});
const pending = new Map();
let id = 0;
let sessionId;
ws.onmessage = ({ data }) => {
  const msg = JSON.parse(data);
  pending.get(msg.id)?.(msg);
};
ws.onclose = () => pending.forEach((done) => done({ error: { message: failure("Chrome disconnected").message } }));
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    pending.set(++id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

try {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  sessionId = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await send("Emulation.setDeviceMetricsOverride", { width: 600, height: 100, deviceScaleFactor: 3, mobile: false });
  const frameId = (await send("Page.getFrameTree")).frameTree.frame.id;

  rmSync("public/email", { recursive: true, force: true });
  mkdirSync("public/email", { recursive: true });
  const art = {};
  for (const [name, texts] of Object.entries(wanted)) {
    const s = STYLES[name];
    for (const word of new Set(texts.flatMap((t) => chunks(name, t)).map((w) => w.toUpperCase()))) {
      const safe = word.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      const css = `font:${s.font};line-height:${s.height}px;letter-spacing:${s.spacing};color:${s.color};white-space:pre;display:inline-block`;
      await send("Page.setDocumentContent", {
        frameId,
        html: `<style>${FACES}body{margin:0;background:${s.bg}}</style><span id="w" style="${css}">${safe}</span><br><span id="s" style="${css}"> </span>`,
      });
      const { result, exceptionDetails } = await send("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `document.fonts.load("${s.font}").then(async (f) => { if (!f.length) throw new Error("font did not load"); await document.fonts.ready; return [w, s].map((e) => e.getBoundingClientRect().width); })`,
      });
      if (exceptionDetails) throw new Error(`Could not load the font for "${word}"`);
      const [width, space] = result.value;
      const w = Math.ceil(width);
      const shot = await send("Page.captureScreenshot", { clip: { x: 0, y: 0, width: w, height: s.height, scale: 1 } });
      const png = Buffer.from(shot.data, "base64");
      /* Content hash in the name: mail providers cache images hard. */
      const file = `${name}-${createHash("sha256").update(png).digest("hex").slice(0, 10)}.png`;
      writeFileSync(join("public/email", file), png);
      art[`${name}|${word}`] = [file, w, s.height, Math.round(space)];
    }
  }
  writeFileSync(
    "src/lib/email/art.generated.ts",
    `/* Generated by scripts/email-images.mjs. Do not edit. */\nexport const EMAIL_ART: Record<string, [file: string, width: number, height: number, space: number]> = ${JSON.stringify(art, null, 2)};\n`
  );
  console.log(`email images: ${readdirSync("public/email").length} PNGs written to public/email/`);
} finally {
  const gone = new Promise((r) => (exited ? r() : browser.once("exit", r)));
  browser.kill();
  await gone;
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
