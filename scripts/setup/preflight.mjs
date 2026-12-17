#!/usr/bin/env node
import { readFileSync, existsSync } from "node:fs";

/**
 * Preflight: does this environment have what the shop needs to take a real payment?
 *
 * Deploying with a missing key is not a crash — it is a silent half-open shop: Stripe configured but
 * no webhook secret means orders are created by the poll but the receipt path is unreliable; no
 * Upstash means security-sensitive rate limits 503 in production; no SESSION_SECRET means the admin
 * cannot sign in at all. This script turns all of that into one readable report.
 *
 *   npm run setup:check
 *
 * Exit code is 1 when a REQUIRED key is missing, so CI can gate a deploy on it.
 */

function loadEnv() {
  for (const file of [".env.local", ".env"]) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const [, key, rawValue] = match;
      if (process.env[key] !== undefined) continue;
      process.env[key] = rawValue.replace(/^["']|["']$/g, "");
    }
  }
}

loadEnv();

const has = (key) => Boolean(process.env[key] && process.env[key].trim() !== "");
const isProd = process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";

/** [key(s), label, required in production, note] */
const CHECKS = [
  [["NEXT_PUBLIC_APP_URL"], "Canonical app URL", true, "Used for links in email, Stripe redirects, metadata and the sitemap."],
  [["SUPABASE_URL"], "Supabase URL", true, "Database + storage."],
  [["SUPABASE_SERVICE_ROLE_KEY"], "Supabase service role key", true, "Server-side data access only — never expose to the browser."],
  [["SESSION_SECRET"], "Session secret", true, "Signs admin session cookies. Rotating it signs admins out (but no longer kills 2FA)."],
  [["TOTP_ENCRYPTION_KEY"], "TOTP encryption key", true, "Encrypts 2FA secrets at rest. Independent of SESSION_SECRET so rotation is safe."],
  [["STRIPE_SECRET_KEY"], "Stripe secret key", true, "Checkout."],
  [["STRIPE_WEBHOOK_SECRET"], "Stripe webhook secret", true, "Required to trust `checkout.session.completed`."],
  [["RESEND_API_KEY"], "Resend API key", true, "Order + admin email. Without it the outbox fills and nothing is delivered."],
  [["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"], "Upstash Redis", true, "Distributed rate limiting. In production the security buckets refuse requests without it."],
  [["TURNSTILE_SECRET_KEY", "NEXT_PUBLIC_TURNSTILE_SITE_KEY"], "Cloudflare Turnstile", true, "Spam protection on forms and artwork uploads."],
  [["CRON_SECRET"], "Cron secret", true, "Guards /api/cron/* (daily run: retention, maintenance, email retry)."],
  [["SHIPPO_API_KEY"], "Shippo API key", false, "Label purchase + tracking webhooks. Without it, enter tracking manually."],
  [["SHIPPO_WEBHOOK_SECRET"], "Shippo webhook secret", false, "Verifies tracking webhooks (header HMAC or bearer token)."],
  [["ALCHEMY_API_KEY"], "Alchemy API key", false, "NFT lookup and NFT artwork. Without it those endpoints answer 503 rather than showing a placeholder."],
  [["KLAVIYO_API_KEY", "KLAVIYO_LIST_ID"], "Klaviyo", false, "Newsletter provider sync (else Mailchimp, else local-only)."],
  [["ALERT_WEBHOOK_URL"], "Alert webhook", false, "Slack/Discord alerting for webhook, email and inventory failures."],
];

let requiredMissing = 0;
const rows = [];

for (const [keys, label, required, note] of CHECKS) {
  const present = keys.filter(has);
  const ok = present.length === keys.length;
  if (!ok && required && isProd) requiredMissing += 1;
  rows.push({ label, status: ok ? "ok" : present.length ? "partial" : required && isProd ? "MISSING" : "unset", note });
}

const width = Math.max(...rows.map((r) => r.label.length));
console.log(`\nNemo's Card Shop — preflight (${isProd ? "production" : "development"})\n`);
for (const row of rows) {
  const mark = row.status === "ok" ? "✓" : row.status === "partial" ? "~" : row.status === "MISSING" ? "✗" : "·";
  console.log(`  ${mark} ${row.label.padEnd(width)}  ${row.status === "ok" ? "" : `— ${row.note}`}`);
}

console.log("");
if (requiredMissing > 0) {
  console.error(`${requiredMissing} required variable group(s) missing for production. The shop will refuse checkout / admin sign-in / cron until they are set.`);
  process.exit(1);
}
console.log("No blocking gaps. See .env.example for the full list, including optional tuning.");
