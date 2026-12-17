import { afterAll, describe, expect, it, vi } from "vitest";

/**
 * Production configuration is where a wrong default is invisible until it is expensive: a
 * `NODE_ENV` typo that silently means "development" switches off spam protection and the `Secure`
 * cookie flag; a missing `NEXT_PUBLIC_APP_URL` sends every paid customer to `localhost`; a published
 * development HMAC key makes every "pseudonymised" IP recomputable by anyone.
 *
 * F-14/F-17: these used to be `.catch()` fallbacks. They are now hard errors in production, and
 * this file pins the exact line between "convenient locally" and "refuse to run in production" —
 * including the three places that must stay permissive (the build itself, Vercel previews, tests).
 */

const MANAGED = [
  "NODE_ENV",
  "NEXT_PUBLIC_APP_URL",
  "SESSION_SECRET",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "TURNSTILE_SECRET_KEY",
  "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "RESEND_API_KEY",
  "CRON_SECRET",
  "TOTP_ENCRYPTION_KEY",
  "SHIPPO_WEBHOOK_SECRET",
  "TRUSTED_PROXY_HOPS",
  "ORDER_RETENTION_YEARS",
  "ORPHAN_UPLOAD_TTL_HOURS",
  "NEXT_PHASE",
  "VERCEL",
  "VERCEL_ENV",
] as const;

const original = Object.fromEntries(MANAGED.map((key) => [key, process.env[key]]));

type EnvModule = typeof import("@/lib/env");

/** `process.env.NODE_ENV` is typed read-only by Next's ambient types; the test owns it for the duration. */
const mutableEnv = process.env as Record<string, string | undefined>;

/** Re-imports `env.ts` with exactly `vars` set (everything this file manages is cleared first). */
async function withEnv(vars: Record<string, string | undefined>, run: (mod: EnvModule) => unknown): Promise<unknown> {
  vi.resetModules();
  for (const key of MANAGED) delete mutableEnv[key];
  for (const [key, value] of Object.entries(vars)) if (value !== undefined) mutableEnv[key] = value;
  return run(await import("@/lib/env"));
}

const PROD = { NODE_ENV: "production" };
const COMPLETE = {
  ...PROD,
  SESSION_SECRET: "a-real-session-secret",
  NEXT_PUBLIC_APP_URL: "https://nemoscardshop.us",
  SUPABASE_URL: "https://project.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  TRUSTED_PROXY_HOPS: "1",
};

afterAll(() => {
  for (const key of MANAGED) {
    if (original[key] === undefined) delete mutableEnv[key];
    else mutableEnv[key] = original[key];
  }
  vi.resetModules();
});

describe("appUrl()", () => {
  it("falls back to localhost outside production", async () => {
    await withEnv({ NODE_ENV: "development" }, (env) => {
      expect(env.appUrl()).toBe("http://localhost:3000");
    });
    await withEnv({ NODE_ENV: "development", NEXT_PUBLIC_APP_URL: "https://preview.example/" }, (env) => {
      expect(env.appUrl()).toBe("https://preview.example");
    });
  });

  it("refuses to guess in production", async () => {
    for (const value of [undefined, "", "  ", "http://localhost:3000", "https://localhost", "https://127.0.0.1:3000", "http://nemoscardshop.us"]) {
      await withEnv({ ...PROD, NEXT_PUBLIC_APP_URL: value }, (env) => {
        expect(() => env.appUrl(), JSON.stringify(value)).toThrow(env.ServiceNotConfiguredError);
        expect(() => env.appUrl(), JSON.stringify(value)).toThrow(/NEXT_PUBLIC_APP_URL/);
      });
    }
  });

  it("fails at boot, by name, when the URL is a typo rather than a URL", async () => {
    await withEnv({ ...PROD, NEXT_PUBLIC_APP_URL: "nemoscardshop.us" }, (env) => {
      expect(() => env.env()).toThrow(/NEXT_PUBLIC_APP_URL/);
    });
  });

  it("returns the configured https origin, without a trailing slash", async () => {
    await withEnv({ ...PROD, NEXT_PUBLIC_APP_URL: "https://nemoscardshop.us/" }, (env) => {
      expect(env.appUrl()).toBe("https://nemoscardshop.us");
    });
  });

  it("stays permissive while building, and on Vercel preview / development deployments", async () => {
    // `next build` runs with NODE_ENV=production and dummy values; failing it would break CI.
    await withEnv({ ...PROD, NEXT_PHASE: "phase-production-build" }, (env) => {
      expect(env.requiresProductionConfig()).toBe(false);
      expect(env.appUrl()).toBe("http://localhost:3000");
      expect(env.checkProductionEnv()).toEqual({ fatal: [], missing: [] });
    });
    for (const vercelEnv of ["preview", "development"]) {
      await withEnv({ ...PROD, VERCEL_ENV: vercelEnv }, (env) => {
        expect(env.requiresProductionConfig()).toBe(false);
        expect(env.appUrl()).toBe("http://localhost:3000");
      });
    }
    await withEnv({ ...PROD, VERCEL_ENV: "production" }, (env) => {
      expect(env.requiresProductionConfig()).toBe(true);
    });
  });
});

describe("secretKey()", () => {
  it("uses the published development key only outside production", async () => {
    await withEnv({ NODE_ENV: "development" }, (env) => {
      expect(env.secretKey("IP pseudonymisation", "dev-key")).toBe("dev-key");
    });
  });

  it("refuses a published key in production and returns SESSION_SECRET when it is set", async () => {
    await withEnv(PROD, (env) => {
      expect(() => env.secretKey("IP pseudonymisation", "dev-key")).toThrow(env.ServiceNotConfiguredError);
    });
    await withEnv({ ...PROD, SESSION_SECRET: "a-real-session-secret" }, (env) => {
      expect(env.secretKey("IP pseudonymisation", "dev-key")).toBe("a-real-session-secret");
    });
  });
});

describe("checkProductionEnv()", () => {
  it("reports the four keys the shop cannot run without, plus the proxy problem", async () => {
    await withEnv(PROD, (env) => {
      const report = env.checkProductionEnv();
      expect(report.fatal).toHaveLength(5);
      expect(report.fatal.join("\n")).toMatch(/SESSION_SECRET/);
      expect(report.fatal.join("\n")).toMatch(/NEXT_PUBLIC_APP_URL/);
      expect(report.fatal.join("\n")).toMatch(/SUPABASE_URL/);
      expect(report.fatal.join("\n")).toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
      expect(report.fatal.join("\n")).toMatch(/TRUSTED_PROXY_HOPS/);
      // Everything that merely degrades a feature is listed, not fatal.
      expect(report.missing).toHaveLength(10);
      for (const key of ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "TURNSTILE_SECRET_KEY", "UPSTASH_REDIS_REST_URL", "RESEND_API_KEY", "CRON_SECRET", "TOTP_ENCRYPTION_KEY", "SHIPPO_WEBHOOK_SECRET"]) {
        expect(report.missing.join("\n"), key).toContain(key);
      }
    });
  });

  it("is clean when the fatal keys are set and a proxy is declared", async () => {
    await withEnv(COMPLETE, (env) => {
      expect(env.checkProductionEnv().fatal).toEqual([]);
    });
  });

  it("does not ask for TRUSTED_PROXY_HOPS on Vercel", async () => {
    await withEnv({ ...COMPLETE, TRUSTED_PROXY_HOPS: undefined, VERCEL: "1" }, (env) => {
      expect(env.checkProductionEnv().fatal).toEqual([]);
    });
  });

  it("says nothing outside production", async () => {
    await withEnv({ NODE_ENV: "development" }, (env) => {
      expect(env.checkProductionEnv()).toEqual({ fatal: [], missing: [] });
    });
  });
});

describe("NODE_ENV", () => {
  it("rejects a typo instead of quietly becoming development", async () => {
    await withEnv({ NODE_ENV: "productionn" }, (env) => {
      expect(() => env.env()).toThrow(/Invalid NODE_ENV/);
    });
  });

  it("resolves an unset NODE_ENV to development (a plain Node script)", async () => {
    await withEnv({}, (env) => {
      expect(env.env().NODE_ENV).toBe("development");
      expect(env.isProduction()).toBe(false);
    });
  });
});

describe("numeric settings", () => {
  it("clamps the values a typo could turn dangerous", async () => {
    // The privacy policy says orders are kept at least 7 years; a typo must not delete live records.
    await withEnv({ NODE_ENV: "development", ORDER_RETENTION_YEARS: "3" }, (env) => expect(env.env().ORDER_RETENTION_YEARS).toBe(7));
    await withEnv({ NODE_ENV: "development", ORDER_RETENTION_YEARS: "not-a-number" }, (env) => expect(env.env().ORDER_RETENTION_YEARS).toBe(7));
    await withEnv({ NODE_ENV: "development", TRUSTED_PROXY_HOPS: "99" }, (env) => expect(env.env().TRUSTED_PROXY_HOPS).toBe(8));
    await withEnv({ NODE_ENV: "development", TRUSTED_PROXY_HOPS: "0" }, (env) => expect(env.env().TRUSTED_PROXY_HOPS).toBe(0));
    // The value docs/BACKUPS.md used to get wrong.
    await withEnv({ NODE_ENV: "development" }, (env) => expect(env.env().ORPHAN_UPLOAD_TTL_HOURS).toBe(24));
  });
});

describe("requireKeys / hasKeys", () => {
  it("names the missing variables", async () => {
    await withEnv({ NODE_ENV: "development" }, (env) => {
      expect(env.hasKeys("STRIPE_SECRET_KEY")).toBe(false);
      expect(() => env.requireKeys("Stripe", "STRIPE_SECRET_KEY")).toThrow(env.ServiceNotConfiguredError);
      expect(() => env.requireKeys("Stripe", "STRIPE_SECRET_KEY")).toThrow(/STRIPE_SECRET_KEY/);
    });
    await withEnv({ NODE_ENV: "development", STRIPE_SECRET_KEY: "sk_test_123" }, (env) => {
      expect(env.hasKeys("STRIPE_SECRET_KEY")).toBe(true);
      expect(env.requireKeys("Stripe", "STRIPE_SECRET_KEY")).toEqual({ STRIPE_SECRET_KEY: "sk_test_123" });
    });
  });
});

describe("Turnstile", () => {
  it("skips verification in development so local work needs no Cloudflare account", async () => {
    await withEnv({ NODE_ENV: "development" }, async (env) => {
      void env;
      const { verifyTurnstile } = await import("@/lib/turnstile");
      expect(await verifyTurnstile(undefined, "203.0.113.7")).toEqual({ ok: true });
    });
  });

  it("refuses every public form in production when the secret key is missing", async () => {
    await withEnv(PROD, async () => {
      const { verifyTurnstile } = await import("@/lib/turnstile");
      expect(await verifyTurnstile(undefined, "203.0.113.7")).toEqual({ ok: false, reason: "not_configured" });
      expect(await verifyTurnstile("a-token-from-the-widget", "203.0.113.7")).toEqual({ ok: false, reason: "not_configured" });
    });
  });

  it("requires a token once the secret key is configured (no network call is made for a missing one)", async () => {
    await withEnv({ ...PROD, TURNSTILE_SECRET_KEY: "0x_secret" }, async () => {
      const { verifyTurnstile } = await import("@/lib/turnstile");
      expect(await verifyTurnstile(undefined, "203.0.113.7")).toEqual({ ok: false, reason: "missing_token" });
      expect(await verifyTurnstile("short", "203.0.113.7")).toEqual({ ok: false, reason: "missing_token" });
    });
  });
});
