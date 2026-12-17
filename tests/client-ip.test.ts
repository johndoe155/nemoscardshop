import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Which header the rate limiter, Turnstile and the audit trail believe.
 *
 * `getClientIp` used to return the leftmost `X-Forwarded-For` entry. On Vercel that is safe (the
 * platform overwrites the header), anywhere else it is whatever the caller typed — one header per
 * request bought a fresh rate-limit bucket. These cases pin the trust order:
 *   1. `x-vercel-forwarded-for` (Vercel's own header),
 *   2. `X-Forwarded-For`, Nth from the right, only when `TRUSTED_PROXY_HOPS` says so,
 *   3. `x-forwarded-for` / `x-real-ip` only when the platform (`VERCEL`) set them,
 *   4. otherwise "unknown".
 *
 * `env()` caches its parse, so each case loads a fresh module with its own environment.
 */

const saved = { ...process.env };

async function clientIp(headers: Record<string, string>, envVars: Record<string, string | undefined> = {}): Promise<string> {
  vi.resetModules();
  process.env = { ...saved, ...envVars };
  const mod = await import("@/lib/api/http");
  return mod.getClientIp(new Request("https://shop.example/api/quote", { headers }));
}

afterEach(() => {
  process.env = { ...saved };
  vi.resetModules();
});

describe("getClientIp", () => {
  it("prefers Vercel's own header over anything a caller sent", async () => {
    const ip = await clientIp(
      { "x-vercel-forwarded-for": "203.0.113.7", "x-forwarded-for": "1.1.1.1, 2.2.2.2", "x-real-ip": "3.3.3.3" },
      { VERCEL: "1" }
    );
    expect(ip).toBe("203.0.113.7");
  });

  it("trusts the platform headers on Vercel", async () => {
    expect(await clientIp({ "x-forwarded-for": "203.0.113.8" }, { VERCEL: "1" })).toBe("203.0.113.8");
    expect(await clientIp({ "x-real-ip": "203.0.113.9" }, { VERCEL: "1" })).toBe("203.0.113.9");
  });

  it("ignores caller-supplied forwarding headers off Vercel", async () => {
    expect(await clientIp({ "x-forwarded-for": "198.51.100.1", "x-real-ip": "198.51.100.2" }, { VERCEL: undefined })).toBe("unknown");
  });

  it("counts trusted hops from the right", async () => {
    const chain = { "x-forwarded-for": "198.51.100.1, 203.0.113.10, 203.0.113.11" };
    // One proxy we control appended the last entry; everything left of it is the caller's.
    expect(await clientIp(chain, { TRUSTED_PROXY_HOPS: "1", VERCEL: undefined })).toBe("203.0.113.11");
    expect(await clientIp(chain, { TRUSTED_PROXY_HOPS: "2", VERCEL: undefined })).toBe("203.0.113.10");
    // A hop count beyond the chain cannot be satisfied, so nothing is trusted.
    expect(await clientIp(chain, { TRUSTED_PROXY_HOPS: "4", VERCEL: undefined })).toBe("unknown");
  });

  it("clamps a nonsense hop count instead of trusting everything", async () => {
    const chain = { "x-forwarded-for": "198.51.100.1, 203.0.113.11" };
    expect(await clientIp(chain, { TRUSTED_PROXY_HOPS: "999", VERCEL: undefined })).toBe("unknown");
    expect(await clientIp(chain, { TRUSTED_PROXY_HOPS: "-3", VERCEL: undefined })).toBe("unknown");
    expect(await clientIp(chain, { TRUSTED_PROXY_HOPS: "abc", VERCEL: undefined })).toBe("unknown");
  });

  it("rejects values that are not addresses", async () => {
    expect(await clientIp({ "x-forwarded-for": "not-an-ip" }, { VERCEL: "1" })).toBe("unknown");
    expect(await clientIp({ "x-vercel-forwarded-for": "1.2.3.4.5" })).toBe("unknown");
    expect(await clientIp({ "x-forwarded-for": "999.1.1.1" }, { VERCEL: "1" })).toBe("unknown");
    expect(await clientIp({ "x-forwarded-for": "<script>" }, { VERCEL: "1" })).toBe("unknown");
  });

  it("normalises IPv6, bracketed forms and ports", async () => {
    expect(await clientIp({ "x-forwarded-for": "2001:DB8::1" }, { VERCEL: "1" })).toBe("2001:db8::1");
    expect(await clientIp({ "x-forwarded-for": "[2001:db8::2]:443" }, { VERCEL: "1" })).toBe("2001:db8::2");
    expect(await clientIp({ "x-forwarded-for": "203.0.113.12:51000" }, { VERCEL: "1" })).toBe("203.0.113.12");
  });

  it("skips junk entries and uses the first real address in Vercel's header", async () => {
    expect(await clientIp({ "x-vercel-forwarded-for": "unknown, 203.0.113.13" })).toBe("203.0.113.13");
  });
});
