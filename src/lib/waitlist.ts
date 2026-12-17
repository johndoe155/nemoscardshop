import "server-only";
import { after } from "next/server";
import { db, DbError } from "@/lib/db/client";
import { enqueueEmail } from "@/lib/db/outbox";
import { flushEmailOutbox } from "@/lib/email/deliver";
import { backInStock } from "@/lib/email/templates";
import { waitlistOneClickUrl, waitlistUnsubscribeUrl } from "@/lib/email/send";
import { SECRET_PLACEHOLDER, openSecret } from "@/lib/crypto/secretBox";
import { newWaitlistToken, storeWaitlistTokens } from "@/lib/db/inventory";
import { appUrl, env } from "@/lib/env";
import { reportAlert } from "@/lib/observability";

/**
 * "It's back" — the announcement the waitlist has always promised.
 *
 * A sold-out item collects addresses on `inventory_waitlist`. Until now nothing ever emailed them:
 * the confirmation said "we'll tell you the moment it's back", `markWaitlistNotified` existed with
 * no callers, and the row's only state was `notified_at is null`. This module runs the sweep.
 *
 * The rules (pinned in tests/waitlist-announce.test.ts):
 *   • recipients = never notified, PLUS anyone notified before the item last sold out (they joined
 *     again after the previous restock);
 *   • one email per normalised address, however many times it signed up;
 *   • the notification is STAMPED before the sweep can be re-run, so a crash mid-sweep cannot
 *     double-send;
 *   • `notified_kind` distinguishes a back-in-stock announcement from the join confirmation.
 */

export const RESTOCK_KIND = "back_in_stock" as const;

export interface WaitlistRow {
  id: string;
  email: string;
  notifiedAt: string | null;
  notifiedKind: string | null;
  createdAt: string;
  /**
   * Sealed opt-out token for this row (see `src/lib/crypto/secretBox.ts`). Optional so the pure
   * selection helpers above stay usable — and testable — without it.
   */
  tokenSealed?: string | null;
}

/**
 * Who to email when an item comes back.
 *
 * `lastSoldOutAt` is the pivot: someone notified on 1 Nov was told about the restock that then sold
 * out on 2 Nov; if they never re-joined they are not waiting any more, but the row looks identical
 * to a never-notified one. Only rows notified strictly BEFORE the last sell-out (plus rows never
 * notified) are pending.
 */
export function pendingAnnouncements(rows: WaitlistRow[], lastSoldOutAt: Date | null): WaitlistRow[] {
  return rows.filter((row) => {
    if (!row.notifiedAt) return true;
    if (!lastSoldOutAt) return false;
    return new Date(row.notifiedAt) < lastSoldOutAt;
  });
}

/** One personalised email per address, deduped on the normalised form. */
export function uniqueRecipients(rows: WaitlistRow[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    const key = row.email.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/**
 * The dedupe key for one announcement.
 *
 * It includes the sell-out timestamp, NOT just email+item: the old `waitlist:<email>:<slug>` key was
 * unique forever, so a second restock could never send a second email through the outbox. A new
 * sell-out is a new message.
 */
export function restockDedupeKey(email: string, itemId: string, lastSoldOutAt: Date): string {
  const stamp = Math.floor(lastSoldOutAt.getTime() / 1000);
  return `waitlist_restock:${itemId}:${stamp}:${email.trim().toLowerCase()}`;
}

function toRow(raw: Record<string, unknown>): WaitlistRow {
  return {
    id: String(raw.id),
    email: String(raw.email),
    notifiedAt: (raw.notified_at as string | null) ?? null,
    notifiedKind: (raw.notified_kind as string | null) ?? null,
    createdAt: String(raw.created_at),
    tokenSealed: (raw.unsubscribe_token_sealed as string | null) ?? null,
  };
}

/** Every still-pending row for an item (never notified, or notified before the last sell-out). */
export async function listPendingWaitlist(itemId: string, lastSoldOutAt: Date | null): Promise<WaitlistRow[]> {
  const { data, error } = await db()
    .from("inventory_waitlist")
    .select("id, email, notified_at, notified_kind, created_at, unsubscribe_token_sealed")
    .eq("item_id", itemId)
    .is("unsubscribed_at", null)
    .order("created_at", { ascending: true });
  if (error) throw new DbError(error.message, error.code, error.hint);
  return pendingAnnouncements((data ?? []).map(toRow), lastSoldOutAt);
}

/** Stamps the rows as told (idempotent: same inputs → same rows). */
export async function stampWaitlistAnnounced(itemId: string, emails: string[], at: Date, kind: string = RESTOCK_KIND): Promise<void> {
  if (emails.length === 0) return;
  const { error } = await db()
    .from("inventory_waitlist")
    .update({ notified_at: at.toISOString(), notified_kind: kind })
    .eq("item_id", itemId)
    .in("email", emails);
  if (error) throw new DbError(error.message, error.code, error.hint);
}

export interface RestockResult {
  itemId: string;
  title: string;
  recipients: number;
  queued: number;
}

/**
 * Announces ONE item's restock to everyone still waiting.
 *
 * Order matters: queue every email, stamp the rows, then flush. Stamping before the flush means a
 * crash between the two cannot re-send (the emails are already in the outbox with stable dedupe
 * keys); a failure to queue leaves the rows unstamped so the next sweep retries them.
 *
 * Every email carries a working opt-out — a visible link and the RFC 8058 one-click header — and
 * the token behind it is the same one the person's join confirmation used, so an older email's
 * link keeps working. The token is sealed in the outbox rather than written into the stored body.
 */
export async function announceRestock(item: { id: string; title: string; slug: string }): Promise<RestockResult> {
  const { data: meta, error: metaError } = await db()
    .from("inventory_items")
    .select("last_sold_out_at")
    .eq("id", item.id)
    .maybeSingle();
  if (metaError) throw new DbError(metaError.message, metaError.code, metaError.hint);
  const lastSoldOutAt = meta?.last_sold_out_at ? new Date(meta.last_sold_out_at as string) : null;

  const pending = await listPendingWaitlist(item.id, lastSoldOutAt);
  const recipients = uniqueRecipients(pending);
  if (recipients.length === 0) return { itemId: item.id, title: item.title, recipients: 0, queued: 0 };

  // One opt-out token per address. Rows created before opt-out existed have none: mint one and
  // store it so this email and every later one share it.
  const tokens = new Map<string, string>();
  const minted: { email: string; hash: string; sealed: string | null }[] = [];
  for (const email of recipients) {
    const sealed = pending.find((row) => row.email.trim().toLowerCase() === email)?.tokenSealed ?? null;
    let token = await openSecret(sealed);
    if (!token) {
      const fresh = await newWaitlistToken();
      token = fresh.token;
      minted.push({ email, hash: fresh.hash, sealed: fresh.sealed });
    }
    tokens.set(email, token);
  }
  if (minted.length > 0) {
    await storeWaitlistTokens(item.id, minted).catch((err: unknown) => {
      // The token still works for this email (it is in the link); only a later email would have to
      // mint another one, so this must not abort the announcement.
      console.warn("[waitlist] could not store freshly minted opt-out tokens", err);
    });
  }

  const at = new Date();
  const shopUrl = `${appUrl()}/shop`;
  let queued = 0;
  for (const email of recipients) {
    const message = backInStock({
      itemTitle: item.title,
      itemUrl: shopUrl,
      supportEmail: env().SUPPORT_EMAIL,
      unsubscribeUrl: waitlistUnsubscribeUrl(SECRET_PLACEHOLDER),
      oneClickUrl: waitlistOneClickUrl(SECRET_PLACEHOLDER),
    });
    const row = await enqueueEmail({
      // A null `lastSoldOutAt` means the item is back but never registered a sell-out (stock was
      // raised before the trigger shipped) — key on the day so a manual re-announce is still
      // de-duplicated within it.
      dedupeKey: lastSoldOutAt
        ? restockDedupeKey(email, item.id, lastSoldOutAt)
        : `waitlist_restock:${item.id}:${at.toISOString().slice(0, 10)}:${email}`,
      to: email,
      subject: message.subject,
      html: message.html,
      text: message.text,
      headers: message.headers,
      kind: "waitlist",
      secret: tokens.get(email) ?? null,
    });
    if (row) queued += 1;
  }

  await stampWaitlistAnnounced(item.id, recipients, at);
  flushSoon(item.title);

  return { itemId: item.id, title: item.title, recipients: recipients.length, queued };
}

/**
 * Delivers the queued announcements WITHOUT making the caller wait.
 *
 * A long waitlist can be dozens of emails; an owner cancelling an order (or nudging a stock
 * counter) should not watch a spinner while each one is handed to the provider. The rows are
 * already durable in the outbox, so the email cron is the backstop if this never runs.
 */
function flushSoon(title: string): void {
  const run = () => {
    flushEmailOutbox({ limit: 50 }).catch((err: unknown) => {
      void reportAlert({ level: "error", title: "restock emails queued but flush failed", detail: title, error: err });
    });
  };
  try {
    after(run);
  } catch {
    run();
  }
}
