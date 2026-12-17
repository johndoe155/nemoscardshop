import "server-only";
import Stripe from "stripe";
import { env, hasKeys, requireKeys } from "@/lib/env";

/**
 * Stripe server client (Node runtime). Hosted Checkout keeps raw card data off our servers
 * entirely; the webhook is the only thing that marks an order paid.
 */

let client: Stripe | null = null;

export function getStripe(): Stripe {
  if (client) return client;
  const { STRIPE_SECRET_KEY } = requireKeys("Stripe", "STRIPE_SECRET_KEY");
  client = new Stripe(STRIPE_SECRET_KEY, {
    appInfo: { name: "Nemo's Card Shop", version: "0.2.0", url: env().NEXT_PUBLIC_APP_URL },
    maxNetworkRetries: 2,
    timeout: 20_000,
  });
  return client;
}

export function isStripeConfigured(): boolean {
  return hasKeys("STRIPE_SECRET_KEY");
}

export function isStripeWebhookConfigured(): boolean {
  return hasKeys("STRIPE_WEBHOOK_SECRET");
}

export function stripeCurrency(): string {
  return env().STRIPE_CURRENCY.toLowerCase();
}

/**
 * Whether Stripe Tax is applied to a Checkout Session.
 *
 * Off, by configuration: the shop does not collect sales tax at checkout and says so on the
 * storefront and in /terms. `createCheckoutSession` sends exactly this value, so the flag and the
 * session can never disagree (it used to be a hard-coded `false` there). The key shapes that
 * indicate live billing live in `./mode`: `checkoutMode()` in `./checkout` is what the UI reports.
 */
export function automaticTaxEnabled(): boolean {
  return env().STRIPE_AUTOMATIC_TAX;
}
