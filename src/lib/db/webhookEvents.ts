import "server-only";
import { db, DbError } from "./client";

/**
 * Stripe webhook claim table access (`supabase/migrations/20261201000007_webhook_events.sql`).
 *
 * `claimStripeEvent` is the exactly-once gate: it returns true for exactly one caller per event id.
 * If the RPC is missing (a deployment that has not run the migration yet) we fall back to a plain
 * insert-with-on-conflict so webhook processing still works — degraded dedupe is better than a
 * webhook endpoint that 500s every delivery.
 */

export interface ClaimInput {
  eventId: string;
  type: string;
  apiVersion: string | null;
  objectId: string | null;
}

export async function claimStripeEvent(input: ClaimInput): Promise<boolean> {
  const { data, error } = await db().rpc("claim_stripe_event", {
    p_event_id: input.eventId,
    p_type: input.type,
    p_api_version: input.apiVersion,
    p_object_id: input.objectId,
  });

  if (error) {
    if (error.code === "42883" || error.code === "PGRST202") {
      // Function not deployed yet — degrade to the table-level guarantee.
      return claimViaInsert(input);
    }
    throw new DbError(`claimStripeEvent: ${error.message}`, error.code, error.hint, error.details);
  }
  return Boolean(data);
}

async function claimViaInsert(input: ClaimInput): Promise<boolean> {
  const { error } = await db().from("stripe_webhook_events").insert({
    id: input.eventId,
    type: input.type,
    api_version: input.apiVersion,
    object_id: input.objectId,
    status: "processing",
  });
  if (!error) return true;
  if (error.code === "23505") return false; // already claimed
  if (error.code === "42P01") return true; // table missing: process, don't block revenue
  throw new DbError(`claimStripeEvent: ${error.message}`, error.code, error.hint, error.details);
}

/**
 * Shippo delivery claim — the replay gate for carrier webhooks.
 *
 * Shippo's HMAC scheme carries a timestamp, so a captured delivery dies after the tolerance window.
 * The header schemes that predate it (`Authorization: Bearer`, `X-Shippo-Signature`) do not: the
 * same bytes could be sent again for as long as the secret was valid. `id` is the SHA-256 of the
 * exact body received, so the first delivery of a payload is processed and every later copy of it —
 * a replay, or Shippo's own retry after a network blip — is refused.
 *
 * Returns true for the first delivery, false for a replay. A database without the table (migration
 * not applied yet) processes rather than drops carrier updates: a missing replay gate must not stop
 * deliveries.
 */
export async function claimShippoEvent(id: string, event: string): Promise<boolean> {
  const { error } = await db().from("shippo_webhook_events").insert({ id, event });
  if (!error) return true;
  if (error.code === "23505") return false;
  if (error.code === "42P01") return true;
  throw new DbError(`claimShippoEvent: ${error.message}`, error.code, error.hint, error.details);
}

/** Releases a claim whose processing failed, so Shippo's retry is not swallowed as a duplicate. */
export async function releaseShippoEvent(id: string): Promise<void> {
  const { error } = await db().from("shippo_webhook_events").delete().eq("id", id);
  if (error && error.code !== "42P01") console.warn("[shippo-webhook] could not release the delivery claim", error.message);
}

export async function finishStripeEvent(eventId: string, ok: boolean, error?: string): Promise<void> {
  const { error: rpcError } = await db().rpc("finish_stripe_event", {
    p_event_id: eventId,
    p_ok: ok,
    p_error: error ?? null,
  });
  if (!rpcError) return;
  if (rpcError.code === "42883" || rpcError.code === "PGRST202") {
    await db()
      .from("stripe_webhook_events")
      .update({
        status: ok ? "done" : "failed",
        processed_at: new Date().toISOString(),
        last_error: ok ? null : (error ?? "unknown").slice(0, 1000),
      })
      .eq("id", eventId)
      .then(({ error: updateError }) => {
        if (updateError && updateError.code !== "42P01") console.warn("[webhook] could not record event outcome", updateError.message);
      });
    return;
  }
  throw new DbError(`finishStripeEvent: ${rpcError.message}`, rpcError.code, rpcError.hint, rpcError.details);
}
