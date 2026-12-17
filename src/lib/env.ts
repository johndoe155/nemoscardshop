import "server-only";
import { z } from "zod";

/**
 * Single, typed source of truth for every environment variable the server reads.
 *
 * - Parsed lazily and cached; every variable is either defaulted or optional so the module can
 *   be imported at build time without secrets present.
 * - Services that *need* a secret fail loudly at request time through `requireKeys()` with a
 *   message that names the exact variables to set — never a silent fallback in production.
 * - Nothing secret is ever prefixed NEXT_PUBLIC_; the only public values are the site URL and
 *   the Turnstile site key.
 * - `checkProductionEnv()` runs at server start-up (see `src/instrumentation.ts`) so a deployment
 *   that is missing a production-critical key fails at boot instead of quietly running in a
 *   weaker mode.
 */

export class ServiceNotConfiguredError extends Error {
  readonly service: string;
  readonly variables: string[];

  constructor(service: string, variables: string[]) {
    super(
      `${service} is not configured. Set ${variables.join(", ")} (see .env.example).`
    );
    this.name = "ServiceNotConfiguredError";
    this.service = service;
    this.variables = variables;
  }
}

const boolish = z
  .enum(["true", "false", "1", "0", ""])
  .transform((v) => v === "true" || v === "1");

const optionalNonEmpty = z.string().transform((v) => (v.trim() === "" ? undefined : v.trim())).optional();

const int = (fallback: number) =>
  z.coerce
    .number()
    .int()
    .catch(fallback);

const schema = z.object({
  // No `.catch()`: a typo such as `NODE_ENV=productionn` used to fall back to "development", which
  // silently switched off spam protection and the `Secure` cookie flag on a live deployment. An
  // unrecognised value is a hard error (see `load()`); an unset value only happens outside Next.
  NODE_ENV: z.enum(["development", "test", "production"]).optional(),

  // App. No `.catch()` either: a missing or malformed URL used to become `http://localhost:3000`,
  // which then went into Stripe's success/cancel URLs and every magic link. `appUrl()` falls back
  // to localhost for local development only and throws in production.
  // An empty value is what a hosting dashboard stores for "not set", so it means exactly that; a
  // non-empty value that is not a URL is a typo and fails at boot rather than at the first redirect.
  NEXT_PUBLIC_APP_URL: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.url().optional()),

  // Database / storage
  SUPABASE_URL: optionalNonEmpty,
  SUPABASE_SERVICE_ROLE_KEY: optionalNonEmpty,
  SUPABASE_ARTWORK_BUCKET: z.string().catch("customer-artwork"),
  SUPABASE_GALLERY_BUCKET: z.string().catch("gallery-media"),
  // Public bucket holding site-chrome imagery the admin replaces at /admin/content (logos, OG card, mascot frames…)
  SUPABASE_SITE_MEDIA_BUCKET: z.string().catch("site-media"),
  SUPABASE_SIGNED_URL_TTL: int(600).pipe(z.number().positive()),

  // Stripe
  STRIPE_SECRET_KEY: optionalNonEmpty,
  STRIPE_WEBHOOK_SECRET: optionalNonEmpty,
  // Stripe Tax is deliberately OFF: the shop does not collect sales tax at checkout, and the
  // storefront and /terms say exactly that. The session reads this flag (it used to be a hard-coded
  // `false` in the Checkout call, which made this variable a lie), and the default is `false` so a
  // deployment that forgets to set it does not start adding tax the customer was never quoted.
  STRIPE_AUTOMATIC_TAX: boolish.catch(false),
  STRIPE_CURRENCY: z.string().length(3).catch("usd"),

  // Email
  RESEND_API_KEY: optionalNonEmpty,
  EMAIL_FROM: z.string().catch("Nemo's Card Shop <orders@nemoscardshop.us>"),
  SUPPORT_EMAIL: z.email().catch("support@nemoscardshop.us"),
  ADMIN_NOTIFY_EMAIL: z.email().catch("nemo@nemoscardshop.us"),

  // Shipping
  SHIPPO_API_KEY: optionalNonEmpty,
  SHIPPO_WEBHOOK_SECRET: optionalNonEmpty,
  SHIP_FROM_NAME: z.string().catch("Nemo's Card Shop"),
  SHIP_FROM_STREET: z.string().catch(""),
  SHIP_FROM_CITY: z.string().catch(""),
  SHIP_FROM_STATE: z.string().catch(""),
  SHIP_FROM_ZIP: z.string().catch(""),
  SHIP_FROM_COUNTRY: z.string().length(2).catch("US"),
  SHIP_FROM_PHONE: z.string().catch(""),
  SHIPPO_PARCEL_LENGTH_IN: int(10),
  SHIPPO_PARCEL_WIDTH_IN: int(8),
  SHIPPO_PARCEL_HEIGHT_IN: int(2),
  SHIPPO_PARCEL_WEIGHT_LB: z.coerce.number().catch(1.2),

  // NFT lookup (server-side). ALCHEMY_API_KEY is required for /api/nft/lookup and for persisting
  // NFT artwork — without it those endpoints answer 503, never a placeholder image.
  ALCHEMY_API_KEY: optionalNonEmpty,
  // Gateway used to resolve ipfs:// media URIs found in token metadata (no trailing slash needed).
  IPFS_GATEWAY: optionalNonEmpty,

  // Rate limiting
  UPSTASH_REDIS_REST_URL: optionalNonEmpty,
  UPSTASH_REDIS_REST_TOKEN: optionalNonEmpty,

  // Spam protection
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: optionalNonEmpty,
  TURNSTILE_SECRET_KEY: optionalNonEmpty,

  // Admin auth
  SESSION_SECRET: optionalNonEmpty,
  ADMIN_SESSION_TTL_HOURS: int(12).pipe(z.number().positive()),
  // Independent key for encrypting TOTP secrets at rest (see src/lib/auth/totp.ts).
  //
  // TOTP secrets used to be derived from SESSION_SECRET, so rotating the session key — a routine,
  // recommended operation — made every stored second factor undecryptable and locked every admin out
  // of the shop with no recovery path except direct SQL. They now have their own key, with
  // `TOTP_ENCRYPTION_KEY_PREVIOUS` accepted during a rotation so nothing breaks mid-roll.
  TOTP_ENCRYPTION_KEY: optionalNonEmpty,
  TOTP_ENCRYPTION_KEY_PREVIOUS: optionalNonEmpty,

  // Monitoring / alerting (all optional; see src/lib/observability.ts)
  ALERT_WEBHOOK_URL: optionalNonEmpty,
  SENTRY_DSN: optionalNonEmpty,

  // Scheduled jobs (see vercel.json, /api/cron/* and src/lib/jobs). Every cron route requires
  // `Authorization: Bearer $CRON_SECRET` — without it the route answers 503 rather than running
  // an unauthenticated purge of customer data.
  CRON_SECRET: optionalNonEmpty,

  // Artwork retention (days after delivery/cancellation before the original upload is deleted, as
  // promised on /privacy). Also the age at which an abandoned pending upload is swept.
  ARTWORK_RETENTION_DAYS: int(90).pipe(z.number().positive()),
  ORPHAN_UPLOAD_TTL_HOURS: int(24).pipe(z.number().positive()),

  // Order retention: years before a delivered/cancelled order — the shop's copy of the invoice and
  // the customer's name, address, phone and email — is deleted, as promised on /privacy. Clamped up
  // to 7 (the tax/accounting floor the policy states) rather than rejected, so a typo cannot delete
  // live records and cannot take the site down either.
  ORDER_RETENTION_YEARS: int(7).transform((years) => Math.max(7, years)),

  // Inventory holds: how long a checkout reservation keeps units off the shelf.
  INVENTORY_RESERVATION_MINUTES: int(30).pipe(z.number().positive()),

  // How many proxies we control sit in front of the app OUTSIDE Vercel. 0 (the default) means
  // forwarding headers are ignored entirely there, so a caller cannot pick their own rate-limit
  // bucket. Set it to the number of proxies that append to X-Forwarded-For (e.g. 1 behind
  // Cloudflare). On Vercel it is not needed — see `getClientIp` in src/lib/api/http.ts.
  TRUSTED_PROXY_HOPS: int(0).transform((n) => Math.min(8, Math.max(0, n))),

  // Marketing sync (optional)
  KLAVIYO_API_KEY: optionalNonEmpty,
  KLAVIYO_LIST_ID: optionalNonEmpty,
  MAILCHIMP_API_KEY: optionalNonEmpty,
  MAILCHIMP_SERVER_PREFIX: optionalNonEmpty,
  MAILCHIMP_LIST_ID: optionalNonEmpty,

  // Shop defaults — seeded into shop_settings by the migration, editable at /admin/settings
  PRODUCTION_DAYS_MIN: int(7),
  PRODUCTION_DAYS_MAX: int(12),
  PARTNERSHIP_RESPONSE_HOURS: int(48),
  INTERNATIONAL_SHIPPING_CENTS: int(1500),
});

/** `NODE_ENV` is always resolved (see `load()`), so it is not optional on the public type. */
export type Env = Omit<z.infer<typeof schema>, "NODE_ENV"> & { NODE_ENV: "development" | "test" | "production" };

function load(): Env {
  const rawNodeEnv = process.env.NODE_ENV;
  if (rawNodeEnv !== undefined && rawNodeEnv !== "development" && rawNodeEnv !== "test" && rawNodeEnv !== "production") {
    throw new Error(
      `Invalid NODE_ENV "${rawNodeEnv}" — expected development, test or production. ` +
        "A production deployment must never be treated as development: that would skip spam protection and send cookies without Secure."
    );
  }
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    // Only reachable if a value is malformed beyond what `.catch()` handles — fail at boot, loudly.
    const details = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration — ${details}`);
  }
  // Next always sets NODE_ENV. Unset means a plain Node script importing a server module locally.
  return { ...parsed.data, NODE_ENV: parsed.data.NODE_ENV ?? "development" };
}

let cached: Env | undefined;

/** Parsed environment (cached after first call). */
export function env(): Env {
  if (!cached) cached = load();
  return cached;
}

/** True when running in a production build (`next build` / `next start` / Vercel). */
export function isProduction(): boolean {
  return env().NODE_ENV === "production";
}

/**
 * True when this process must have real production configuration.
 *
 * Three deliberate exclusions:
 *   • anything that is not a production runtime (`next dev`, tests, scripts);
 *   • the build itself (`next build` runs with NODE_ENV=production and dummy values);
 *   • Vercel preview / development deployments, which are production builds but are not supposed to
 *     hold the production secrets.
 */
export function requiresProductionConfig(): boolean {
  if (!isProduction()) return false;
  if (process.env.NEXT_PHASE === "phase-production-build") return false;
  const vercelEnv = process.env.VERCEL_ENV;
  return vercelEnv !== "preview" && vercelEnv !== "development";
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/**
 * Canonical site origin without a trailing slash.
 *
 * Local development without the variable gets `http://localhost:3000`. Production does not: a
 * missing, malformed or localhost URL there is a misconfiguration that would send buyers to
 * `http://localhost:3000/checkout/return` after they paid, and put that same address in every
 * sign-in link. It throws, which the API layer turns into a 503 that names the variable.
 */
export function appUrl(): string {
  const configured = env().NEXT_PUBLIC_APP_URL;
  if (configured) {
    const origin = configured.replace(/\/+$/, "");
    if (requiresProductionConfig()) {
      const url = new URL(origin);
      if (url.protocol !== "https:" || LOCAL_HOSTNAMES.has(url.hostname.toLowerCase())) {
        throw new ServiceNotConfiguredError("The public site URL (it must be the https origin customers use)", ["NEXT_PUBLIC_APP_URL"]);
      }
    }
    return origin;
  }
  if (requiresProductionConfig()) throw new ServiceNotConfiguredError("The public site URL", ["NEXT_PUBLIC_APP_URL"]);
  return "http://localhost:3000";
}

/**
 * Key material for a keyed hash (IP pseudonyms, erasure pseudonyms).
 *
 * `SESSION_SECRET` is required in production. A published development key there would make every
 * "pseudonymised" IP a value anybody can recompute, so there is no fallback: this throws, exactly
 * like `secretBox` does when it has nothing to seal with.
 */
export function secretKey(purpose: string, developmentKey: string): string {
  const secret = env().SESSION_SECRET;
  if (secret) return secret;
  if (requiresProductionConfig()) throw new ServiceNotConfiguredError(`${purpose} (keyed hash)`, ["SESSION_SECRET"]);
  return developmentKey;
}

export interface ProductionEnvReport {
  /** Problems that make the process unsafe or non-functional. It must not start. */
  fatal: string[];
  /** Integrations that will refuse requests, or silently do nothing, until they are configured. */
  missing: string[];
}

/**
 * Start-up check for a production deployment.
 *
 * `fatal` is the small set without which the shop is insecure or cannot serve a page at all:
 * the session secret (admin auth, sealed secrets, keyed hashes), the public URL (Stripe redirects,
 * sign-in links) and the database. `missing` is everything that degrades a feature — payments,
 * spam protection, rate limiting, email, cron, 2FA — and is reported loudly instead of crashing a
 * storefront that is otherwise fine.
 *
 * A deployment that cannot tell clients apart is fatal too: off Vercel the client IP is only
 * readable from `X-Forwarded-For`, so without `TRUSTED_PROXY_HOPS` every per-IP limit is skipped and
 * the login / order-lookup / checkout buckets are keyed on identifiers the caller chooses.
 */
export function checkProductionEnv(): ProductionEnvReport {
  const report: ProductionEnvReport = { fatal: [], missing: [] };
  if (!requiresProductionConfig()) return report;
  const e = env();

  const fatal: [keyof Env, string][] = [
    ["SESSION_SECRET", "admin sessions, sealed email secrets and keyed hashes"],
    ["NEXT_PUBLIC_APP_URL", "Stripe redirect URLs and sign-in links"],
    ["SUPABASE_URL", "the database"],
    ["SUPABASE_SERVICE_ROLE_KEY", "the database"],
  ];
  for (const [key, why] of fatal) {
    if (!e[key]) report.fatal.push(`${key} is not set (${why})`);
  }
  if (!process.env.VERCEL && e.TRUSTED_PROXY_HOPS < 1) {
    report.fatal.push(
      "TRUSTED_PROXY_HOPS is 0 and this is not a Vercel deployment, so client IPs cannot be read and every per-IP rate limit is skipped. " +
        "Put a proxy that sets X-Forwarded-For in front of the app and set TRUSTED_PROXY_HOPS to the number of proxies (1 behind nginx, Caddy or Cloudflare)."
    );
  }

  const optional: [keyof Env, string][] = [
    ["STRIPE_SECRET_KEY", "checkout answers 503"],
    ["STRIPE_WEBHOOK_SECRET", "paid orders are not created from the webhook"],
    ["TURNSTILE_SECRET_KEY", "every public form answers 503"],
    ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "the spam widget never renders"],
    ["UPSTASH_REDIS_REST_URL", "sign-in, order lookup and checkout refuse requests (rate limiting fails closed)"],
    ["UPSTASH_REDIS_REST_TOKEN", "sign-in, order lookup and checkout refuse requests (rate limiting fails closed)"],
    ["RESEND_API_KEY", "transactional email queues and is never delivered"],
    ["CRON_SECRET", "retention, maintenance and the email retry never run"],
    ["TOTP_ENCRYPTION_KEY", "two-factor enrolment is unavailable"],
    ["SHIPPO_WEBHOOK_SECRET", "tracking webhooks are rejected"],
  ];
  for (const [key, consequence] of optional) {
    if (!e[key]) report.missing.push(`${key} (${consequence})`);
  }
  return report;
}

/**
 * Returns the requested values, throwing a `ServiceNotConfiguredError` (→ HTTP 503) when any of
 * them is missing. Use at the top of every integration entry point.
 */
export function requireKeys<K extends keyof Env>(
  service: string,
  ...keys: K[]
): Required<Pick<Env, K>> {
  const e = env();
  const missing = keys.filter((k) => !e[k]);
  if (missing.length) throw new ServiceNotConfiguredError(service, missing as string[]);
  return Object.fromEntries(keys.map((k) => [k, e[k]])) as Required<Pick<Env, K>>;
}

export function hasKeys<K extends keyof Env>(...keys: K[]): boolean {
  const e = env();
  return keys.every((k) => Boolean(e[k]));
}
