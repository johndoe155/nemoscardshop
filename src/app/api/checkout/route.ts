import { cookies } from "next/headers";
import { assertRateLimit } from "@/lib/rateLimit";
import { computeQuote, computeStockItemQuote } from "@/lib/pricing/quote";
import { getSettings } from "@/lib/db/settings";
import type { ShippingPolicy } from "@/lib/pricing/quote";
import { resolveArtworkForCheckout } from "@/lib/artwork";
import { publicUrl, GALLERY_BUCKET } from "@/lib/storage";
import {
  CheckoutSessionError,
  checkoutMode,
  checkoutReturnCookieName,
  checkoutSessionMinutes,
  createCheckoutSession,
  type CheckoutLine,
} from "@/lib/payments/checkout";
import { holdMinutes } from "@/lib/checkoutWindow";
import { isStripeConfigured } from "@/lib/payments/stripe";
import { countryName, isStripeShippingCountry } from "@/lib/countries";
import { hashIp } from "@/lib/auth/magicLink";
import { verifyTurnstile } from "@/lib/turnstile";
import { ApiError, badRequest, getClientIp, ok, parse, readJson, route, serviceUnavailable } from "@/lib/api/http";
import { checkoutSchema, toCheckoutCart } from "@/lib/validators";
import { findAttemptSessionId } from "@/lib/db/checkoutCarts";
import { availableUnits, getInventoryItem, releaseInventoryHoldsForSession, reserveInventoryForCart } from "@/lib/db/inventory";
import { env, isProduction } from "@/lib/env";
import { reportAlert } from "@/lib/observability";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** What the customer sees when Stripe will not start a session. The provider's text stays in the logs. */
const CHECKOUT_UNAVAILABLE = "We couldn't start checkout just now. You have not been charged — please try again in a moment.";

/**
 * POST /api/checkout — creates a Stripe Checkout Session.
 *
 * Trust boundary: the only order-related inputs are the artwork references and the four choices per
 * line (finish, slab, quantity) plus the customer's own contact/shipping details and consents. Every
 * price is recomputed here from the price table; Stripe Tax computes tax from the collected address
 * on the hosted page. The response contains nothing but the hosted URL.
 *
 * Carts: `items[]` (up to 10 configured slabs, one artwork each). Each artwork is CLAIMED for this
 * checkout attempt before a session exists, so the same asset can't be paid for twice from two tabs
 * or two customers. Shipping is charged once per order, not per line.
 *
 * Stock: ready-made pieces are HELD here, before Stripe is called, for as long as the session can
 * live. Before, availability was only *read* at this point and the units were taken after payment —
 * so two customers could both pay for the last unit. The hold is taken for the WHOLE cart in one
 * transaction, and it is given back only when this attempt has no Stripe session at all: a session
 * that exists is still selling its stock until Stripe says it expired.
 */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  const body = parse(checkoutSchema, await readJson(req));

  // Honeypot filled → scripted submit. Answer like any other invalid form; store nothing.
  if (body.website && body.website.length > 0) throw badRequest("Please check the highlighted fields", { _form: "Submission rejected" });

  await assertRateLimit("checkout", ip, body.email);

  const turnstile = await verifyTurnstile(body.turnstileToken, ip);
  if (!turnstile.ok) {
    if (turnstile.reason === "not_configured") throw serviceUnavailable("Spam protection is not configured on this deployment");
    if (turnstile.reason === "unreachable") throw new ApiError(503, "Spam check is unavailable, please try again", "turnstile_unreachable");
    throw badRequest("Please complete the spam check and try again", { turnstile: "Please complete the spam check" });
  }

  if (!isStripeConfigured()) throw serviceUnavailable("Checkout is not configured on this deployment");

  /**
   * The destination must be one Stripe Checkout can actually collect a shipping address for.
   *
   * The form's country list is the shop's list of destinations, but Stripe does not accept every
   * one of them (eleven small territories). Those checkouts used to fail deep inside
   * `sessions.create` and surface as an opaque 502, after the buyer had filled in the whole form.
   * They are refused here, before any stock is held, with a message that says what to do.
   */
  if (!isStripeShippingCountry(body.country)) {
    throw badRequest(`We can’t ship to ${countryName(body.country)} just yet — email ${env().SUPPORT_EMAIL} and we’ll arrange it personally.`, {
      country: "We can’t ship to that country yet",
    });
  }

  const settings = await getSettings();
  const policy: ShippingPolicy = { freeCountries: settings.freeShippingCountries, internationalCents: settings.internationalShippingCents };
  const cart = toCheckoutCart(body);

  /**
   * A line that names a ready-made piece is priced from THAT PIECE, not from the forge table.
   *
   * The storefront shows the item's price (`money(item.priceCents)` on the shop card) while this
   * endpoint used to charge `computeQuote(finish, slab, quantity)` — a different number for almost
   * every item, so a `$120` stock piece bought from `/shop` was charged `$25` (or the customer was
   * over-charged). The price is read from the database here; nothing the browser sends is trusted.
   * A line whose item no longer exists or is unpublished is rejected rather than silently re-priced,
   * because charging the forge rate for a piece the customer saw at a different price is worse than
   * a clear error.
   */
  const stockItems = new Map<string, Awaited<ReturnType<typeof getInventoryItem>>>();
  for (const entry of cart) {
    if (!entry.inventoryItemId || stockItems.has(entry.inventoryItemId)) continue;
    stockItems.set(entry.inventoryItemId, await getInventoryItem(entry.inventoryItemId).catch(() => null));
  }
  for (const entry of cart) {
    if (!entry.inventoryItemId) continue;
    const item = stockItems.get(entry.inventoryItemId);
    if (!item || !item.published) {
      throw badRequest("That piece is no longer available", { items: "Item unavailable" });
    }
  }

  // Quote every line server-side (pure maths, so it happens before anything is held or claimed).
  const quotes = cart.map((entry, index) => {
    const item = entry.inventoryItemId ? stockItems.get(entry.inventoryItemId) : null;
    const quote = item
      ? computeStockItemQuote(
          { id: item.id, title: item.title, sku: item.sku, priceCents: item.price_cents },
          { quantity: entry.quantity, country: body.country },
          policy
        )
      : computeQuote(
          { finish: entry.finish, subFinish: entry.subFinish, slab: entry.slab, quantity: entry.quantity, country: body.country },
          policy
        );
    // Shipping is per order: only the first line carries it, so the session total can't double-charge.
    return index === 0 ? quote : { ...quote, shippingCents: 0, totalCents: quote.cardsCents, lines: quote.lines.filter((l) => l.key === "cards") };
  });

  const holds = cart
    .filter((line) => Boolean(line.inventoryItemId))
    .map((line) => ({ item_id: line.inventoryItemId as string, quantity: line.quantity }));

  /**
   * Gives an abandoned attempt's stock back — and ONLY when the attempt has no Stripe session.
   *
   * The old catch-all released the holds for every failure after the reservation, including a
   * failure that happened once a payable session already existed (the cart write, the cookie): the
   * customer got a 502, the stock went back on the shelf, and the session Stripe was still showing
   * them could be paid for. A recorded session (from this request or an earlier one for the same
   * attempt) keeps its holds until Stripe reports it expired.
   */
  const releaseIfAbandoned = async () => {
    try {
      if (await findAttemptSessionId(body.idempotencyKey)) return;
    } catch (err) {
      // Cannot prove there is no session. Keep the hold; it lapses with its TTL.
      console.error("[checkout] could not check for an existing session before releasing holds", err);
      return;
    }
    await releaseInventoryHoldsForSession(body.idempotencyKey).catch((releaseError: unknown) => {
      console.error("[checkout] releasing holds failed", releaseError);
    });
  };

  /**
   * Take the stock holds FIRST, before any artwork is claimed or a Stripe session exists.
   *
   * `reserve_inventory_for_cart` holds every ready-made line in ONE transaction: the lines are
   * taken under the attempt's advisory lock in a stable order and the first one that cannot be held
   * rolls the whole thing back, so a two-line cart whose second piece just sold out never pins the
   * first. (It used to reserve line by line, so a partial hold could survive a crash until its TTL.)
   * It is keyed by the attempt id, so a retry of the same attempt only extends the TTL.
   *
   * The TTL is the session's lifetime PLUS a buffer (`holdMinutes()`). They used to be the same
   * number, but the hold is taken here — seconds before the Stripe session is created — so it
   * always ran out first, and a customer who paid in the last moments of their session bought
   * units that had already gone back on the shelf.
   */
  const reservation = await reserveInventoryForCart(body.idempotencyKey, holds, holdMinutes());
  if (!reservation.held) {
    const item = reservation.failedItemId ? await getInventoryItem(reservation.failedItemId).catch(() => null) : null;
    if (!item || !item.published || reservation.reason !== "insufficient_stock") {
      throw badRequest("That piece is no longer available", { items: "Item unavailable" });
    }
    const available = await availableUnits(item).catch(() => 0);
    throw new ApiError(
      409,
      available === 0
        ? `"${item.title}" just sold out.${item.waitlist_open ? " Join the waitlist and we'll tell you the moment it's back." : ""}`
        : `Only ${available} of "${item.title}" left — reduce the quantity to continue.`,
      "insufficient_stock"
    );
  }

  let sessionMayExist = false;
  try {
    /**
     * Resolve each line. A stock line needs NO artwork: the piece is already finished, and the
     * "Buy now" flow has nothing to upload. Forged lines claim their artwork for this attempt.
     */
    const lines: CheckoutLine[] = [];
    for (const [index, entry] of cart.entries()) {
      if (entry.inventoryItemId) {
        const item = stockItems.get(entry.inventoryItemId);
        if (!item) throw badRequest("That piece is no longer available", { items: "Item unavailable" });
        lines.push({
          quote: quotes[index],
          artwork: null,
          stock: {
            itemId: item.id,
            title: item.title,
            sku: item.sku,
            imageUrl: item.image_path ? publicUrl(GALLERY_BUCKET(), item.image_path) || null : null,
          },
        });
        continue;
      }
      // Non-stock line: the schema guarantees an artwork for it (see checkoutLineSchema).
      if (!entry.artworkId) throw badRequest("Artwork reference is missing. Go back to step 1", { artworkId: "Artwork reference is missing" });
      const artwork = await resolveArtworkForCheckout(entry.artworkId, { sessionKey: body.idempotencyKey });
      lines.push({ quote: quotes[index], artwork });
    }

    let session: Awaited<ReturnType<typeof createCheckoutSession>>;
    try {
      session = await createCheckoutSession({
        lines,
        customer: {
          email: body.email,
          name: body.name,
          phone: body.phone || null,
          address: {
            name: body.name,
            line1: body.line1,
            line2: body.line2 || null,
            city: body.city,
            state: body.state || null,
            postal: body.postal,
            country: body.country,
            phone: body.phone || null,
          },
        },
        consent: { acceptedAt: new Date().toISOString(), ipHash: await hashIp(ip).catch(() => null) },
        idempotencyKey: body.idempotencyKey,
        // The cart row records the holds so the webhook can attach them to the order it creates.
        inventory: holds,
      });
      sessionMayExist = true;
    } catch (err) {
      const message = (err as { message?: string }).message ?? "Stripe rejected the checkout request";
      const cause = err instanceof CheckoutSessionError ? err.cause : err;
      console.error("[checkout] session creation failed", err);
      await reportAlert({
        level: "error",
        title: "checkout session creation failed",
        detail: cause instanceof Error ? cause.message : message,
        context: { lines: lines.length, country: body.country, stripeMode: checkoutMode(), sessionMayExist: err instanceof CheckoutSessionError ? err.sessionMayExist : true },
        error: cause ?? err,
      });
      // An ambiguous failure (lost connection, 5xx) may still have produced a session.
      sessionMayExist = err instanceof CheckoutSessionError ? err.sessionMayExist : true;
      // The customer gets a plain sentence: Stripe's own error text can carry account and API detail.
      throw new ApiError(502, CHECKOUT_UNAVAILABLE, "stripe_error");
    }

    // Proof for the return page. httpOnly: script on the page can neither read nor forge it, and the
    // status endpoint compares its hash with the cart row before disclosing anything. Empty means
    // the row already holds a token this server cannot re-issue, so the cookie the browser has stays.
    if (session.returnToken) {
      try {
        const store = await cookies();
        store.set(checkoutReturnCookieName(session.sessionId), session.returnToken, {
          httpOnly: true,
          sameSite: "lax",
          secure: isProduction(),
          path: "/",
          maxAge: checkoutSessionMinutes() * 60 + 1800,
        });
      } catch (err) {
        // The session is live and the customer can pay. Failing the request here would leave a
        // payable session they never see; the order is confirmed by email either way.
        console.error("[checkout] could not set the return cookie", err);
        void reportAlert({
          level: "error",
          title: "checkout return cookie could not be set",
          detail: `session ${session.sessionId}`,
          context: { sessionId: session.sessionId },
          error: err,
        });
      }
    }

    return ok({ url: session.url, sessionId: session.sessionId });
  } catch (err) {
    // Nothing above leaves a payable session unaccounted for, so an attempt that never reached
    // Stripe must not leave stock pinned. Idempotent: a hold that was never taken releases nothing.
    if (!sessionMayExist) await releaseIfAbandoned();
    throw err;
  }
});
