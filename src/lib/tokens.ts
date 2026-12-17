/**
 * Identifiers and one-way hashes. Pure functions over the Web Crypto API so they run identically
 * in Node (route handlers) and in tests.
 */

const ORDER_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32: no I / L / O / U

/**
 * Non-guessable order number: `NMO-` + 6 random base32 characters (~1 billion combinations,
 * 30 bits of entropy). Sequential integers would let anyone enumerate other customers' orders
 * once they know an email address; this does not. Uniqueness is enforced by the database
 * constraint and retried by the caller on collision.
 */
export function generateOrderNumber(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "NMO-";
  for (const b of bytes) out += ORDER_ALPHABET[b % 32];
  return out;
}

/** URL-safe random token, `bytes` bytes of entropy rendered as hex. */
export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Keyed hash (HMAC-SHA256) for values we want to keep for abuse prevention but never read back —
 * IPs in audit rows, consent records and login tokens. Keyed with SESSION_SECRET so the hashes
 * cannot be reversed with a rainbow table if the database leaks.
 */
export async function hmacHex(secret: string, input: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(input));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string comparison (prevents timing side-channels on tokens). */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
