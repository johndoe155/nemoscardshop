# Stripe Integration — Hosted Checkout

Status: **live-ready.** One Checkout Session creation call, one webhook, one reconciliation sweep.
The last pre-launch pass changed three session parameters (phone, tax, shipping destination), made
live-mode detection understand restricted keys, and added the payment reconciliation job that the
status endpoint used to promise without having.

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
| `phone_number_collection` | `{ enabled: true }` — the phone the shipping label needs. Stripe saves it onto the Customer and returns it in `customer_details.phone`; the form value is also kept on the checkout cart as a fallback. |
| `automatic_tax` | `{ enabled: automaticTaxEnabled() }` — driven by `STRIPE_AUTOMATIC_TAX`, which is `false`. Tax is deliberately not collected; the session used to hard-code `false` and ignore the variable. |
| `allow_promotion_codes` | `false` |
| `submit_type` | `auto` |
| `tax_id_collection` | `{ enabled: false }` |
| `shipping_address_collection` | `{ allowed_countries: [<the country quoted on our form>] }` — one destination, not a studio list. Stripe may only collect the address we priced. |
| `integration_identifier` | `hosted_web_0001` |
| `origin_context` | `web` |

> `payment_method_collection: "always"` was **not** added, per the "only include
> `payment_method_collection` when mode is `subscription`" rule. Add it alongside the `mode` change
> if you switch to subscriptions.

## Changes from the Checkout Studio configuration

The Studio configuration was applied verbatim in an earlier pass. Three of those settings were bugs,
not preferences, and are now the application's own decision again:

| Parameter | Studio value | Now | Why |
|-----------|--------------|-----|-----|
| `shipping_address_collection.allowed_countries` | a fixed 106-country list | `[<the quoted country>]` | The list let a buyer quote US/free shipping on our form and then pick another country on Stripe's page while the single fixed shipping rate stayed at the quoted value — a real money leak, not a registration issue. It also omitted NG/JP/AU (which we ship to) and included RU/BY (which we do not). |
| `phone_number_collection` | `{ enabled: false }` | `{ enabled: true }` | With it off, `customer_details.phone` was always empty, so the order and the Shippo label had no phone number at all even though the buyer typed one into our form. |
| `automatic_tax` | `{ enabled: false }` (hard-coded) | `{ enabled: automaticTaxEnabled() }` | Tax stays off, but the environment variable now actually controls it instead of being ignored. |
| `tax_id_collection` | `{ enabled: true, required: "if_supported" }` | `{ enabled: false }` | A VAT-ID field on a checkout that collects no tax invites identifiers we would have to store and protect for no purpose. |
| `locale` | `"auto"` | unset | Stripe's default applies. |

Consequences worth knowing:

- **Tax is off, by configuration.** `STRIPE_AUTOMATIC_TAX=false` in `.env` (and the schema default)
  drives `automatic_tax: { enabled: … }`, so nothing is added at checkout. The storefront and
  `/terms` say exactly that. Quotes stay pre-tax with `price_data.tax_behavior: "exclusive"`, and the
  webhook's quoted-vs-collected comparison already allows for tax, so flipping the flag on later
  needs no other code change — but do register in Stripe Tax (Settings → Tax) and put the copy back
  first.
- **`phone_number_collection: { enabled: true }`** — Stripe asks for a required phone number and
  returns it in `customer_details.phone` (also saved onto the Customer). The webhook resolves the
  order's phone as: Stripe's collected value → the value stored on the checkout cart → the value in
  session metadata → the phone on the Stripe Customer. `orders.ship_to.phone` therefore always has
  the number the customer gave us.
- **`shipping_address_collection` is pinned to the quoted country**, so the destination cannot
  change after the quote. Countries the storefront offers but Stripe cannot collect an address for
  (AS, CC, CX, FM, HM, MH, MP, NF, PW, UM, VI) are refused by `POST /api/checkout` with a clear
  message *before* anything is held, instead of failing inside `sessions.create` as a 502. NG, JP
  and AU — which the storefront sells to and the old list omitted — now work.
- **`tax_id_collection: { enabled: false }`** — no tax-ID field, because no tax is collected.
- **`allow_promotion_codes: false`** — no promo-code box. Note: if you ever add `discounts` to this
  call, Stripe rejects it together with `allow_promotion_codes` (even when `false`), so you must
  choose one. (`discounts` is not present today.)

## Setup and Next Steps

### Environment variables

Already present and used by this codebase — no new variables were added, and the names in
`.env.example` match the code:

| Variable | Where | Notes |
|----------|-------|-------|
| `STRIPE_SECRET_KEY` | server only | `sk_test_…` for development, `sk_live_…` or a restricted `rk_live_…` for production (live mode is detected from either prefix). Never prefix with `NEXT_PUBLIC_` (this is a Next.js app, so only `NEXT_PUBLIC_*` reaches the browser — never expose this one). |
| `STRIPE_WEBHOOK_SECRET` | server only | `whsec_…` from the webhook endpoint at `NEXT_PUBLIC_APP_URL/api/webhooks/stripe`. |
| `NEXT_PUBLIC_APP_URL` | public | Origin used to build `success_url` / `cancel_url`. |
| `STRIPE_CURRENCY` | server only | Lowercase ISO code used for `price_data`. |
| `STRIPE_AUTOMATIC_TAX` | server only | Drives `automatic_tax` on the session. Ships as `false`: no sales tax is collected at checkout, and the storefront/`/terms` say so. |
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
- Watch the hosted page for: a **required phone field**, the billing address block, no tax-ID field,
  no promo-code box, no tax added to the total, and a shipping-address block for the **quoted
  country only** (it must not offer a country dropdown).
- After a test purchase, check the resulting order: `ship_to.phone` must be the number you typed,
  `ship_to.country` the country you were quoted for, and `shipping_cents` the rate shown on the
  form. The order must also appear on `/track/<orderNumber>`.
- Re-run the existing suites: `npm test` (notably `tests/checkout-route.test.ts`,
  `tests/stripe-webhook-route.test.ts`, `tests/webhook-idempotency.test.ts`).
- Forward webhooks locally with the Stripe CLI:
  `stripe listen --forward-to localhost:3000/api/webhooks/stripe`.

### Restricted live keys

Stripe recommends restricted keys, and the SDK accepts them as a drop-in replacement. If
`STRIPE_SECRET_KEY` is an `rk_live_…` key, grant only:

| Permission | Needed for |
| --- | --- |
| Checkout Sessions — Write (includes read) | `sessions.create`, `retrieve`, `expire`; line items come back with the session |
| Customers — Write (includes read) | `customers.create` / `update` (the buyer's details) and the phone fallback `retrieve` |
| Charges — Read | `charge.refunded` handling and the `refund.updated` re-read |
| Refunds — Write | refunds issued from `/admin/orders` |
| Payment Intents — Read | only if Stripe refuses the `payment_intent.latest_charge` expansion — add it then, from the actual error |

Do **not** grant payouts, account control or unrelated permissions "to be safe". Verify with a
test-mode checkout + refund and add only what the real permission error names.

### Next steps

- Store `session.customer_details.tax_ids` on the order if VAT IDs are ever collected
  (`tax_id_collection` is off today).
- Add `payment_method_collection: "always"` **only** if you switch `mode` to `"subscription"`.
- Reconcile payments with `/api/cron/reconcile` (part of the daily cron): it turns a PAID session
  that never became an order into one, and pages the owner with the session ids of anything it
  cannot settle. Do not rely on anyone reading the Stripe dashboard for this.
- Fulfilment/order tracking already exists in the webhook handler; verify a test-mode purchase
  produces an order, then flip to live keys for production.

### Resources

- https://support.stripe.com
- https://docs.stripe.com/mcp
- https://docs.stripe.com/payments/checkout
