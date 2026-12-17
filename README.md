# Nemo's Card Shop

A made-to-order shop that turns a customer's artwork (an upload or an NFT) into a physical,
museum-grade printed slab. Next.js 16 (App Router) · React 19 · Supabase (Postgres + Storage) ·
Stripe Checkout + Tax · Shippo · Resend.

---

## What it does

1. **Forge** — the customer picks an artwork (upload or NFT lookup), a finish and a slab, and sees a
   live 3D preview.
2. **Checkout** — every price is recomputed server-side, Stripe Checkout collects payment, and the
   order is created by a **signed webhook** (with the post-redirect poll as a recovery path).
3. **Production** — the admin works a real order lifecycle (`received → in_design → in_production →
   shipped → delivered`, cancellation refunds) with automatic customer email at every step.
4. **Shipping** — one-click label purchase through Shippo (customs declarations for international),
   carrier scans flow back onto the order timeline.
5. **Aftercare** — private tracking page per order, refunds capped against what has actually been
   refunded, and a 90-day retention job that deletes the customer's original artwork.

---

## Configuration

Copy `.env.example` to `.env.local` and fill it in. Verify with:

```bash
npm run setup:check        # required vs optional, per environment
```

### The keys that must be right before launch

| Group | Why it matters on launch day |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | Every email link, Stripe redirect, canonical URL and sitemap entry is built from it. A wrong value means customers land on the wrong host. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Database + storage. Service role is server-only (`src/lib/db/**` is `server-only`). |
| `SESSION_SECRET` | Signs admin sessions **and** seals the secrets that have to live in `email_outbox` (admin sign-in links, unsubscribe tokens). 32+ random bytes: `openssl rand -base64 48`. In production it is required — without it the app refuses to queue those emails rather than seal them with a guessable key. |
| `TOTP_ENCRYPTION_KEY` | Encrypts 2FA secrets **separately** from `SESSION_SECRET`, so rotating the session key does not lock every admin out of their second factor. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Without the webhook secret, no order can be trusted as paid. A restricted live key (`rk_live_…`, Stripe's recommendation) works as a drop-in replacement for `sk_live_…` — live mode is detected from either prefix. Permissions the restricted key needs: Checkout Sessions **Write**, Customers **Write** (includes read), Charges **Read**, Refunds **Write**, and Payment Intents **Read** only if the `payment_intent.latest_charge` expansion is refused. Nothing else. |
| `RESEND_API_KEY` (+ SPF/DKIM/DMARC) | Receipts and shipping notices. Every send is queued in `email_outbox` and retried, but undeliverable mail is still undeliverable. In production a missing key is a **failure** (retried, alerted, visible in `/admin/messages`), never a silent skip. |
| `UPSTASH_REDIS_REST_URL`, `..._TOKEN` | Distributed rate limiting. In production the auth/order-lookup/checkout buckets **refuse requests** without it rather than pretending to be protected. |
| `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Spam protection on forms and on artwork upload URLs. |
| `SHIPPO_WEBHOOK_SECRET` | Authenticates Shippo's "Track updated" webhook (unless Shippo's own HMAC signature is enabled for the account). Without either, carrier scans are rejected. |
| `CRON_SECRET` | Guards `/api/cron/*`. Vercel Cron sends it automatically when the variable is set. |
| `ORDER_RETENTION_YEARS`, `TRUSTED_PROXY_HOPS` | Optional. How long delivered/cancelled orders are kept (minimum 7, the figure on `/privacy`), and how many proxies you control in front of the app when not on Vercel (0 = trust no forwarding headers). See `.env.example`. |

In production the server checks this at start-up (`src/instrumentation.ts`): a missing
`SESSION_SECRET`, `NEXT_PUBLIC_APP_URL`, `SUPABASE_URL` or `SUPABASE_SERVICE_ROLE_KEY` — or
`TRUSTED_PROXY_HOPS` left at 0 on a host that is not Vercel — stops the boot instead of running in a
weaker mode. The keys in the second half of the table (Stripe, Turnstile, Upstash, Resend, Shippo,
`CRON_SECRET`, `TOTP_ENCRYPTION_KEY`) are logged and alerted as missing, and each degrades in the
documented, fail-closed way.

Stripe dashboard: add the endpoint `https://<host>/api/webhooks/stripe` with
`checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`checkout.session.async_payment_failed`, `checkout.session.expired`, `payment_intent.payment_failed`,
`charge.refunded`, `refund.updated`, `refund.failed`, `charge.dispute.created`,
`charge.dispute.updated`, `charge.dispute.closed`. (`checkout.session.expired` is not optional: it is
what releases the stock a customer was holding when they walked away, and puts the reserved artwork
back on the shelf. The dispute and refund-failure events are not optional either: without them a
chargeback is invisible to the shop while it prints and ships the order, and a refund that never
reached the customer is left as the last thing we told them.)

Shippo dashboard: point "Track updated" at `https://<host>/api/webhooks/shippo`. The endpoint accepts
three proofs, strongest first: Shippo's HMAC header `Shippo-Auth-Signature: t=<unix>,v1=<hex>` (ask
Shippo to enable HMAC for the account — it takes up to ten business days), an
`X-Shippo-Signature: sha256=<hex>` HMAC of the body that a relay in front of the endpoint can add, or
a custom `Authorization: Bearer $SHIPPO_WEBHOOK_SECRET` header. The old
`?token=$SHIPPO_WEBHOOK_SECRET` query parameter is **rejected**: a secret in a URL leaks into the
Shippo dashboard, proxy and access logs, so move it to a header before deploying. Every delivery is
also claimed by the SHA-256 of its exact bytes, so a replayed payload is acknowledged and ignored.

Turnstile also protects `/api/artwork/upload-url`, the endpoint that mints write access to the
private artwork bucket, and `POST /api/artwork`, which registers the uploaded or NFT artwork. A
Turnstile token is single-use, so the Forge collects a fresh one for each of those two calls.

---

## First run

```bash
npm install
cp .env.example .env.local          # then fill it in

npx supabase db push                 # apply supabase/migrations/*
npm run setup:buckets                # create/repair the three storage buckets
npm run admin:add -- you@nemoscardshop.us --owner
npm run dev
```

`npm run admin:add` creates the **first owner**. The first admin ever created is forced to `owner`
(the shop is unmanageable without one); everyone after that defaults to `staff` and can be managed
from **Admin → Settings → Admins**. Admins sign in with a magic link — there is no password to share.

### Deploying

`vercel.json` registers **one** cron job, which only runs when `CRON_SECRET` is set. It is deliberately
a single, once-a-day entry: Vercel's free **Hobby** plan rejects any cron expression that fires more
than once a day (the deploy fails), and fires daily jobs anywhere inside the scheduled hour.

| Path | Schedule | Job |
| --- | --- | --- |
| `/api/cron/daily` | daily 04:00 UTC (±1 h on Hobby) | runs the four jobs below, in this order, each isolated from the others' failures |

The jobs `/api/cron/daily` chains (each is also its own endpoint, for manual runs with
`curl -H "Authorization: Bearer $CRON_SECRET" https://<site>/api/cron/<name>`):

| Order | Endpoint | Job |
| --- | --- | --- |
| 1 | `/api/cron/retention` | 90-day artwork purge, orphaned-upload sweep (asset rows and signed uploads that were never registered), storage-deletion queue, and the rest of the `/privacy` retention table: contact messages and partnership inquiries at 24 months, delivered/cancelled orders at `ORDER_RETENTION_YEARS`, never-confirmed newsletter signups at 30 days |
| 2 | `/api/cron/maintenance` | prunes expired login tokens, old webhook records, dead admin sessions, abandoned carts, expired stock holds and terminal email bodies older than 180 days; alerts on a failed outbox |
| 3 | `/api/cron/reconcile` | **payment reconciliation**: asks Stripe about every session that has no order yet and turns a PAID one into an order through the same idempotent path the webhook uses; pages the owner with the session ids of anything it still cannot settle |
| 4 | `/api/cron/email` | retries the email outbox; replays marketing-provider sync |

Job code lives in `src/lib/jobs/`; the route files are thin wrappers.

The reconcile sweep is the backstop for the one failure nobody otherwise notices: Stripe shows the
customer as charged, the webhook was never delivered, and the buyer closed the tab before the return
page polled — so the money exists and the order does not. Webhook failures are already paged
(`/api/webhooks/stripe` alerts on any handler error and returns 500 so Stripe retries). If the sweep
still reports a paid session with no order, open that session in the Stripe dashboard and create the
order by hand; do not ask the customer to pay again.

**Faster email retries (optional, free).** New transactional email is still sent immediately after the
request (and every send also retries any other due message), so the daily run is only the backstop
for failed deliveries. To retry hourly instead, add a `CRON_SECRET` repository **secret** and a
`CRON_SITE_URL` repository **variable** (e.g. `https://nemoscardshop.us`); `.github/workflows/scheduled-jobs.yml`
then calls `/api/cron/email` every hour and does nothing until both are set. On Vercel Pro you can
instead add `{ "path": "/api/cron/email", "schedule": "*/5 * * * *" }` to `vercel.json` and delete the workflow.

---

## Local checks (run these before you push)

```bash
npm run typecheck      # tsc --noEmit
npm run test           # vitest (24 suites) — pricing, order state machine and service, refund caps and
                       # dedupe keys, CSV escaping, SSRF address classification, image dimension parsing,
                       # Shippo signatures, client-IP handling, parcel/customs, waitlist selection, cron
                       # job isolation, icon wiring, plus route-level cover for the admin API, both
                       # webhooks, checkout stock holds, admin auth/TOTP, production env checks, the
                       # email outbox, every admin mutation route, the icon and font files, and the
                       # UI-payload/schema contracts behind F-03/F-04/F-05
npm run lint           # eslint — gates CI (0 errors). The React Compiler render-performance rules
                       # are scoped to the imperative 3D/motion files; see eslint.config.mjs
npm run build          # the only check that catches server/client boundary mistakes
npm run db:test        # optional: psql smoke tests for the inventory / stock-hold functions (needs DATABASE_URL)
npm run fonts          # copies the three brand typefaces into public/fonts (also runs before build/test)
npm run assets:check   # optional: lists static media the code references that public/ does not contain
```

`npm run test` and `npm run build` copy the fonts first (`pretest` / `prebuild`), so a clean checkout
needs no extra step.

CI runs typecheck → test → lint → build on every push and pull request, and applies the migrations
to a throwaway PostgreSQL 17 container to run `npm run db:test` (`.github/workflows/ci.yml`).

---

## Admin

`/admin` (magic link, plus TOTP once you enrol from Settings → Two-factor). Owners can do everything.
Staff can work orders (status, tracking, notes, artwork download), answer messages and partnership
inquiries, requeue outbox email, suppress a subscriber and manage their own second factor — but
**not** refund, buy a label, clear an order-review flag, export the order CSV, change settings or
shipping policy, edit the gallery, create or edit inventory, edit site content, run a data-subject
request, read the audit trail, or manage admins. That split is enforced in the API
(`requireOwnerApi`), not just hidden in the UI.

| Screen | What lives there |
| --- | --- |
| Dashboard | exact counts: active jobs, orders, net revenue, pending inquiries, failed/pending email; recent orders; CSV export (owner) |
| Orders | lifecycle, timeline, tracking, notes, artwork download; labels, refunds and CSV export (owner) |
| Gallery | multi-file upload with per-file progress, foil type and price; foil/price/publish edited inline or in bulk for gallery images and marquee cards; filter by placement, foil, price, status; edit metadata and ordering, unpublish, delete (owner) |
| Inventory | drop/shop stock, sell-through, waitlist counts (surfaced publicly at `/shop`); create/edit (owner) |
| Content | site copy and image slots (owner) |
| Settings | production windows and shipping policy (owner), admins (owner), two-factor (your own account), data-subject requests (owner) |
| Messages / Partnerships | inbound forms from `/contact` and the home-page partnerships block |
| Subscribers | double opt-in list, status counts, search, suppression, CSV export of the current page |
| Outbox | queued email with its status and last error; requeue failed / pending / skipped messages |
| Audit (owner) | who changed what, when — filterable by entity |

### Foil tags and prices (Gallery screen)

Every gallery image and every marquee card has a **foil type**. Change it from the dropdown on the
row, or tick several rows (shift-click selects a range) and use the bar that appears to set the foil
for all of them. Use the filters to find work: placement (gallery / marquee), foil (including
"Unset"), price (missing / default / custom) and status.

- **Gallery prices follow the foil.** Changing the foil moves the price tag to that foil's default
  (`SINGLE_PRICE_CENTS`) when the price is empty or is still the old foil's default. A price you
  set by hand is kept and flagged "custom"; the row offers a "Use $X" button to adopt the default.
  The price field stays editable. Bulk changes take a price mode: *keep* (leave prices), *sync*
  (default; keeps custom prices) or *sync all* (overwrite, with a confirmation).
- **Marquee cards** are the launch set in `src/data/gallery.ts`. Their foil can be edited, stored in
  `marquee_foil_tags`; "Reset" returns a card to its launch foil. Edits change the marquee only.
  Marquee cards have no editable price.
- **Uploading.** Drop several files at once; each is checked (type and size) before it uploads,
  shows its own progress, retries transient failures and can be retried or removed on its own. Set
  a batch default for foil, collection, edition, year and publish state, and override per file.
  The price is filled from the foil, so a new image is never untagged or unpriced.
- Saving refreshes the home page immediately and confirms with a toast.

Run `npx supabase db push` to apply `20261213000000_foil_tags_and_gallery_order.sql`. Until it is
applied the marquee rows are read-only and the storefront keeps the launch foils.

## Public routes

| Route | What it is |
| --- | --- |
| `/` | Marketing home: vault gallery, how it works, the Forge (custom slab flow), partnerships, order lookup |
| `/shop` | Ready-to-ship stock from `inventory_items` — real availability, sold-out badges, waitlist signup |
| `/contact` | Support form → `contact_messages` → `/admin/messages` |
| `/track/<order>` | Order status by number + per-order key |
| `/terms` `/privacy` `/shipping-returns` `/ip-policy` | Legal (last-updated date in `src/components/legal/LegalPage.tsx`) |

Buying a stock piece is still the Forge flow: "Buy now" links to `/?item=<id>#forge`, the Forge
reads the id from the URL (so the link survives a reload and can be shared), and the checkout line
carries `inventoryItemId` so the server prices and reserves the units.

## Site icons

The favicon and home-screen icons are a static set in `public/`, linked from `src/app/layout.tsx`
(`icons`, `manifest`, `viewport.themeColor`) and described by `public/site.webmanifest`:

| File | Used for |
| --- | --- |
| `favicon.ico` (16/32/48), `favicon.svg`, `favicon-16x16.png`, `-32x32`, `-96x96` | browser tabs; `favicon-48x48.png` is the source of the ICO's 48px frame |
| `apple-touch-icon.png` (180×180) | iOS "Add to Home Screen" |
| `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` | installed-app icons (listed in the manifest) |

They are **not** editable from `/admin/content`. To change them, replace `favicon.svg` and
re-export the PNG/ICO files at the same names and sizes: the PNGs are the mark at 75% of an opaque
`#080808` tile (58% for the maskable one, so Android's crop never touches it). Don't add
`icon.*`, `apple-icon.*` or `favicon.ico` under `src/app/`: Next would inject a second set of
tags, and `src/app/favicon.ico` conflicts with `public/favicon.ico`. `npm run test` checks all of this.

**There is no icon generator, on purpose.** The files in `public/` are the real artwork, exported once
and checked in. Nothing may regenerate, redraw or overwrite them: not a `postinstall` / `pretest` /
`prebuild` hook, not a script, not a tool. `tests/site-icons.sha256` pins the SHA-256 of every file in the
set and `npm run test` fails if one changes. To restore the set after a bad overwrite, unzip the icon set
back into the project root (its files live under `public/`) and run `sha256sum -c tests/site-icons.sha256` (macOS: `shasum -a 256 -c …`). To change the
artwork on purpose, replace the files, then regenerate the pin with
`sha256sum public/favicon* public/apple-touch-icon.png public/icon-*.png public/site.webmanifest | sort -k2 > tests/site-icons.sha256`.

### Other media in `public/`

The icon set above is the only thing `public/` ships at launch. The pages reference further static
media that must be added before a production deploy:

| Path | Used by |
| --- | --- |
| `/gallery/*.jpg` (42 files) | the flat gallery grid, the home marquee and the about-page image sequence (`src/data/gallery.ts`, `aboutSequence.ts`) |
| `/cards/*.jpg` (42 files) | the physics vault (the pit) and the Forge deck (`src/data/slabCards.ts`) |
| `/hero/desktop/*.webp`, `/hero/mobile/*.webp` | the home hero |
| `/mascot/*.png` | about page |
| `/nemo-word/*.svg`, `/about-loop/*.svg` | wordmark + about-page loop |
| `/logo-mark-orange.svg`, `/logo-wordmark*.svg`, `/logo-reference.png` | nav, footer, share cards |
| `/og-fallback.jpg` | the Open Graph share card (absolute URL in `src/app/layout.tsx`) |

Missing files degrade quietly — images 404 and the page falls back to a text-only treatment. Copy
them from the design bundle into `public/`; `npm run assets:check` lists exactly what is still absent.

The flat gallery and the vault ship with built-in content: with nothing published in `/admin/gallery`,
the gallery shows the 42 launch photographs above (`resolveGalleryCards` in `src/data/gallery.ts`), and the vault
always shows the 42 `slabCards`. Once an owner publishes at least one usable gallery item, those items replace the
launch set in the flat gallery; un-publishing them all brings it back. Replacing a single launch photograph
without a deploy is what `/admin/content` is for.

### Fonts

The three faces (`Manrope`, `Mona Sans`, `Syne`) are declared with plain `@font-face` rules in
`src/app/globals.css` — no `next/font`, no CDN — and the latin file of each is preloaded from
`src/app/layout.tsx`. They are **generated into `public/fonts/`**, not committed:

```bash
npm run fonts   # also runs before `npm run build` and `npm run test` (strict: a missing file fails)
```

The script copies five variable WOFF2 files from the pinned `@fontsource-variable/*` packages (all
three families are SIL OFL 1.1) and writes each package's `LICENSE` next to them. `npm install`
does the same copy without failing when dev dependencies are absent, so an `--omit=dev` install
still succeeds — but a build or test run will stop if the files are not there, because a missing
font does not break the build; it silently renders every page in Arial. `tests/site-fonts.test.ts`
checks the files, their variation axes, the weights the CSS asks for and the preloads.

To use the design bundle's own builds instead, drop them in at the same paths and remove the
packages; the test only cares that the files are variable WOFF2s that exist.

## Backups & retention

See [`docs/BACKUPS.md`](docs/BACKUPS.md). Short version: what Supabase backs up, how long it keeps it
and whether point-in-time recovery exists depend on your plan and add-ons — **check the dashboard**,
the guide says how, and has a `pg_dump` runbook for the parts a plan does not cover. The gallery and
site-media buckets are worth archiving; customer artwork is deliberately **not** archived, because
the privacy policy promises it is deleted 90 days after the order completes — and
`/api/cron/retention` enforces exactly that.

## Support tooling

- **Data-subject requests** — `POST /api/admin/data-requests` (owner) with `{ email, action }`, also
  reachable from **Admin → Settings → Data requests**. `export` returns everything tied to an address
  (without bearer tokens or Stripe identifiers); `delete` anonymises the order record (kept for
  tax/accounting), drops the subscriber, and queues the artwork for deletion.
- **Email outbox** — every transactional message is stored with its dedupe key and delivery state, so
  a Resend outage shows up as `pending`/`failed` on the dashboard and in **Admin → Outbox** (where a
  failed message can be requeued) instead of vanishing.
- **Audit trail** — **Admin → Audit** (owner): every admin write, with actor, entity, before/after and
  a keyed IP hash.
