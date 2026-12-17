import "server-only";
import { env, isProduction } from "@/lib/env";

/**
 * Sealed secrets for values that have to survive in the database but must not be readable there.
 *
 * The motivating case is the admin magic link: `email_outbox` keeps the full body of every
 * transactional email for retries and for the admin messages screen, so a live 15-minute sign-in URL
 * sat in plain text in `html`/`text_body`. Anyone who could read that table — a support tool, a
 * backup, a leaked service-role key, a DSAR export — could sign in as an owner.
 *
 * So the body is stored with a placeholder (`{{secret}}`) and the URL is sealed here. The plaintext
 * only exists in memory during delivery, and the sealed value is cleared the moment the message is
 * sent or given up on.
 *
 * AES-256-GCM, key derived with HKDF from `SESSION_SECRET` with its own salt — the same construction
 * as `src/lib/auth/totp.ts`, but a different derivation path, so the two never share key material.
 */
const HKDF_SALT = new TextEncoder().encode("nemoscardshop/outbox-secret");
const HKDF_INFO = new TextEncoder().encode("aes-256-gcm");
/** Bump together with a key rotation so old ciphertexts are identifiable. */
export const SECRET_BOX_VERSION = "1";

/** The token that stands in for the secret inside stored email bodies. */
export const SECRET_PLACEHOLDER = "{{secret}}";

function keyMaterial(): string {
  const { SESSION_SECRET } = env();
  // Production must never seal with a guessable key: it would turn the placeholder into a false
  // sense of safety.
  if (!SESSION_SECRET && isProduction()) {
    throw new Error("SESSION_SECRET is required to seal email secrets in production");
  }
  return SESSION_SECRET ?? "nemoscardshop-dev-outbox-secret";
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

/** Returns `s1.<version>.<iv>.<ciphertext>`. */
export async function sealSecret(plain: string): Promise<string> {
  const key = await deriveKey(keyMaterial());
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
  return `s1.${SECRET_BOX_VERSION}.${b64u(iv)}.${b64u(ct)}`;
}

/** Returns the plaintext, or null when it cannot be read (wrong key, tampered, malformed). */
export async function openSecret(sealed: string | null | undefined): Promise<string | null> {
  if (!sealed) return null;
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== "s1") return null;
  try {
    const key = await deriveKey(keyMaterial());
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(parts[2]) }, key, unb64u(parts[3]));
    return new TextDecoder().decode(pt);
  } catch {
    console.error("[secretBox] a sealed value could not be opened with the current key.");
    return null;
  }
}
