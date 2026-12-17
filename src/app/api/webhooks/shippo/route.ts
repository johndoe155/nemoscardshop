import { z } from "zod";
import { createHmac } from "node:crypto";
import { requireKeys } from "@/lib/env";
import { secretsMatch, verifyShippoSignature } from "@/lib/shipping/webhookAuth";
import { findOrderByTracking } from "@/lib/db/orders";
import { applyCarrierEvent } from "@/lib/orders/service";
import type { ShippoTrack } from "@/lib/shipping/shippo";
import { ok, parse, route, unauthorized } from "@/lib/api/http";
import { claimShippoEvent, releaseShippoEvent } from "@/lib/db/webhookEvents";
import { sha256Hex } from "@/lib/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const payloadSchema = z.object({
  event: z.string().optional(),
  data: z
    .object({
      tracking_number: z.string().min(1).optional(),
      carrier: z.string().optional(),
      tracking_url_provider: z.string().nullable().optional(),
      tracking_status: z
        .object({
          status: z.string().optional(),
          status_details: z.string().nullable().optional(),
          status_date: z.string().nullable().optional(),
          location: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
    })
    .passthrough()
    .optional(),
});

/**
 * POST /api/webhooks/shippo
 *
 * Authentication. Shippo's "Track updated" webhook is unauthenticated by default; its docs offer
 * three controls: an inbound IP allowlist, a self-generated token in the query string, and HMAC.
 * HMAC (which authenticates the BODY, not just the caller) has to be requested from Shippo and takes
 * up to ten business days, so the endpoint accepts the header proofs below while that is pending.
 * Anyone who can satisfy one can forge delivery scans — and a forged "delivered" closes an order
 * without the parcel arriving.
 *
 * Accepted proofs, strongest first:
 *   1. `Shippo-Auth-Signature: t=<unix>,v1=<hex>` — Shippo's documented HMAC-SHA256 over
 *      `${t}.${rawBody}`, checked in constant time inside a 10-minute replay window.
 *   2. `X-Shippo-Signature: sha256=<hex>` — HMAC-SHA256 of the raw body with SHIPPO_WEBHOOK_SECRET.
 *      Not a Shippo header; it is what a small relay in front of the endpoint can add.
 *   3. `Authorization: Bearer <SHIPPO_WEBHOOK_SECRET>` — a custom header set in the Shippo dashboard.
 *      The `Bearer` scheme is required: a bare value in `Authorization` (which is what a `Basic` /
 *      `Digest` / vendor scheme would look like) is not a proof.
 *
 * The query-string token (`?token=`) is NOT accepted. It was Shippo's own mechanism and it is
 * deprecated there too: the secret lands in the dashboard, in proxy and access logs and in every
 * `Referer` leak, and a URL is the one credential that gets shared by accident. Move the secret to
 * one of the headers above.
 *
 * Replay. Only the first scheme binds a timestamp. The other two authenticate the caller, so a
 * captured delivery would otherwise be replayable for as long as the secret lives; every payload is
 * therefore claimed in `shippo_webhook_events` by the SHA-256 of its exact bytes and a second
 * delivery of the same bytes is ignored. A claim is released when processing fails, so Shippo's
 * retry still gets through.
 *
 * Payloads only ever ADD timeline events for a tracking number we already store — they can't move
 * money — and every event is deduplicated by state as well.
 */
export const POST = route(async (req) => {
  const { SHIPPO_WEBHOOK_SECRET } = requireKeys("Shippo webhooks", "SHIPPO_WEBHOOK_SECRET");

  // The raw body is needed for the HMAC, so read it once and parse from the string.
  const raw = await req.text();
  const shippoSignature = req.headers.get("shippo-auth-signature");
  const signature = req.headers.get("x-shippo-signature") ?? "";
  const bearerMatch = /^Bearer\s+(.+)$/i.exec((req.headers.get("authorization") ?? "").trim());
  const bearer = bearerMatch?.[1] ?? "";

  const signedOk = verifyShippoSignature(raw, shippoSignature, SHIPPO_WEBHOOK_SECRET);
  const relayHmac = signature.startsWith("sha256=") ? signature.slice(7) : signature;
  const hmacOk = secretsMatch(relayHmac, createHmac("sha256", SHIPPO_WEBHOOK_SECRET).update(raw, "utf8").digest("hex"));
  const bearerOk = secretsMatch(bearer, SHIPPO_WEBHOOK_SECRET);

  if (!signedOk && !hmacOk && !bearerOk) throw unauthorized();

  let parsedBody: unknown;
  try {
    parsedBody = raw ? JSON.parse(raw) : {};
  } catch {
    return ok({ received: true, ignored: true, reason: "malformed JSON" });
  }
  const payload = parse(payloadSchema, parsedBody);
  if (payload.event !== "track_updated" || !payload.data) return ok({ received: true, ignored: true, reason: "not a track update" });

  const track: ShippoTrack = payload.data;
  const trackingNumber = track.tracking_number;
  if (!trackingNumber) return ok({ received: true, ignored: true, reason: "no tracking number" });

  const order = await findOrderByTracking(trackingNumber);
  if (!order) return ok({ received: true, ignored: true, reason: "unknown tracking number" });
  if (track.carrier && order.shipping_carrier && track.carrier.toLowerCase() !== order.shipping_carrier.toLowerCase()) {
    return ok({ received: true, ignored: true, reason: "carrier mismatch" });
  }

  // Replay gate. The id is the SHA-256 of the exact bytes, so Shippo's retry and an attacker's copy
  // are the same delivery and only the first one is applied.
  const deliveryId = await sha256Hex(raw);
  if (!(await claimShippoEvent(deliveryId, payload.event))) {
    return ok({ received: true, ignored: true, reason: "duplicate delivery" });
  }

  let result: Awaited<ReturnType<typeof applyCarrierEvent>>;
  try {
    result = await applyCarrierEvent(order, track);
  } catch (err) {
    // Processing failed: give the claim back so Shippo's retry is not swallowed as a duplicate.
    await releaseShippoEvent(deliveryId);
    throw err;
  }
  return ok({ received: true, applied: result.applied, event: result.mapped?.type ?? null });
});
