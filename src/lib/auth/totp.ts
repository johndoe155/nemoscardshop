import "server-only";
import { Secret, TOTP } from "otpauth";
import { env, isProduction, requireKeys } from "@/lib/env";

/**
 * TOTP (RFC 6238) second factor for admin sign-in. Secrets are generated here, shown to the admin
 * once as a base32 key + otpauth:// URI, and stored AES-256-GCM encrypted — a database dump alone
 * never yields usable second factors.
 *
 * ── Key separation (why this is no longer derived from SESSION_SECRET) ───────────────────────────
 * The encryption key used to be HKDF(SESSION_SECRET). Rotating SESSION_SECRET is a normal, sensible
 * operation (staff turnover, a leaked env, scheduled hygiene) — but because the same secret both
 * signed sessions and encrypted second factors, a rotation simultaneously signed everyone out AND
 * made every stored TOTP secret undecryptable. Every admin was then permanently locked out: the
 * account required a code it could no longer verify, and nothing in the UI could reset it.
 *
 * Now:
 *   • cookies are signed with SESSION_SECRET,
 *   • TOTP secrets are encrypted with TOTP_ENCRYPTION_KEY (independent),
 *   • ciphertexts carry a key VERSION (`v2.<version>.<iv>.<ct>`) so a rotation can run with the new
 *     key while still decrypting with `TOTP_ENCRYPTION_KEY_PREVIOUS`,
 *   • `needsReencryption()` tells the sign-in path to lazily re-encrypt with the current key, and
 *     an owner can reset a colleague's 2FA from the admin UI as a last resort.
 *
 * Backwards compatibility: `v1.` ciphertexts (encrypted under SESSION_SECRET) are still readable.
 * They are reported by `needsReencryption()` so they migrate themselves on the next sign-in.
 */

const ISSUER = "Nemo's Card Shop";
const PERIOD = 30;
const DIGITS = 6;

/** Current key version. Bump only together with a `TOTP_ENCRYPTION_KEY` rotation. */
export const TOTP_KEY_VERSION = "2";

export function generateTotpSecret(): { base32: string } {
  return { base32: new Secret({ size: 20 }).base32 };
}

export function totpUri(email: string, base32Secret: string): string {
  const label = encodeURIComponent(ISSUER);
  const account = encodeURIComponent(email.toLowerCase());
  return `otpauth://totp/${label}:${account}?secret=${base32Secret}&issuer=${label}&algorithm=SHA1&digits=${DIGITS}&period=${PERIOD}`;
}

export interface TotpVerification {
  valid: boolean;
  /**
   * The 30-second time step the code belongs to (`floor(now / period) + delta`), or null when the
   * code did not match. The caller spends this step in `admin_totp_used` so the same code cannot be
   * presented twice — see `claimAdminTotpStep`.
   */
  timeStep: number | null;
}

/**
 * Checks `code` against the current (±1) 30-second window.
 *
 * A bare true/false used to be the whole answer, which left TOTP replayable: a code stays valid for
 * its step plus the ±1 window, so a code seen in a phishing page, a shoulder-surf, a proxy log or a
 * replayed request body could be used again seconds later to mint a full admin session. The matched
 * step is returned so the caller can record it as spent.
 */
export function verifyTotpCode(base32Secret: string, code: string, window = 1): TotpVerification {
  try {
    const totp = new TOTP({ secret: Secret.fromBase32(base32Secret), algorithm: "SHA1", digits: DIGITS, period: PERIOD });
    const now = Date.now();
    // otpauth returns the DELTA from the current counter (or null), not the counter itself.
    const delta = totp.validate({ token: code, window, timestamp: now });
    if (delta === null) return { valid: false, timeStep: null };
    return { valid: true, timeStep: Math.floor(now / 1000 / PERIOD) + delta };
  } catch {
    return { valid: false, timeStep: null };
  }
}

/* ── Encryption at rest ─────────────────────────────────────────────────────── */

const HKDF_SALT = new TextEncoder().encode("nemoscardshop/totp-at-rest");
const HKDF_INFO = new TextEncoder().encode("aes-256-gcm");

function totpKeyMaterial(): string {
  const { TOTP_ENCRYPTION_KEY, SESSION_SECRET } = env();
  if (TOTP_ENCRYPTION_KEY) return TOTP_ENCRYPTION_KEY;
  // Production must not fall back to the session key: that is the exact coupling this fixes.
  if (isProduction()) {
    requireKeys("Two-factor encryption", "TOTP_ENCRYPTION_KEY");
  }
  // Development convenience only: derive from SESSION_SECRET so `npm run dev` works out of the box.
  if (SESSION_SECRET) return SESSION_SECRET;
  requireKeys("Two-factor encryption", "TOTP_ENCRYPTION_KEY");
  throw new Error("unreachable");
}

async function deriveKey(material: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(material), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: HKDF_INFO }, base, 256);
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

const b64u = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...Array.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/**
 * `v2.<keyVersion>.<iv>.<ciphertext>`
 *
 * `v2` marks "encrypted with the dedicated TOTP key"; `keyVersion` is the rotation slot. `v1`
 * (legacy, `v1.<iv>.<ct>`, encrypted with SESSION_SECRET) is still accepted by `decryptTotpSecret`
 * so shipping this change does not sign the owner out of their own shop.
 */
export async function encryptTotpSecret(plain: string): Promise<string> {
  const key = await deriveKey(totpKeyMaterial());
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
  return `v2.${TOTP_KEY_VERSION}.${b64u(iv)}.${b64u(ct)}`;
}

/** Returns the plaintext secret, or null when the payload cannot be decrypted with any key we hold. */
export async function decryptTotpSecret(payload: string): Promise<string | null> {
  const parts = payload.split(".");

  // Legacy v1: SESSION_SECRET–derived.
  if (parts.length === 3 && parts[0] === "v1") {
    const { SESSION_SECRET } = env();
    if (!SESSION_SECRET) return null;
    return decryptWith(SESSION_SECRET, parts[1], parts[2]);
  }

  if (parts.length !== 4 || parts[0] !== "v2") return null;
  const [, version, iv, ct] = parts;

  // Try the current key, then the previous one (mid-rotation).
  const current = await decryptWith(totpKeyMaterial(), iv, ct);
  if (current !== null) return current;

  const previous = env().TOTP_ENCRYPTION_KEY_PREVIOUS;
  if (previous) return decryptWith(previous, iv, ct);

  console.error(`[auth] TOTP secret (key v${version}) could not be decrypted with the current key.`);
  return null;
}

async function decryptWith(material: string, iv: string, ct: string): Promise<string | null> {
  try {
    const key = await deriveKey(material);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, key, unb64u(ct));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

/**
 * True when the stored ciphertext was written with a different key/version than the one we now use.
 *
 * The sign-in path calls this after a successful verification and re-encrypts transparently, so a
 * rotation completes itself the next time each admin signs in — no bulk migration script, no
 * lockout window, no "ask the owner to reset everyone's 2FA".
 */
export function needsReencryption(payload: string | null): boolean {
  if (!payload) return false;
  const parts = payload.split(".");
  if (parts[0] !== "v2") return true; // legacy v1 or unknown → migrate
  if (parts.length !== 4) return true;
  if (parts[1] !== TOTP_KEY_VERSION) return true;
  // Same version but the current key may differ from the one used (key rotated in place) — the
  // decrypt attempt during sign-in is the real test; a mismatch there triggers a re-encrypt too.
  return !env().TOTP_ENCRYPTION_KEY ? true : false;
}

/** Whether the deployment can actually encrypt/decrypt secrets (used by the settings screen). */
export function totpEncryptionReady(): boolean {
  return Boolean(env().TOTP_ENCRYPTION_KEY || (!isProduction() && env().SESSION_SECRET));
}
