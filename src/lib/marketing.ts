import "server-only";
import { createHash } from "node:crypto";
import { appUrl, env, hasKeys } from "@/lib/env";
import { markSubscriberSynced, markSubscriberUnsynced } from "@/lib/db/subscribers";
import { reportAlert } from "@/lib/observability";

/**
 * Optional push of a subscriber into the marketing tool — Klaviyo or Mailchimp.
 *
 * Without credentials the `email_subscribers` table is the only store (export from
 * /admin/subscribers). Failures never block confirmation: the row is already `confirmed`. But a
 * failure is no longer just logged — it is stored on the subscriber row so the email cron
 * can retry it, because "we confirmed them in our database but never told Klaviyo" means the
 * customer never receives the newsletter they asked for.
 */

export interface SyncResult {
  provider: "klaviyo" | "mailchimp" | null;
  ok: boolean;
  error?: string;
}

export function marketingProvider(): SyncResult["provider"] {
  if (hasKeys("KLAVIYO_API_KEY", "KLAVIYO_LIST_ID")) return "klaviyo";
  if (hasKeys("MAILCHIMP_API_KEY", "MAILCHIMP_SERVER_PREFIX", "MAILCHIMP_LIST_ID")) return "mailchimp";
  return null;
}

export function marketingConfigured(): boolean {
  return marketingProvider() !== null;
}

/**
 * Push the subscriber's current state to the provider.
 *
 * `subscribe: false` performs a suppression (unsubscribe) instead of a list join — this is what
 * makes an unsubscribe actually propagate. Before, the link only flipped a local row and the person
 * kept receiving the next campaign.
 */
export async function syncSubscriberToProvider(
  subscriberId: string,
  email: string,
  options: { subscribe?: boolean } = {}
): Promise<SyncResult> {
  const provider = marketingProvider();
  if (!provider) return { provider: null, ok: true };
  const subscribe = options.subscribe ?? true;

  let ok = false;
  let error: string | undefined;
  try {
    if (provider === "klaviyo") ok = await pushKlaviyo(email, subscribe);
    else ok = await pushMailchimp(email, subscribe);
  } catch (err) {
    error = (err as Error).message;
    await reportAlert({
      level: "warning",
      title: `marketing sync threw (${provider})`,
      detail: `${subscribe ? "subscribe" : "unsubscribe"} ${email}: ${error}`,
      context: { subscriberId },
    });
  }
  if (!ok && !error) error = "provider rejected the request";

  if (ok) {
    await markSubscriberSynced(subscriberId, provider).catch(() => undefined);
  } else {
    await markSubscriberUnsynced(subscriberId, `${subscribe ? "subscribe" : "unsubscribe"}: ${error ?? "rejected"}`).catch(() => undefined);
    await reportAlert({
      level: "warning",
      title: `marketing sync failed (${provider})`,
      detail: `${subscribe ? "subscribe" : "unsubscribe"} ${email}: ${error}`,
      context: { subscriberId },
    });
  }
  return { provider, ok, error };
}

/**
 * Klaviyo: one bulk-subscribe job per call. Unsubscribing uses the bulk-UNsubscribe endpoint, which
 * is the only way to remove a profile from a list without deleting the profile itself (the GDPR
 * requirement is "stop mailing", not "erase" — the suppression record must survive).
 */
async function pushKlaviyo(email: string, subscribe: boolean): Promise<boolean> {
  const e = env();
  const endpoint = subscribe
    ? "https://a.klaviyo.com/api/profile-subscription-bulk-create-jobs"
    : "https://a.klaviyo.com/api/profile-subscription-bulk-delete-jobs";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Klaviyo-API-Key ${e.KLAVIYO_API_KEY}`,
      "Content-Type": "application/json",
      revision: "2024-10-15",
      accept: "application/json",
    },
    body: JSON.stringify({
      data: {
        type: "profile-subscription-bulk-create-job",
        attributes: {
          list_id: e.KLAVIYO_LIST_ID,
          ...(subscribe ? {} : { emails: [email.toLowerCase()] }),
          profiles: { data: [{ type: "profile", attributes: { email: email.toLowerCase() } }] },
        },
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Klaviyo ${res.status}: ${body.slice(0, 200)}`);
  }
  return true;
}

/** Mailchimp: PUT the member record. `unsubscribed` is the suppression status; the member is kept. */
async function pushMailchimp(email: string, subscribe: boolean): Promise<boolean> {
  const e = env();
  const hash = createHash("md5").update(email.toLowerCase()).digest("hex");
  const auth = Buffer.from(`any:${e.MAILCHIMP_API_KEY}`).toString("base64");
  const res = await fetch(`https://${e.MAILCHIMP_SERVER_PREFIX}.api.mailchimp.com/3.0/lists/${e.MAILCHIMP_LIST_ID}/members/${hash}`, {
    method: "PUT",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      email_address: email.toLowerCase(),
      status_if_new: subscribe ? "subscribed" : "unsubscribed",
      ...(subscribe ? {} : { status: "unsubscribed" }),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  // 400 "forgotten email" / 404 are terminal for this address; anything else is retryable.
  if (!res.ok && res.status !== 404) {
    const body = await res.text().catch(() => "");
    throw new Error(`Mailchimp ${res.status}: ${body.slice(0, 200)}`);
  }
  return true;
}

/** Link to the subscriber admin screen, used in alert context. */
export function subscriberAdminUrl(): string {
  return `${appUrl()}/admin/subscribers`;
}
