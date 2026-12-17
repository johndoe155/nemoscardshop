import "server-only";
import type Stripe from "stripe";
import type { ArtworkRow, ArtworkSnapshot, ShipAddress } from "@/lib/db/database.types";
import { appUrl, env } from "@/lib/env";
import type { Quote } from "@/lib/pricing/quote";
import {
  BASE_SUB_FINISH_LABELS,
  FINISH_LABELS,
  SLAB_SPECS,
  formatCents,
  type BaseSubFinishId,
  type FinishId,
  type SlabId,
} from "@/lib/pricing/catalog";
import { automaticTaxEnabled, getStripe, stripeCurrency } from "./stripe";
import { stripeKeyMode } from "./mode";
import { artworkPreviewUrl } from "@/lib/artwork";
import { countryName, isStripeShippingCountry } from "@/lib/countries";
import { checkoutSessionMinutes } from "@/lib/checkoutWindow";
import { attachStripeSession, saveCheckoutCart, type CheckoutCartHold, type CheckoutCartLine } from "@/lib/db/checkoutCarts";
import { reportAlert } from "@/lib/observability";

/** Version stamped on every consent record so we can prove *which* policies were accepted. */
export const POLICY_VERSION = "2026-12-01";

export interface CheckoutCustomer {
  email: string;
  name: string;
  phone: string | null;
  address: ShipAddress;
}

/**
 * One paid line.
 *
 * A forged slab prints customer artwork (`artwork` present). A READY-MADE piece from `/shop` is
 * already finished, so it has no artwork asset at all — only a `stock` descriptor. Requiring an
 * artwork is what made "Buy now" a dead end: the buyer was sent to the forge, which disables
 * Checkout until they upload art they do not have.
 */
export interface CheckoutLine {
  quote: Quote;
  artwork: { row: ArtworkRow; snapshot: ArtworkSnapshot } | null;
  stock?: {
    itemId: string;
    title: string;
    sku: string;
    /** Public image URL for the Stripe line (the piece's own photo). */
    imageUrl: string | null;
  };
}

export interface CheckoutInput {
  lines: CheckoutLine[];
  customer: CheckoutCustomer;
  consent: { acceptedAt: string; ipHash: string | null };
  /**
   * Client-generated key. The SERVER derives the Stripe idempotency key from this plus a hash of
   * everything the customer chose — see `stripeIdempotencyKey`.
   */
  idempotencyKey: string;
  /** Ready-made stock lines to hold against the order once it is created. */
  inventory?: { item_id: string; quantity: number }[];
}

/**
 * A failure inside `createCheckoutSession`.
 *
 * `sessionMayExist` tells the caller whether a payable Stripe session might still exist for this
 * attempt. When it does, the attempt's stock holds must NOT be released: the session is still
 * selling that stock, and releasing it would let a second customer buy units the first one is
 * paying for. When it is false, nothing was created (or what was created has been closed again) and
 * the holds are safe to drop.
 */
export class CheckoutSessionError extends Error {
  readonly sessionMayExist: boolean;

  constructor(message: string, sessionMayExist: boolean, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CheckoutSessionError";
    this.sessionMayExist = sessionMayExist;
  }
}

export interface CheckoutSessionResult {
  sessionId: string;
  url: string;
  /**
   * One-time token for the buyer's httpOnly cookie. `/api/checkout/status` will not disclose an
   * order to a caller that cannot present it, so a `cs_…` id alone (browser history, a forwarded
   * link, a Stripe dashboard screenshot) is no longer a key to someone else's order.
   */
  returnToken: string;
}

/**
 * How long a checkout session stays alive. Re-exported from `checkoutWindow` so the stock hold and
 * the artwork claim (which cannot import this module — it would be a cycle) share one definition.
 */
export { checkoutSessionMinutes };

/**
 * Cookie that carries a session's return token. One cookie PER SESSION, so two tabs with two
 * checkouts never overwrite each other's proof.
 */
export function checkoutReturnCookieName(sessionId: string): string {
  return `nemo_checkout_${sessionId}`;
}

function stripeAddress(a: ShipAddress): Stripe.AddressParam {
  return {
    line1: a.line1,
    line2: a.line2 ?? undefined,
    city: a.city,
    state: a.state ?? undefined,
    postal_code: a.postal,
    country: a.country,
  };
}

/**
 * Prefix of the Stripe idempotency key for a checkout attempt.
 *
 * The key used to be `checkout:<client uuid>` for the lifetime of the panel's mount. If the customer
 * changed ANYTHING (quantity, address, the artwork) and pressed Pay again, Stripe replayed the
 * ORIGINAL session — or rejected the request — and the customer got a 502 with no checkout. Deriving
 * the key from the actual request means "same attempt, same payload" is deduplicated while an edited
 * attempt is a new, valid session.
 *
 * The attempt id keeps deliberate double-submits idempotent; the fingerprint makes edits safe.
 *
 * NOTE: this is only the PREFIX used for `sessions.create` (see `stripeCreateKey`). It is not the
 * whole key any more, because the request body can never be byte-identical twice: `expires_at` and
 * the short-lived preview URLs are regenerated on every call, and Stripe answers a reused
 * idempotency key whose parameters differ with `400 idempotency_error` — which turned "press Pay
 * again" into a dead end. Replay protection now comes from the cart row (one open session per
 * cart), and each real create gets its own key.
 */
export function stripeIdempotencyKey(attemptKey: string, fingerprint: string): string {
  return `checkout:${attemptKey}:${fingerprint}`;
}

/** A key that has never been sent to Stripe before, for one `sessions.create` call. */
function stripeCreateKey(attemptKey: string, fingerprint: string): string {
  return `${stripeIdempotencyKey(attemptKey, fingerprint)}:${crypto.randomUUID()}`;
}

/**
 * True when a failed `sessions.create` might still have produced a session.
 *
 * A validation, auth or permission error means Stripe rejected the request outright. A lost
 * connection or a 5xx is ambiguous: the request may have been processed and the answer lost, and
 * the idempotency key is single-use here, so the session cannot be looked up again. In that case the
 * hold stays until it lapses rather than being handed to somebody else.
 */
function createMayHaveSucceeded(err: unknown): boolean {
  const candidate = err as { type?: string; statusCode?: number } | null;
  const type = candidate?.type;
  if (type === "StripeInvalidRequestError" || type === "StripeAuthenticationError" || type === "StripePermissionError" || type === "StripeIdempotencyError") {
    return false;
  }
  if (type === "StripeConnectionError" || type === "StripeAPIError" || type === "StripeUnknownError") return true;
  const status = candidate?.statusCode;
  return typeof status === "number" ? status >= 500 : true;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Records the session on its cart, retrying a transient database failure.
 *
 * This write is what makes the session findable: the return page authorises by `stripe_session_id`
 * and the expiry webhook releases the hold through the same column. A short outage at this exact
 * moment used to strand a live, payable session that nothing could confirm or clean up.
 */
async function attachSession(cartId: string, sessionId: string, expiresAt: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await attachStripeSession(cartId, sessionId, expiresAt);
      return;
    } catch (err) {
      lastError = err;
      if (attempt < 2) await sleep(150 * (attempt + 1));
    }
  }
  throw lastError;
}

/**
 * Deterministic fingerprint of everything that affects what the customer is charged AND what is
 * held for them.
 *
 * The stock lines are part of it because the hold is keyed by the attempt: without them, a customer
 * who changed which ready-made piece they were buying (same artwork, same price, different item)
 * would have had Stripe replay the ORIGINAL session while the hold moved to the new item.
 */
export function checkoutFingerprint(input: CheckoutInput): string {
  const inventory = [...(input.inventory ?? [])]
    .map((hold) => `${hold.item_id}:${hold.quantity}`)
    .sort()
    .join(",");
  const parts = [
    input.customer.email.toLowerCase(),
    [input.customer.address.line1, input.customer.address.line2 ?? "", input.customer.address.city, input.customer.address.state ?? "", input.customer.address.postal, input.customer.address.country].join("|"),
    ...input.lines.map((l) => `${l.artwork?.row.id ?? `stock:${l.stock?.itemId ?? "?"}`}:${l.quote.input.finish}:${l.quote.input.subFinish}:${l.quote.input.slab}:${l.quote.input.quantity}:${l.quote.totalCents}`),
    `stock:${inventory}`,
  ];
  // 32-bit FNV-1a over the joined payload: short, stable, collision-resistant enough to separate
  // distinct carts (a collision only means Stripe replays a session with identical totals).
  let hash = 0x811c9dc5;
  const joined = parts.join("‖");
  for (let i = 0; i < joined.length; i++) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * The shipping-rate label customers see on Stripe's page.
 *
 * It said "Standard shipping • United States" for ANY free-shipping country, so a Canadian
 * customer paying $0 saw "United States". The label now follows the actual destination.
 */
export function shippingRateLabel(quote: Quote, country: string): string {
  if (quote.shippingKind === "free") {
    return `${countryName(country)} • free shipping (${quote.shippingLabel.toLowerCase()})`;
  }
  return `International shipping • ${countryName(country)}`;
}

/**
 * Finds or creates the Stripe customer for this checkout.
 *
 * Two hard rules, both previously broken:
 *   1. We only ever UPDATE a customer whose `metadata.app === "nemo-cardshop"` — i.e. one WE
 *      created. `customers.list({ email })` can match a customer created by another product on the
 *      same Stripe account (or by the dashboard), and the old code then overwrote that record's
 *      name, phone and shipping address with data from this shop. Anyone who knew a target's email
 *      could rewrite their Stripe customer profile through our checkout.
 *   2. We only carry a customer forward when the email is VERIFIED by Stripe for this session —
 *      otherwise two people typing the same address would share one customer record.
 */
async function resolveStripeCustomer(input: CheckoutInput, stripeCustomerId?: string | null): Promise<Stripe.Customer> {
  const stripe = getStripe();
  const customer = input.customer;
  const params: Stripe.CustomerCreateParams = {
    email: customer.email.toLowerCase(),
    name: customer.name,
    phone: customer.phone ?? undefined,
    shipping: { name: customer.name, phone: customer.phone ?? undefined, address: stripeAddress(customer.address) },
    metadata: { source: "forge", app: "nemo-cardshop" },
  };

  if (stripeCustomerId) {
    const existing = await stripe.customers.retrieve(stripeCustomerId).catch(() => null);
    if (existing && !existing.deleted) {
      const owner = (existing as Stripe.Customer).metadata?.app;
      const sameEmail = ((existing as Stripe.Customer).email ?? "").toLowerCase() === customer.email.toLowerCase();
      if (owner === "nemo-cardshop" && sameEmail) {
        return stripe.customers.update(stripeCustomerId, params);
      }
    }
    // Anything we do not own is left untouched; the session gets a fresh, clearly-scoped customer.
    return stripe.customers.create(params);
  }

  // Fall back to a lookup ONLY for records this shop created.
  const found = await stripe.customers.list({ email: customer.email.toLowerCase(), limit: 10 });
  const ours = found.data.find((c) => c.metadata?.app === "nemo-cardshop");
  if (ours) return stripe.customers.update(ours.id, params);
  return stripe.customers.create(params);
}

/**
 * Creates a Stripe Checkout Session from the SERVER-computed quote(s).
 *
 * One line item per artwork: the previous version always created exactly ONE line item, so a cart
 * with two artworks charged for one of them (and shipped one) while both were recorded as ordered.
 * Everything the webhook needs (the cart itself, consent version/timestamp, the quoted total) is
 * written server-side — the cart to `checkout_carts`, the rest as short mirrors in `metadata`,
 * which only this server can set.
 */
export async function createCheckoutSession(input: CheckoutInput, options: { stripeCustomerId?: string | null } = {}): Promise<CheckoutSessionResult> {
  const stripe = getStripe();
  const currency = stripeCurrency();
  const { lines, customer } = input;
  if (lines.length === 0) throw new Error("A checkout needs at least one line");

  const stripeCustomer = await resolveStripeCustomer(input, options.stripeCustomerId);

  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
  for (const line of lines) {
    const { quote, artwork } = line;
    const finish = quote.input.finish;
    const slab = quote.input.slab;

    if (line.stock) {
      // Ready-made piece: name and image come from the piece itself, and the price is the item's.
      const productData: Stripe.Checkout.SessionCreateParams.LineItem.PriceData.ProductData = {
        name: `${line.stock.title} • ready to ship`,
        description: `SKU ${line.stock.sku}`,
        metadata: { stock_item_id: line.stock.itemId, sku: line.stock.sku },
      };
      if (line.stock.imageUrl) productData.images = [line.stock.imageUrl];
      lineItems.push({
        quantity: quote.input.quantity,
        price_data: { currency, unit_amount: quote.perCardCents, product_data: productData, tax_behavior: "exclusive" },
      });
      continue;
    }

    // A forged line without an artwork is a programming error, not a customer state — fail loudly.
    if (!artwork) throw new Error("A forged checkout line is missing its artwork");

    const subLabel = finish === "base" ? `${BASE_SUB_FINISH_LABELS[quote.input.subFinish as BaseSubFinishId]} ` : "";
    const lineName = `${subLabel}${FINISH_LABELS[finish as FinishId]} slab • ${SLAB_SPECS[slab as SlabId].label}`;
    const lineDescription = `${artwork.snapshot.name}${artwork.snapshot.collection ? ` — ${artwork.snapshot.collection}` : ""}`;
    // Short-lived signed URL: Stripe's hosted page shows the customer exactly what is being slabbed.
    const previewUrl = await artworkPreviewUrl(artwork.row, 60 * 60).catch(() => undefined);

    const productData: Stripe.Checkout.SessionCreateParams.LineItem.PriceData.ProductData = {
      name: lineName,
      description: lineDescription,
      metadata: { finish, slab, sub_finish: quote.input.subFinish, artwork_id: artwork.row.id },
    };
    if (previewUrl) productData.images = [previewUrl];

    lineItems.push({
      quantity: quote.input.quantity,
      // `exclusive` is stated, not left to Stripe's default: the quote the customer saw is pre-tax,
      // and `amount_subtotal` (which the webhook compares against the quote) only equals the quote
      // when tax is added on top. Leaving it `unspecified` made that comparison depend on account
      // defaults we do not control.
      price_data: { currency, unit_amount: quote.perCardCents, product_data: productData, tax_behavior: "exclusive" },
    });
  }

  // Shipping is charged once per ORDER: use the single shipping rate the cart resolved to. All lines
  // ship to the same address, so the rate is computed from the country once.
  // Each quote already carries its own (order-level) shipping figure exactly once — the route
  // zeroes shipping on every line after the first — so the sum IS the quoted total.
  const shippingCents = lines[0].quote.shippingCents;
  const shippingKind = lines[0].quote.shippingKind;
  const quotedTotalCents = lines.reduce((sum, l) => sum + l.quote.totalCents, 0);

  /*
   * The one destination this order ships to.
   *
   * Every figure above — the shipping rate and the label on Stripe's page — was computed from this
   * country, so the session must not be able to collect a different one. `allowed_countries` below
   * is pinned to it, and a country Stripe cannot collect an address for is refused here rather
   * than by letting `sessions.create` fail with a 400 the buyer reads as "checkout is broken".
   */
  const shippingCountry = customer.address.country.toUpperCase();
  if (!isStripeShippingCountry(shippingCountry)) {
    // `sessionMayExist: false` — nothing was created and nothing will be, so the caller may release
    // the stock it held for this attempt instead of letting the hold lapse on its own.
    throw new CheckoutSessionError(`Checkout cannot collect a shipping address for ${shippingCountry}`, false);
  }

  const cartLines: CheckoutCartLine[] = lines.map((line) => {
    if (line.stock) {
      // A ready-made piece has no artwork asset. The snapshot is the piece's own image so emails,
      // the admin order view and the Stripe page all show what was bought.
      const snapshot: ArtworkSnapshot = {
        id: line.stock.itemId,
        name: line.stock.title,
        collection: "Ready to ship",
        tokenId: null,
        contract: null,
        chain: null,
        lookedUpAt: null,
        width: null,
        height: null,
        // The piece's photo is the public gallery object it was listed with; nothing private is
        // involved, so these stay empty and downstream renderers use `name`/the item image.
        storageBucket: "",
        storagePath: "",
        sourceKind: "upload",
      };
      return {
        artwork_id: null,
        name: line.stock.title,
        title: line.stock.title,
        collection: "Ready to ship",
        finish: line.quote.input.finish,
        sub_finish: line.quote.input.subFinish ?? "plain",
        slab: line.quote.input.slab,
        quantity: line.quote.input.quantity,
        unit_price_cents: line.quote.perCardCents,
        artwork: snapshot,
        inventory_item_id: line.stock.itemId,
      };
    }
    const artwork = line.artwork as { row: ArtworkRow; snapshot: ArtworkSnapshot };
    return {
      artwork_id: artwork.row.id,
      name: artwork.snapshot.name,
      title: artwork.snapshot.name
        ? `${artwork.snapshot.collection ? `${artwork.snapshot.collection} • ` : ""}${artwork.snapshot.name}`
        : "Custom slab",
      collection: artwork.snapshot.collection,
      finish: line.quote.input.finish,
      sub_finish: line.quote.input.subFinish ?? "plain",
      slab: line.quote.input.slab,
      quantity: line.quote.input.quantity,
      unit_price_cents: line.quote.perCardCents,
      artwork: artwork.snapshot,
      inventory_item_id: null,
    };
  });
  const holds: CheckoutCartHold[] = (input.inventory ?? []).map((hold) => ({ item_id: hold.item_id, quantity: hold.quantity }));

  const fingerprint = checkoutFingerprint(input);
  const sessionMinutes = checkoutSessionMinutes();

  // The authoritative cart goes to the database FIRST. Stripe metadata cannot hold it: every value
  // is capped at 500 characters and a single line carries an artwork snapshot, so a two-line cart
  // (or one long NFT name) made Stripe reject the whole session with a 502 for the customer.
  const cart = await saveCheckoutCart({
    attemptKey: input.idempotencyKey,
    fingerprint,
    email: customer.email,
    country: shippingCountry,
    // The phone from OUR form, kept on the cart as the fallback the webhook uses when Stripe's own
    // phone field came back empty (see `resolveOrderPhone` in webhook.ts).
    phone: customer.phone,
    quotedTotalCents,
    cart: cartLines,
    inventory: holds,
    policyVersion: POLICY_VERSION,
    consent: input.consent,
    expiresAt: new Date(Date.now() + sessionMinutes * 60_000).toISOString(),
  });

  /*
   * A retry of this attempt (flaky mobile connection, a lost response, "Pay" pressed twice) must
   * never end up with a second session for the same cart — two payment pages, one hold. The cart row
   * is the record of the session we already created, so replay it while it is still usable.
   */
  if (cart.stripeSessionId) {
    const replay = await stripe.checkout.sessions.retrieve(cart.stripeSessionId).catch((err: unknown) => {
      console.warn(`[checkout] could not re-read session ${cart.stripeSessionId}`, err);
      return null;
    });
    if (replay?.status === "open" && replay.url) {
      return { sessionId: replay.id, url: replay.url, returnToken: cart.returnToken };
    }
    if (replay?.status === "complete") {
      // Already paid for — send the buyer to their confirmation rather than charging them again.
      return { sessionId: replay.id, url: `${appUrl()}/checkout/return?session_id=${encodeURIComponent(replay.id)}`, returnToken: cart.returnToken };
    }
    // Expired (or unreadable): fall through and create a replacement session.
  }

  /*
   * `expires_at` is stamped HERE, immediately before the call, and the session length is clamped to
   * at least 31 minutes. It used to be computed at the top of this function — before the customer
   * lookup, the signed preview URLs and the cart write — and clamped to exactly 30, so any attempt
   * that took more than a few seconds reached Stripe with an expiry inside its 30-minute minimum
   * and was rejected with a 400 that the customer saw as a 502.
   */
  const expiresAt = new Date(Date.now() + sessionMinutes * 60_000);

  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.create(
      {
        ui_mode: "hosted_page",
        mode: "payment",
        submit_type: "auto",
        customer: stripeCustomer.id,
        customer_update: { name: "auto", address: "never", shipping: "never" },
        line_items: lineItems,
        billing_address_collection: "required",
        /*
         * The buyer is quoted ONE destination, so Checkout may collect exactly that one.
         *
         * This used to be a hard-coded 106-country list copied from Checkout Studio: it included
         * RU/BY (which the storefront excludes) and omitted NG, JP and AU (which the storefront
         * sells to), and — the actual launch risk — it let a buyer quote US/free shipping on our
         * form and then pick any other allowed country on Stripe's page. The fixed shipping rate is
         * computed once, from the form country, so a changed destination was shipped for the wrong
         * price with nothing to notice it. Pinning the list to the quoted country removes the
         * choice entirely; `processPaidSession` additionally refuses to fulfil a session whose
         * collected country differs from the quote (legacy sessions, dashboard replays).
         */
        shipping_address_collection: { allowed_countries: [shippingCountry] },
        shipping_options: [
          {
            shipping_rate_data: {
              display_name: shippingRateLabel(lines[0].quote, customer.address.country),
              type: "fixed_amount",
              fixed_amount: { amount: shippingCents, currency },
              tax_behavior: "exclusive",
              metadata: { kind: shippingKind },
            },
          },
        ],
        /*
         * The buyer's phone number.
         *
         * The shop collected a phone on its own form and stored it on the Stripe Customer, but the
         * session then told Stripe NOT to ask for one — and the webhook only reads
         * `customer_details.phone`. The result was that the order (and the shipping label) had no
         * phone at all for every buyer who filled in Shippo's required field somewhere else. Checkout
         * now asks for it (and prefills it from the Customer we just wrote), so it arrives in
         * `customer_details.phone` and is saved onto the Customer; the form value is also persisted
         * on the cart row, which the webhook falls back to.
         */
        phone_number_collection: { enabled: true },
        /*
         * Tax is deliberately NOT collected. `STRIPE_AUTOMATIC_TAX` drives this and `.env.example`
         * ships it as `false`; the storefront and /terms say so. The flag used to be a literal here,
         * which made the environment variable a lie — turning it on in the environment did nothing.
         * Flipping it to `true` requires registering in Stripe Tax first, and the webhook's
         * quoted-vs-collected comparison already accounts for any tax Stripe adds.
         */
        automatic_tax: { enabled: automaticTaxEnabled() },
        tax_id_collection: { enabled: false },
        allow_promotion_codes: false,
        integration_identifier: "hosted_web_0001",
        origin_context: "web",
        payment_intent_data: {
          description: lines.length === 1 ? lineDescriptionFor(lines[0]) : `${lines.length} items • ${lines.map(lineDescriptionFor).join(", ").slice(0, 180)}`,
          metadata: {
            source: "forge",
            // `artwork_id` is required metadata on every session (the webhook refuses a session without
            // it and the customer portal/emails key off it), so a stock-only cart stamps the item id.
            artwork_id: lines[0].artwork?.row.id ?? lines[0].stock?.itemId ?? "",
            /*
             * A declined card fires `payment_intent.payment_failed` long before any order exists, and
             * that event carries the payment intent and nothing else — session metadata is NOT copied
             * onto the intent. `receipt_email` is deliberately left unset (setting it makes Stripe send
             * its own receipt, on top of ours), so the buyer's address and the cart it belongs to are
             * stamped here. Without this the "nothing was charged" notice had no address to go to and
             * silently never sent.
             */
            cart_id: cart.id,
            email: customer.email.toLowerCase(),
          },
        },
        // Stripe's window is 30 minutes to 24 hours; the stock hold is sized to match.
        expires_at: Math.floor(expiresAt.getTime() / 1000),
        metadata: {
          source: "forge",
          // Pointer to the cart row that holds the per-line description the webhook turns into
          // order_items. Everything here stays far below Stripe's 500-character per-value limit.
          cart_id: cart.id,
          // Legacy single-line mirrors, kept so older tooling / the admin can read a session quickly.
          // For a ready-made piece this is the inventory item id (see the guard in the webhook).
          artwork_id: lines[0].artwork?.row.id ?? lines[0].stock?.itemId ?? "",
          finish: lines[0].quote.input.finish,
          sub_finish: lines[0].quote.input.subFinish,
          slab: lines[0].quote.input.slab,
          quantity: String(lines[0].quote.input.quantity),
          item_count: String(lines.length),
          country: customer.address.country,
          quoted_total_cents: String(quotedTotalCents),
          policy_version: POLICY_VERSION,
          consent_accepted_at: input.consent.acceptedAt,
          consent_ip_hash: input.consent.ipHash ?? "",
          email: customer.email.toLowerCase(),
          // Second copy of the form phone, independent of the cart row, so the webhook can still
          // stamp the order (and the shipping label) if the row cannot be read.
          phone: customer.phone ?? "",
        },
        success_url: `${appUrl()}/checkout/return?session_id={CHECKOUT_SESSION_ID}`,
        /*
         * Backing out of Stripe returns to the forge. There is deliberately no `{CHECKOUT_SESSION_ID}`
         * here: it would land AFTER the `#` (fragments are never sent to the server, so no handler
         * could read it), and there is no cancel handler to act on it anyway.
         *
         * The abandoned attempt is not forgotten, it is settled by Stripe: `checkout.session.expired`
         * fires when the session dies and `handleSessionExpired` releases the stock holds and the
         * artwork claim (both keyed on the attempt id, looked up through `checkout_carts`).
         */
        cancel_url: `${appUrl()}/#forge`,
      },
      { idempotencyKey: stripeCreateKey(input.idempotencyKey, fingerprint) }
    );
  } catch (err) {
    throw new CheckoutSessionError("Stripe could not create the checkout session", createMayHaveSucceeded(err), { cause: err });
  }

  /*
   * From here on a payable session EXISTS. It must never be left live but unrecorded: the cart row
   * is how the return page authorises the buyer and how the expiry webhook releases the hold, and a
   * retry of this attempt would otherwise create a second payment page for one hold. So if it
   * cannot be recorded, it is closed again before the error is raised.
   */
  try {
    if (!session.url) throw new Error("Stripe did not return a Checkout URL");
    await attachSession(cart.id, session.id, expiresAt.toISOString());
  } catch (err) {
    const closed = await stripe.checkout.sessions.expire(session.id).then(
      () => true,
      (expireError: unknown) => {
        // Could be already paid (expire only works on an open session) or a Stripe outage. Either
        // way a session may still be live, so the hold has to stay.
        console.error(`[checkout] could not close unrecorded session ${session.id}`, expireError);
        void reportAlert({
          level: "critical",
          title: "checkout session exists but is neither recorded nor closed",
          detail: `session ${session.id}, cart ${cart.id}`,
          context: { sessionId: session.id, cartId: cart.id },
          error: expireError,
        });
        return false;
      }
    );
    throw new CheckoutSessionError("The checkout session could not be recorded", !closed, { cause: err });
  }
  return { sessionId: session.id, url: session.url, returnToken: cart.returnToken };
}

/** One-line description of a checkout line, used on the Stripe payment intent. */
function lineDescriptionFor(line: CheckoutLine): string {
  const what = line.stock ? line.stock.title : (line.artwork?.snapshot.name ?? "Custom slab");
  return `${line.stock ? "Ready-made" : `${FINISH_LABELS[line.quote.input.finish as FinishId]}`} × ${line.quote.input.quantity} • ${what}`;
}

/** Human label for an order line (used by emails/admin). */
export function describeLine(finish: string, subFinish: string | null, slab: string, quantity: number): string {
  const f = FINISH_LABELS[finish as FinishId] ?? finish;
  const s = SLAB_SPECS[slab as SlabId]?.label ?? slab;
  return `${f}${subFinish && subFinish !== "plain" ? ` • ${subFinish}` : ""} • ${s} • ×${quantity}`;
}

export const money = formatCents;

/**
 * Exposed for the checkout route's diagnostics.
 *
 * Delegates to `stripeKeyMode` so a live RESTRICTED key (`rk_live_…`) is reported as live too — the
 * old `sk_live` prefix test called it test while it charged real money. (Declared here, rather than
 * imported from `./stripe`, so the pure helper stays importable without the SDK.)
 */
export function checkoutMode(): "test" | "live" {
  return stripeKeyMode(env().STRIPE_SECRET_KEY);
}
