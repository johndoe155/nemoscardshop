import { beforeEach, describe, expect, it, vi } from "vitest";
import { Secret, TOTP } from "otpauth";
import { SignJWT } from "jose";

/**
 * Admin authentication primitives: the second factor, the signed session cookies, and the magic
 * link. None of these can be exercised through the UI in a test, and every one of them fails
 * silently — a TOTP check that always passes, a session token that survives a key change, a login
 * token stored in the clear all look like "sign-in works" until somebody attacks it.
 */

const mocks = vi.hoisted(() => {
  process.env.SESSION_SECRET = "admin-auth-test-session-secret-0123456789";
  process.env.TOTP_ENCRYPTION_KEY = "admin-auth-test-totp-key-current";
  process.env.TOTP_ENCRYPTION_KEY_PREVIOUS = "admin-auth-test-totp-key-previous";
  return {
    createLoginToken: vi.fn(),
    consumeLoginToken: vi.fn(),
    touchLogin: vi.fn(),
    sendMagicLink: vi.fn(),
  };
});

vi.mock("@/lib/db/admins", () => ({
  createLoginToken: mocks.createLoginToken,
  consumeLoginToken: mocks.consumeLoginToken,
  touchLogin: mocks.touchLogin,
}));
vi.mock("@/lib/email/send", () => ({ sendMagicLink: mocks.sendMagicLink }));

import {
  TOTP_KEY_VERSION,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  needsReencryption,
  totpEncryptionReady,
  totpUri,
  verifyTotpCode,
} from "@/lib/auth/totp";
import { signAdminSession, signPreAuthSession, verifyAdminSessionToken, verifyPreAuthSession, type AdminSession } from "@/lib/auth/sessionToken";
import { MAGIC_LINK_TTL_MINUTES, consumeMagicLink, hashIp, issueMagicLink } from "@/lib/auth/magicLink";
import { hmacHex, sha256Hex } from "@/lib/tokens";
import type { AdminRow } from "@/lib/db/database.types";

const PERIOD = 30_000;
const SESSION_SECRET = process.env.SESSION_SECRET as string;
const TOTP_KEY = process.env.TOTP_ENCRYPTION_KEY as string;
const TOTP_KEY_PREVIOUS = process.env.TOTP_ENCRYPTION_KEY_PREVIOUS as string;

function codeAt(base32: string, timestamp: number): string {
  return new TOTP({ secret: Secret.fromBase32(base32), algorithm: "SHA1", digits: 6, period: 30 }).generate({ timestamp });
}

/** The construction `totp.ts` uses, so a test can seal a payload under a key the module does not hold. */
async function sealWith(material: string, plain: string, version: "v1" | "v2"): Promise<string> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(material), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("nemoscardshop/totp-at-rest"), info: new TextEncoder().encode("aes-256-gcm") },
    base,
    256
  );
  const key = await crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
  const b64 = (buf: ArrayBuffer | Uint8Array) =>
    btoa(String.fromCharCode(...Array.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf))))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  return version === "v1" ? `v1.${b64(iv)}.${b64(ct)}` : `v2.${TOTP_KEY_VERSION}.${b64(iv)}.${b64(ct)}`;
}

describe("TOTP verification", () => {
  const secret = generateTotpSecret().base32;
  const now = Date.now();
  const step = Math.floor(now / PERIOD);

  it("generates a 160-bit base32 secret", () => {
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(generateTotpSecret().base32).not.toBe(secret);
  });

  it("accepts the current code and reports the time step it belongs to", () => {
    expect(verifyTotpCode(secret, codeAt(secret, now))).toEqual({ valid: true, timeStep: step });
  });

  it("accepts the neighbouring steps (±1) and reports WHICH step matched", () => {
    // The matched step is what the caller spends in `admin_totp_used`, so a code from the previous
    // window must not be recorded as the current one.
    expect(verifyTotpCode(secret, codeAt(secret, now - PERIOD))).toEqual({ valid: true, timeStep: step - 1 });
    expect(verifyTotpCode(secret, codeAt(secret, now + PERIOD))).toEqual({ valid: true, timeStep: step + 1 });
  });

  it("rejects codes outside the window and anything that is not a live code", () => {
    for (const code of [codeAt(secret, now - 2 * PERIOD), codeAt(secret, now + 2 * PERIOD), "000000", "12345", "1234567", "abcdef", ""]) {
      expect(verifyTotpCode(secret, code), code).toEqual({ valid: false, timeStep: null });
    }
  });

  it("rejects a code generated from a different secret", () => {
    const other = generateTotpSecret().base32;
    expect(verifyTotpCode(secret, codeAt(other, now)).valid).toBe(false);
  });

  it("treats an unreadable secret as a failed verification instead of throwing", () => {
    expect(verifyTotpCode("not base32 !!", "123456")).toEqual({ valid: false, timeStep: null });
  });

  it("builds an otpauth URI an authenticator can consume", () => {
    const uri = totpUri("Owner@NemosCardShop.us", secret);
    const parsed = new URL(uri);
    expect(parsed.protocol).toBe("otpauth:");
    expect(parsed.host).toBe("totp");
    expect(decodeURIComponent(parsed.pathname)).toBe("/Nemo's Card Shop:owner@nemoscardshop.us");
    expect(parsed.searchParams.get("secret")).toBe(secret);
    expect(parsed.searchParams.get("issuer")).toBe("Nemo's Card Shop");
    expect(parsed.searchParams.get("algorithm")).toBe("SHA1");
    expect(parsed.searchParams.get("digits")).toBe("6");
    expect(parsed.searchParams.get("period")).toBe("30");
  });
});

describe("TOTP secret encryption at rest", () => {
  const plain = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

  it("round-trips under the dedicated key and marks the ciphertext as current", async () => {
    const sealed = await encryptTotpSecret(plain);
    expect(sealed.startsWith(`v2.${TOTP_KEY_VERSION}.`)).toBe(true);
    expect(sealed).not.toContain(plain);
    expect(await decryptTotpSecret(sealed)).toBe(plain);
    expect(needsReencryption(sealed)).toBe(false);
    expect(totpEncryptionReady()).toBe(true);
  });

  it("still opens a v1 secret sealed with SESSION_SECRET, and flags it for migration", async () => {
    // This is what keeps a deploy from locking every enrolled admin out on day one.
    const legacy = await sealWith(SESSION_SECRET, plain, "v1");
    expect(await decryptTotpSecret(legacy)).toBe(plain);
    expect(needsReencryption(legacy)).toBe(true);
  });

  it("opens a secret sealed with the previous key while a rotation is in flight", async () => {
    const rotating = await sealWith(TOTP_KEY_PREVIOUS, plain, "v2");
    expect(await decryptTotpSecret(rotating)).toBe(plain);
    expect(needsReencryption(rotating)).toBe(false);
  });

  it("returns null — never a wrong secret — for a key it does not hold, or a tampered payload", async () => {
    const unknownKey = await sealWith("some-key-that-was-never-configured", plain, "v2");
    expect(await decryptTotpSecret(unknownKey)).toBe(null);

    const sealed = await encryptTotpSecret(plain);
    const parts = sealed.split(".");
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("AA") ? "BB" : "AA");
    expect(await decryptTotpSecret(parts.join("."))).toBe(null);

    for (const junk of ["", "v2", "v2.2.abc", "v3.2.abc.def", "garbage"]) {
      expect(await decryptTotpSecret(junk), junk).toBe(null);
    }
  });

  it("flags a payload written under a different key version", () => {
    expect(needsReencryption(`v2.1.abc.def`)).toBe(true);
    expect(needsReencryption(null)).toBe(false);
  });
});

describe("admin session tokens", () => {
  const session: Omit<AdminSession, "jti"> = { sub: "admin-1", email: "owner@nemoscardshop.us", name: "Owner", role: "owner", via: "magic-link+totp" };
  const key = () => new TextEncoder().encode(SESSION_SECRET);

  it("round-trips a session, including the server-side session id", async () => {
    const token = await signAdminSession(session, "jti-123");
    expect(await verifyAdminSessionToken(token)).toEqual({ ...session, jti: "jti-123" });
  });

  it("rejects a tampered token", async () => {
    const token = await signAdminSession(session, "jti-123");
    const [header, payload, signature] = token.split(".");
    const flipped = Buffer.from(payload, "base64url").toString("utf8").replace('"owner"', '"staff"');
    expect(await verifyAdminSessionToken(`${header}.${Buffer.from(flipped).toString("base64url")}.${signature}`)).toBe(null);
    expect(await verifyAdminSessionToken(`${header}.${payload}.${signature.slice(0, -2)}xx`)).toBe(null);
  });

  it("rejects a token signed with another secret, for another audience, or expired", async () => {
    const claims = { email: session.email, name: session.name, role: "owner", via: "magic-link", jti: "jti-1" };
    const sign = (secret: string, audience: string, issuer: string, expiry: string) =>
      new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setSubject("admin-1").setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime(expiry).sign(new TextEncoder().encode(secret));

    expect(await verifyAdminSessionToken(await sign("a-different-secret", "admin", "nemoscardshop", "1h"))).toBe(null);
    expect(await verifyAdminSessionToken(await sign(SESSION_SECRET, "admin-preauth", "nemoscardshop", "1h"))).toBe(null);
    expect(await verifyAdminSessionToken(await sign(SESSION_SECRET, "admin", "someone-else", "1h"))).toBe(null);
    expect(await verifyAdminSessionToken(await sign(SESSION_SECRET, "admin", "nemoscardshop", "-1h"))).toBe(null);
    expect(await verifyAdminSessionToken("not.a.jwt")).toBe(null);
    // `alg: none` and an unknown algorithm must not be accepted either.
    const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(JSON.stringify({ ...claims, sub: "admin-1", iss: "nemoscardshop", aud: "admin", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
    expect(await verifyAdminSessionToken(`${none}.${body}.`)).toBe(null);
    expect(key().byteLength).toBeGreaterThan(0);
  });

  it("keeps the pre-auth (MFA) token and the full session token in separate audiences", async () => {
    const preAuth = await signPreAuthSession({ sub: "admin-1", email: session.email, step: "mfa" });
    const full = await signAdminSession(session, "jti-123");

    expect(await verifyPreAuthSession(preAuth)).toEqual({ sub: "admin-1", email: session.email, step: "mfa" });
    // The dangerous direction: a half-authenticated cookie must never pass as a session.
    expect(await verifyAdminSessionToken(preAuth)).toBe(null);
    expect(await verifyPreAuthSession(full)).toBe(null);
  });
});

describe("magic link", () => {
  const admin = { id: "admin-1", email: "owner@nemoscardshop.us", role: "owner", is_active: true } as unknown as AdminRow;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createLoginToken.mockResolvedValue(undefined);
    mocks.consumeLoginToken.mockResolvedValue(admin);
    mocks.touchLogin.mockResolvedValue(undefined);
    mocks.sendMagicLink.mockResolvedValue(undefined);
  });

  it("stores only the hash of the token and puts the raw token in the link", async () => {
    const { url } = await issueMagicLink(admin, "203.0.113.7");
    const token = new URL(url).searchParams.get("token") as string;
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const stored = mocks.createLoginToken.mock.calls[0][0] as { adminId: string; tokenHash: string; expiresAt: string; ipHash: string | null };
    expect(stored.adminId).toBe("admin-1");
    expect(stored.tokenHash).toBe(await sha256Hex(token));
    expect(stored.tokenHash).not.toBe(token);
    // 15 minutes, give or take the time this test took to run.
    expect(new Date(stored.expiresAt).getTime() - Date.now()).toBeGreaterThan((MAGIC_LINK_TTL_MINUTES - 1) * 60_000);
    expect(new Date(stored.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(MAGIC_LINK_TTL_MINUTES * 60_000);
    expect(stored.ipHash).toMatch(/^[0-9a-f]{64}$/);

    // The email carries the link; the raw token is nowhere else.
    expect(mocks.sendMagicLink).toHaveBeenCalledWith(admin.email, url, MAGIC_LINK_TTL_MINUTES, stored.tokenHash);
  });

  it("looks a token up by its hash and returns the admin only when the database says it is unconsumed", async () => {
    expect(await consumeMagicLink("abc123")).toBe(admin);
    expect(mocks.consumeLoginToken).toHaveBeenCalledWith(await sha256Hex("abc123"));
    expect(mocks.touchLogin).toHaveBeenCalledWith("admin-1");

    // Second click, expired, unknown: the database is the single-use gate and it said no.
    mocks.consumeLoginToken.mockResolvedValue(null);
    expect(await consumeMagicLink("abc123")).toBe(null);
    expect(mocks.touchLogin).toHaveBeenCalledTimes(1);
  });

  it("still signs the admin in when recording the login time fails", async () => {
    mocks.touchLogin.mockRejectedValue(new Error("db hiccup"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await consumeMagicLink("abc123")).toBe(admin);
  });
});

describe("IP pseudonymisation", () => {
  it("is keyed, stable per address, and different across addresses", async () => {
    const a = await hashIp("203.0.113.7");
    expect(a).toBe(await hashIp("203.0.113.7"));
    expect(a).not.toBe(await hashIp("203.0.113.8"));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    // Not a plain SHA-256 of the address: a leaked table must not be reversible with a rainbow table.
    expect(a).not.toBe(await sha256Hex("203.0.113.7"));
    expect(a).toBe(await hmacHex(SESSION_SECRET, "203.0.113.7"));
  });
});
