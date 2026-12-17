# Stripe Integration — Hosted Checkout

Status: **Scenario A** — an existing Checkout Session API call was found and its parameters were
updated in place. No new files, routes, or refactors were added.

The single Checkout Session creation call lives in
[src/lib/payments/checkout.ts](src/lib/payments/checkout.ts) (`createCheckoutSession`), invoked from
the existing server route [src/app/api/checkout/route.ts](src/app/api/checkout/route.ts).

## Values to Replace

The `sample_only` parameters in this codebase were **already real** (server-computed prices and real
app URLs), so they were kept as-is and nothing needs replacing here.

**Files containing placeholders:**
- none

| Field | Current Value | What to Set |
|-------|--------------|-------------|
| `mode` | `payment` | Already correct for this shop's one-time charges. Change to `"subscription"` only if you start selling recurring products — and then add `payment_method_collection: "always"` (it must only be sent when `mode` is `"subscription"`). |
| `line_items` | built server-side from `price_data` (per-artwork `unit_amount` from the server quote) | Nothing to do. `price_…`-style Stripe Price IDs are **not** used here on purpose: prices are quoted per slab/finish, so dynamic `price_data` is correct. Swap in `price:` IDs only if you move to fixed catalogue prices. |
| `success_url` | `${appUrl()}/checkout/return?session_id={CHECKOUT_SESSION_ID}` | Nothing to do. Real return page with the session-id template preserved. |
| `cancel_url` | `${appUrl()}/#forge` | Nothing to do. Real cancel destination (returns to the Forge on the home page). |

## Configured Parameters

These parameters were configured in Checkout Studio and are already set correctly.

**Files containing these parameters:**
- [src/lib/payments/checkout.ts](src/lib/payments/checkout.ts)

| Parameter | Value |
|-----------|-------|
| `ui_mode` | `hosted_page` (Stripe SDK `stripe@23.2.0`, i.e. ≥ 21.0.0 — on older SDKs use `hosted`) |
| `billing_address_collection` | `required` |
| `phone_number_collection` | `{ enabled: false }` |
| `automatic_tax` | `{ enabled: false }` |
| `allow_promotion_codes` | `false` |
| `submit_type` | `auto` |
| `tax_id_collection` | `{ enabled: true, required: "if_supported" }` |
| `shipping_address_collection` | `{ allowed_countries: [ …105 countries from the Studio config… ] }` |
| `integration_identifier` | `hosted_web_0001` |
| `origin_context` | `web` |

> `payment_method_collection: "always"` was **not** added, per the "only include
> `payment_method_collection` when mode is `subscription`" rule. Add it alongside the `mode` change
> if you switch to subscriptions.

## Removed Parameters

These existed in your call and were removed because Checkout Studio now controls them (or they were
a Studio setting that is now unset). The application's own parameters (`customer`,
`customer_update`, `line_items`, `shipping_options`, `phone_number_collection`,
`automatic_tax`, `payment_intent_data`, `expires_at`, `metadata`, `success_url`, `cancel_url`,
idempotency key) were all **kept**.

| Removed parameter | Previous value | Why |
|-------------------|----------------|-----|
| `shipping_address_collection.allowed_countries` | `[customer.address.country]` (single country from the checkout form) | Replaced with the Studio-configured 105-country list. |
| `phone_number_collection` | `{ enabled: true }` | Studio now sets it to `{ enabled: false }`. |
| `automatic_tax` | `{ enabled: automaticTaxEnabled() }` (env-driven, defaults `true`) | Studio now sets it to `{ enabled: false }`. |
| `locale` | `"auto"` | Checkout Studio session setting, now unset (Stripe default applies). |

Consequences worth knowing:

- **`automatic_tax: { enabled: false }`** — `STRIPE_AUTOMATIC_TAX` in `.env` is now ignored by the
  session. Your quotes are pre-tax and `price_data.tax_behavior: "exclusive"` is unchanged, so
  Stripe will simply add no tax. The webhook's quote-vs-`amount_subtotal` comparison still holds.
  If you want tax back, re-enable it in Checkout Studio (and in the dashboard).
- **`phone_number_collection: { enabled: false }`** — Stripe will no longer ask the buyer for a
  phone number. The phone is still collected by your own checkout form and copied onto the Stripe
  customer, so the Shippo label flow is unaffected; just be aware no phone arrives via
  `session.customer_details.phone` any more.
- **`shipping_address_collection` is now a fixed 105-country list**, not "whatever country the
  form said". A buyer in a country outside that list (e.g. `NG`, `JP`, `AU`) can now be blocked on
  Stripe's page. Extend the list in Studio if you ship there — the quote/shipping logic itself is
  untouched.
- **`tax_id_collection: { enabled: true, required: "if_supported" }`** now shows a tax-ID field on
  the hosted page. If your webhook/order records do not read `session.customer_details.tax_ids`,
  that data is simply not stored anywhere yet — add it if you need it for invoices.
- **`allow_promotion_codes: false`** — no promo-code box. Note: if you ever add `discounts` to this
  call, Stripe rejects it together with `allow_promotion_codes` (even when `false`), so you must
  choose one. (`discounts` is not present today.)

## Setup and Next Steps

### Environment variables

Already present and used by this codebase — no new variables were added, and the names in
`.env.example` match the code:

| Variable | Where | Notes |
|----------|-------|-------|
| `STRIPE_SECRET_KEY` | server only | `sk_test_…` for development, `sk_live_…` for production. Never prefix with `NEXT_PUBLIC_` (this is a Next.js app, so only `NEXT_PUBLIC_*` reaches the browser — never expose this one). |
| `STRIPE_WEBHOOK_SECRET` | server only | `whsec_…` from the webhook endpoint at `NEXT_PUBLIC_APP_URL/api/webhooks/stripe`. |
| `NEXT_PUBLIC_APP_URL` | public | Origin used to build `success_url` / `cancel_url`. |
| `STRIPE_CURRENCY` | server only | Lowercase ISO code used for `price_data`. |
| `STRIPE_AUTOMATIC_TAX` | server only | **No longer affects the Checkout Session** (Studio sets `automatic_tax.enabled: false`). |
| `STRIPE_PUBLISHABLE_KEY` | — | Not needed: this is a hosted redirect flow (no Stripe.js on the client). Add it only if you later move to embedded Checkout. |

The Stripe client is initialised in [src/lib/payments/stripe.ts](src/lib/payments/stripe.ts)
(`new Stripe(key, { appInfo, maxNetworkRetries, timeout })`) with **no `apiVersion` argument** — leave
it that way; do not pin a version by hand.

### Project structure (what changed)

```
nshop/
├── src/lib/payments/checkout.ts    # ONLY code change: parameters of the existing sessions.create call
└── STRIPE_INTEGRATION_TODO.md      # this file
```

Nothing else was added, moved, or refactored.

### How the integration works

1. The buyer configures a slab (or adds a ready-made piece) in the Forge and posts to
   `POST /api/checkout`.
2. The route validates consent, reserves stock/artwork, computes the quote server-side, then calls
   `createCheckoutSession` in `src/lib/payments/checkout.ts`.
3. `createCheckoutSession` writes the authoritative cart row to the database, creates/updates a
   Stripe customer, and calls `stripe.checkout.sessions.create(...)` with the Studio parameters above
   plus per-line `price_data`, the order-level shipping rate, `expires_at`, and cart metadata.
4. The buyer is redirected (`303`) to the returned hosted `session.url`.
5. Stripe sends `checkout.session.completed` to `/api/webhooks/stripe`, which verifies the
   signature, claims the event id for idempotency, matches the session to its cart, and creates the
   order. `checkout.session.expired` releases the stock hold and artwork claim.
6. The buyer returns to `/checkout/return?session_id=…`, which authorises with an httpOnly return
   token and shows the confirmation.

### Testing

- Use Stripe **test mode** keys and the dashboard's test cards: `4242 4242 4242 4242` (success),
  `4000 0000 0000 3220` (3-D Secure required), `4000 0000 0000 9995` (insufficient funds),
  `4000 0000 0000 0341` (attach succeeds, charge fails — exercises the async failure path).
  Any future expiry, any CVC, any postal code.
- Watch the hosted page for: the tax-ID field, the billing address block, the absence of a phone
  field and of a promo-code box, and the country dropdown limited to the configured list.
- Re-run the existing suites: `npm test` (notably `tests/checkout-route.test.ts`,
  `tests/stripe-webhook-route.test.ts`, `tests/webhook-idempotency.test.ts`).
- Forward webhooks locally with the Stripe CLI:
  `stripe listen --forward-to localhost:3000/api/webhooks/stripe`.

### Next steps

- Decide whether `automatic_tax` should stay off (currently off, per Studio).
- Add `session.customer_details.tax_ids` to the order record if you need to store collected VAT IDs.
- Add `payment_method_collection: "always"` **only** if you switch `mode` to `"subscription"`.
- Fulfilment/order tracking already exists in the webhook handler; verify a test-mode purchase
  produces an order, then flip to live keys for production.

### Resources

- https://support.stripe.com
- https://docs.stripe.com/mcp
- https://docs.stripe.com/payments/checkout
