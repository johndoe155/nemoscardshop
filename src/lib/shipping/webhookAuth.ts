import { createHmac } from "node:crypto";
import { timingSafeEqual } from "@/lib/tokens";

/**
 * Shippo webhook authentication — the documented scheme.
 *
 * Shippo publishes three controls for a webhook endpoint: an inbound IP allowlist, a self-generated
 * token in the query string, and HMAC. HMAC is the only one that authenticates the BODY, and it is
 * the one this module implements:
 *
 *   Shippo-Auth-Signature: t=<unix seconds>,v1=<hex>
 *   v1 = HMAC-SHA256(secret, `${t}.${rawBody}`)
 *
 * The signed string binds the timestamp to the body, so a captured delivery cannot be edited and
 * cannot be replayed outside the tolerance window. Shippo's own sample script compares with `!=`
 * (not timing-safe) and reads the body with `$(cat)` (which drops trailing newlines); both are fixed
 * here — the signature is checked against the exact bytes the route received, in constant time.
 *
 * HMAC has to be requested from Shippo (it takes up to ten business days), so until it is enabled the
 * shop relies on one of the header proofs in the route. This module is pure so it can be tested
 * against Shippo's published test vector without a network call.
 */

/** Replay window for the signed timestamp. Generous: carrier scans arrive in bursts, not on time. */
export const SHIPPO_SIGNATURE_TOLERANCE_SECONDS = 600;

export function signShippoPayload(secret: string, timestamp: number | string, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
}

export function verifyShippoSignature(
  rawBody: string,
  header: string | null | undefined,
  secret: string,
  options: { nowSeconds?: number; toleranceSeconds?: number } = {}
): boolean {
  if (!header || !secret) return false;

  const parts = new Map<string, string>();
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    parts.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  const timestamp = parts.get("t");
  const received = parts.get("v1")?.toLowerCase();
  if (!timestamp || !received || !/^\d{1,12}$/.test(timestamp)) return false;

  const tolerance = options.toleranceSeconds ?? SHIPPO_SIGNATURE_TOLERANCE_SECONDS;
  if (tolerance > 0) {
    const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    // A signature from the future is as wrong as one from the past.
    if (Math.abs(now - Number(timestamp)) > tolerance) return false;
  }

  const expected = signShippoPayload(secret, timestamp, rawBody);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

/** Constant-time equality for a shared secret sent verbatim (`Authorization: Bearer`, `?token=`). */
export function secretsMatch(received: string | null | undefined, expected: string | undefined): boolean {
  if (!received || !expected) return false;
  return received.length === expected.length && timingSafeEqual(received, expected);
}
