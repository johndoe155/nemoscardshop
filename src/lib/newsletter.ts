import "server-only";
import { confirmSubscriber, unsubscribeByEmail, unsubscribeByToken } from "@/lib/db/subscribers";
import { syncSubscriberToProvider } from "@/lib/marketing";
import { writeAudit } from "@/lib/db/audit";
import { reportAlert } from "@/lib/observability";
import { sha256Hex } from "@/lib/tokens";

/**
 * Newsletter double opt-in and unsubscribe, shared by the link a person clicks (GET) and the
 * one-click POST a mail provider makes.
 *
 * The database stores only the SHA-256 of each token; the links carry the RAW token. The route used
 * to hand the raw token straight to the lookups, so nothing ever matched: no confirmation link
 * worked (nobody could ever subscribe, and the marketing sync never ran) and every unsubscribe link
 * answered "invalid or expired". Hashing happens here, once, so neither path can forget it.
 */

export type UnsubscribeSource = "email_link" | "one_click" | "admin";

export interface NewsletterActionResult {
  ok: boolean;
  status: "confirmed" | "unsubscribed";
  /** True when this token had already been used (second click, provider retry). */
  already: boolean;
  email: string | null;
  /** True when we recorded the change locally but the marketing provider did not acknowledge it. */
  providerSyncFailed: boolean;
}

export async function confirmNewsletter(rawToken: string): Promise<NewsletterActionResult> {
  const result = await confirmSubscriber(await sha256Hex(rawToken));
  if (result.kind === "invalid") return { ok: false, status: "confirmed", already: false, email: null, providerSyncFailed: false };

  let providerSyncFailed = false;
  if (result.kind === "confirmed") {
    // A provider failure must NOT fail the confirmation: the subscriber is recorded locally and
    // the sync is retried by the email job.
    const sync = await syncSubscriberToProvider(result.subscriber.id, result.email, { subscribe: true });
    await writeAudit({
      actor: null,
      action: "newsletter.confirm",
      entityType: "subscriber",
      entityId: result.subscriber.id,
      entityLabel: result.email,
      after: { status: "confirmed", provider: sync.provider, provider_ok: sync.ok },
      ipHash: null,
    });
    if (!sync.ok && sync.error) {
      providerSyncFailed = true;
      await reportAlert({
        level: "warning",
        title: "newsletter confirmation did not reach the marketing provider",
        detail: `${result.email}: ${sync.error}`,
        context: { subscriberId: result.subscriber.id, provider: sync.provider },
      });
    }
  }

  return { ok: true, status: "confirmed", already: result.kind === "already_confirmed", email: result.email, providerSyncFailed };
}

export async function unsubscribeNewsletter(rawToken: string, source: UnsubscribeSource): Promise<NewsletterActionResult> {
  const result = await unsubscribeByToken(await sha256Hex(rawToken), source);
  if (result.kind === "invalid") return { ok: false, status: "unsubscribed", already: false, email: null, providerSyncFailed: false };

  let providerSyncFailed = false;
  if (result.kind === "unsubscribed") {
    // Propagate to the marketing provider so the person really stops receiving campaigns. A failure
    // is logged + retried by cron; the local suppression is already written, which is what our own
    // mailings consult.
    const sync = await syncSubscriberToProvider(result.subscriber.id, result.email, { subscribe: false });
    await writeAudit({
      actor: null,
      action: "newsletter.unsubscribe",
      entityType: "subscriber",
      entityId: result.subscriber.id,
      entityLabel: result.email,
      after: { status: "unsubscribed", provider: sync.provider, provider_ok: sync.ok, source },
      ipHash: null,
    });
    if (!sync.ok && sync.error) {
      providerSyncFailed = true;
      await reportAlert({
        level: "warning",
        title: "newsletter unsubscribe did not reach the marketing provider",
        detail: `${result.email}: ${sync.error}`,
        context: { subscriberId: result.subscriber.id, provider: sync.provider },
      });
    }
  }

  return { ok: true, status: "unsubscribed", already: result.kind === "already_unsubscribed", email: result.email, providerSyncFailed };
}

/**
 * Suppresses an address on an admin's instruction (a complaint, a hard bounce, somebody who keeps
 * signing up after unsubscribing).
 *
 * Same effect as the link in the email — the row is flipped to `unsubscribed` with
 * `unsubscribe_source = "admin"` and the suppression is pushed to the marketing provider so the
 * next campaign really skips them — but addressed by email instead of by token. Idempotent, and it
 * never deletes the row: the suppression record is the proof that we honoured the request.
 */
export async function suppressSubscriber(email: string): Promise<NewsletterActionResult> {
  const result = await unsubscribeByEmail(email, "admin");
  if (result.kind === "invalid") return { ok: false, status: "unsubscribed", already: false, email: null, providerSyncFailed: false };

  let providerSyncFailed = false;
  if (result.kind === "unsubscribed") {
    const sync = await syncSubscriberToProvider(result.subscriber.id, result.email, { subscribe: false });
    if (!sync.ok && sync.error) {
      providerSyncFailed = true;
      await reportAlert({
        level: "warning",
        title: "admin suppression did not reach the marketing provider",
        detail: `${result.email}: ${sync.error}`,
        context: { subscriberId: result.subscriber.id, provider: sync.provider },
      });
    }
  }
  return { ok: true, status: "unsubscribed", already: result.kind === "already_unsubscribed", email: result.email, providerSyncFailed };
}
