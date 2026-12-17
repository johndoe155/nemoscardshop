import { env, hasKeys, isProduction } from "@/lib/env";
import { stripeKeyMode } from "@/lib/payments/mode";
import { json, route } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Public, non-secret feature flags for the browser: which integrations are wired up in this
 * environment (so forms render Turnstile only when it will actually verify, and the Forge shows
 * a clear "checkout unavailable" state instead of a dead button in a fresh install).
 *
 * `stripeMode` is derived by `stripeKeyMode`, which understands restricted keys (`rk_live_…`) as
 * well as full secret keys. It used to test `sk_live` only, so a live restricted key — Stripe's
 * recommended shape — was advertised to the browser as TEST while it charged real cards.
 */
export const GET = route(async () => {
  return json({
    turnstileSiteKey: env().NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? null,
    turnstileEnabled: hasKeys("TURNSTILE_SECRET_KEY"),
    checkoutEnabled: hasKeys("STRIPE_SECRET_KEY"),
    stripeMode: stripeKeyMode(env().STRIPE_SECRET_KEY),
    storageEnabled: hasKeys("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"),
    emailEnabled: hasKeys("RESEND_API_KEY"),
    environment: env().NODE_ENV,
    production: isProduction(),
  });
});
