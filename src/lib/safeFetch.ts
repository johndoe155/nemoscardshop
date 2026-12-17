import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";

/**
 * Fetches an image from a customer-supplied URL (NFT metadata → media URL) with SSRF protections:
 *
 *   • https only, no credentials in the URL;
 *   • every hop (including redirects) must resolve to a public unicast address — never loopback,
 *     private, link-local, CGNAT, multicast, reserved, or any IPv6 form that EMBEDS one of those
 *     (`::ffff:7f00:1`, NAT64 `64:ff9b::/96`, 6to4 `2002:7f00:1::`, Teredo, …);
 *   • the connection is made to the address we validated (custom `lookup` on an https request), so
 *     there is no DNS-rebinding window between the check and the actual fetch — previously we
 *     resolved the hostname with `dns.lookup()` and then handed the *hostname* to fetch(), which
 *     resolved it a second time and could return a different (internal) address;
 *   • content type must be an image we can slab (and the magic bytes must agree);
 *   • hard size cap enforced while streaming, hard timeout.
 */

export const MAX_ARTWORK_BYTES = 10 * 1024 * 1024;

export interface FetchedImage {
  bytes: Uint8Array;
  contentType: string;
  ext: "png" | "jpg" | "webp" | "gif" | "avif";
}

export class UnsafeImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeImageError";
  }
}

const IMAGE_TYPES: Record<string, FetchedImage["ext"]> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

/* ── IPv4 ──────────────────────────────────────────────────────────────────── */

function isPrivateIPv4(addr: string): boolean {
  const p = addr.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  if (a === 0 || a === 10 || a === 127) return true; // this-network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments 192.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // private
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast
  if (a >= 224) return true; // multicast (224/4) + reserved (240/4) + broadcast
  return false;
}

/* ── IPv6 ──────────────────────────────────────────────────────────────────── */

/**
 * Expands any valid IPv6 literal (including `::`-compressed and dotted-quad tails) into eight
 * 16-bit groups. Returns null when the string is not a valid IPv6 address.
 */
export function expandIPv6(input: string): number[] | null {
  let value = input.toLowerCase().trim();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  // Strip a zone id (`fe80::1%eth0`) — it changes nothing about the address class.
  const zone = value.indexOf("%");
  if (zone >= 0) value = value.slice(0, zone);
  if (value.indexOf(":") < 0) return null;

  // Embedded IPv4 tail (`::ffff:127.0.0.1`) → two hex groups.
  const dotted = value.match(/^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) {
    const octets = dotted[2].split(".").map(Number);
    if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255) || octets.length !== 4) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    value = `${dotted[1]}${hi}:${lo}`;
  }

  const halves = value.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const total = head.length + tail.length;
  if (halves.length === 2) {
    if (total > 7) return null;
    const fill = new Array(8 - total).fill("0");
    return [...head, ...fill, ...tail].map((g) => parseGroup(g));
  }
  if (total !== 8) return null;
  return head.map((g) => parseGroup(g));
}

function parseGroup(group: string): number {
  if (!/^[0-9a-f]{1,4}$/.test(group)) return Number.NaN;
  return Number.parseInt(group, 16);
}

function groupsToIPv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isPrivateIPv6(addr: string): boolean {
  const g = expandIPv6(addr);
  if (!g || g.some((n) => Number.isNaN(n))) return true; // unparseable → treat as unsafe
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g;

  // Unspecified / loopback
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true;

  // IPv4-mapped ::ffff:a.b.c.d AND the hex forms ::ffff:7f00:1 (this is what the old code missed)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPrivateIPv4(groupsToIPv4(g6, g7));
  }
  // IPv4-compatible (deprecated) ::a.b.c.d — ::/96 with a non-zero tail
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && (g6 !== 0 || g7 > 1)) {
    return isPrivateIPv4(groupsToIPv4(g6, g7));
  }
  // NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (g0 === 0x64 && g1 === 0xff9b) {
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateIPv4(groupsToIPv4(g6, g7));
    return true; // any other NAT64 prefix is not a destination we should reach
  }
  // 6to4 2002::/16 embeds an IPv4 address in groups 1-2
  if (g0 === 0x2002) return isPrivateIPv4(groupsToIPv4(g1, g2));
  // Teredo 2001:0000::/32 embeds the client IPv4 (obfuscated) — never a public image host
  if (g0 === 0x2001 && g1 === 0x0000) return true;
  // IPv4-translated 64:ff9b::ffff:0:0/96 handled above; discard-only 100::/64
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  // Link-local fe80::/10, unique-local fc00::/7, site-local fec0::/10
  if ((g0 & 0xffc0) === 0xfe80) return true;
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) return true;
  // Documentation 2001:db8::/32
  if (g0 === 0x2001 && g1 === 0x0db8) return true;
  return false;
}

export function isPublicAddress(addr: string): boolean {
  const kind = isIP(addr);
  if (kind === 4) return !isPrivateIPv4(addr);
  if (kind === 6) return !isPrivateIPv6(addr);
  return false;
}

/** Validates a hostname's DNS records. Throws when ANY record points somewhere non-public. */
async function assertPublicHost(hostname: string): Promise<string[]> {
  const literal = isIP(hostname);
  if (literal) {
    if (!isPublicAddress(hostname)) throw new UnsafeImageError("Host resolves to a non-public address");
    return [hostname];
  }
  let records: { address: string; family: number }[];
  try {
    records = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new UnsafeImageError("Host could not be resolved");
  }
  if (records.length === 0 || records.some((r) => !isPublicAddress(r.address))) {
    throw new UnsafeImageError("Host resolves to a non-public address");
  }
  return records.map((r) => r.address);
}

/* ── Streaming fetch pinned to vetted addresses ────────────────────────────── */

interface RawResponse extends IncomingMessage {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
}

/**
 * One HTTPS GET where the socket is opened to an address we already validated.
 *
 * `lookup` is invoked by Node's agent for the actual connection; returning only the vetted address
 * closes the rebinding window (the resolver cannot answer differently the second time, because it
 * is never asked a second time).
 */
function getPinned(url: URL, addresses: string[], signal: AbortSignal): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        servername: isIP(url.hostname) ? undefined : url.hostname,
        headers: {
          accept: "image/png,image/jpeg,image/webp,image/gif,image/avif",
          "user-agent": "nemoscardshop-artwork-fetch/1.0",
          host: url.host,
        },
        // Pin every connection to an address that passed isPublicAddress().
        lookup: (_hostname, _options, callback) => {
          const [first] = addresses;
          if (!first) {
            callback(new UnsafeImageError("Host has no vetted address"), "", 4);
            return;
          }
          callback(null, first, isIP(first) === 6 ? 6 : 4);
        },
        signal,
      },
      (res) => resolve(res as RawResponse)
    );
    req.on("error", reject);
    req.setTimeout(15_000, () => {
      req.destroy(new UnsafeImageError("Image host timed out"));
    });
    req.end();
  });
}

function header(res: RawResponse, name: string): string | null {
  const value = res.headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function sniff(bytes: Uint8Array): FetchedImage["ext"] | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "gif";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "webp";
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 && bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69 && bytes[11] === 0x66) return "avif";
  return null;
}

async function readBody(res: RawResponse, maxBytes: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  return new Promise((resolve, reject) => {
    res.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        res.destroy();
        reject(new UnsafeImageError("Image is larger than 10 MB"));
        return;
      }
      chunks.push(new Uint8Array(chunk));
    });
    res.on("end", () => {
      const out = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
      }
      resolve(out);
    });
    res.on("error", (err) => reject(new UnsafeImageError(`Could not fetch image (${err.message})`)));
  });
}

export async function fetchImageBytes(rawUrl: string, maxBytes = MAX_ARTWORK_BYTES): Promise<FetchedImage> {
  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    throw new UnsafeImageError("Malformed image URL");
  }

  for (let hop = 0; hop < 4; hop++) {
    if (current.protocol !== "https:") throw new UnsafeImageError("Only https image URLs are allowed");
    if (current.username || current.password) throw new UnsafeImageError("Credentials in URL are not allowed");

    const addresses = await assertPublicHost(current.hostname.replace(/^\[|\]$/g, ""));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);

    let res: RawResponse;
    try {
      res = await getPinned(current, addresses, controller.signal);
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof UnsafeImageError) throw err;
      throw new UnsafeImageError(`Could not fetch image (${(err as Error).message})`);
    }

    const status = res.statusCode ?? 0;

    if (status >= 300 && status < 400) {
      const location = header(res, "location");
      res.resume();
      clearTimeout(timer);
      if (!location) throw new UnsafeImageError("Redirect without location");
      current = new URL(location, current);
      continue;
    }

    try {
      if (status < 200 || status >= 300) throw new UnsafeImageError(`Image host returned ${status}`);
      const declared = (header(res, "content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!(declared in IMAGE_TYPES)) throw new UnsafeImageError(`Unsupported image type "${declared || "unknown"}"`);
      const declaredLength = Number(header(res, "content-length") ?? "0");
      if (declaredLength > maxBytes) throw new UnsafeImageError("Image is larger than 10 MB");

      const bytes = await readBody(res, maxBytes);
      return finalize(bytes, declared);
    } finally {
      clearTimeout(timer);
      res.resume();
    }
  }
  throw new UnsafeImageError("Too many redirects");
}

function finalize(bytes: Uint8Array, declared: string): FetchedImage {
  const actual = sniff(bytes);
  if (!actual) throw new UnsafeImageError("File is not a recognised image");
  if (declared in IMAGE_TYPES && IMAGE_TYPES[declared] !== actual) {
    throw new UnsafeImageError(`File content (${actual}) does not match its declared type (${declared})`);
  }
  const contentType = contentTypeForExt(actual) || declared;
  return { bytes, contentType, ext: actual };
}

/** Same sniffing for direct uploads (multipart), where the client declares the type. */
export function detectImageType(bytes: Uint8Array, declaredType: string): FetchedImage["ext"] {
  const declared = declaredType.split(";")[0].trim().toLowerCase();
  const actual = sniff(bytes);
  if (!actual) throw new UnsafeImageError("File is not a recognised image (PNG, JPG, WEBP, GIF or AVIF)");
  if (declared in IMAGE_TYPES && IMAGE_TYPES[declared] !== actual) {
    throw new UnsafeImageError(`File content (${actual}) does not match its declared type (${declared})`);
  }
  return actual;
}

export function contentTypeForExt(ext: FetchedImage["ext"]): string {
  return Object.entries(IMAGE_TYPES).find(([, e]) => e === ext)?.[0] ?? "application/octet-stream";
}
