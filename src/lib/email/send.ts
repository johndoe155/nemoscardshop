import "server-only";
import { after } from "next/server";
import { enqueueEmail } from "@/lib/db/outbox";
import { flushEmailOutbox } from "@/lib/email/deliver";
import { SECRET_PLACEHOLDER } from "@/lib/crypto/secretBox";
import { isEmailConfigured } from "./client";
import {
  checkoutExpiredEmail,
  contactNotification,
  magicLinkEmail,
  newOrderNotification,
  newsletterConfirmation,
  orderCancelledEmail,
  orderConfirmation,
  orderDeliveredEmail,
  orderStageEmail,
  paymentFailedEmail,
  paymentFailedNotice,
  refundEmail,
  refundFailedEmail,
  shippingExceptionEmail,
  orderShippedEmail,
  partnershipAcknowledgement,
  partnershipNotification,
  waitlistConfirmation,
  type OrderEmailContext,
  type OrderEmailLine,
  type InquiryEmailContext,
} from "./templates";
import type { InquiryRow, OrderItemRow, OrderRow } from "@/lib/db/database.types";
import type { ShopSettings } from "@/lib/db/settings";
import { appUrl, env } from "@/lib/env";
import { FINISH_LABELS, SLAB_SPECS, formatCents, type FinishId, type SlabId } from "@/lib/pricing/catalog";
import { reportAlert } from "@/lib/observability";

/**
 * Transactional email — enqueue + deliver.
 *
 * NOTHING here sends inline any more. Each message is written to `email_outbox` under a stable
 * `dedupe_key` and then delivered by `flushEmailOutbox()`, which runs after the response has been
 * flushed to the client. Consequences that matter:
 *
 *   • A paid order produces exactly one confirmation + one internal notification, whether the
 *     webhook, the post-checkout poll or a retry got there first (`dedupe_key` is unique).
 *   • A Resend failure no longer disappears: the row stays `pending` and /api/cron/email
 *     keeps trying, and the admin can see + re-send it at /admin/messages.
 *   • Callers never await a third-party HTTP request on a customer's critical path.
 */

/** The customer-facing tracking link (order number + per-order capability token). */
export function trackUrlFor(order: Pick<OrderRow, "order_number" | "lookup_token">): string {
  return `${appUrl()}/track/${encodeURIComponent(order.order_number)}?k=${encodeURIComponent(order.lookup_token)}`;
}

/**
 * Unsubscribe links. Each audience has two:
 *
 *   • a PAGE a person lands on when they click the link in the email, and
 *   • an ENDPOINT the mail provider POSTs to for RFC 8058 one-click unsubscribe, which is what
 *     `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click` have to point at.
 *
 * `List-Unsubscribe` used to name the page, so every one-click attempt hit a GET-only route, got a
 * 405 and unsubscribed nobody.
 *
 * The token argument is interpolated raw so a caller can pass `SECRET_PLACEHOLDER` and keep the
 * token out of the stored message body (see `enqueueEmail`'s `secret`).
 */
export function newsletterUnsubscribeUrl(token: string): string {
  return `${appUrl()}/unsubscribe?token=${token}`;
}

export function newsletterOneClickUrl(token: string): string {
  return `${appUrl()}/api/newsletter/unsubscribe?token=${token}`;
}

export function waitlistUnsubscribeUrl(token: string): string {
  return `${appUrl()}/unsubscribe/waitlist?token=${token}`;
}

export function waitlistOneClickUrl(token: string): string {
  return `${appUrl()}/api/inventory/waitlist/unsubscribe?token=${token}`;
}

export function adminOrderUrl(orderId: string): string {
  return `${appUrl()}/admin/orders/${orderId}`;
}

/**
 * Schedule the outbox flush off the request's critical path.
 *
 * `after()` is only available inside a request scope. Everything that enqueues mail is called from
 * a route handler / server component today, but a script or a future worker could call it too — so
 * this degrades to a plain fire-and-forget flush instead of throwing.
 */
function deliverSoon(): void {
  const run = () => {
    flushEmailOutbox().catch((err) => {
      void reportAlert({ level: "error", title: "email outbox flush failed", error: err });
    });
  };
  try {
    after(run);
  } catch {
    run();
  }
}

/** True when mail will actually leave the building (false in a fresh local checkout). */
export function emailDeliveryConfigured(): boolean {
  return isEmailConfigured();
}

function itemLines(items: OrderItemRow[]): OrderEmailLine[] {
  return items.map((i) => ({
    title: i.title,
    detail: `${FINISH_LABELS[i.finish as FinishId] ?? i.finish}${i.finish === "base" && i.sub_finish && i.sub_finish !== "plain" ? ` • ${i.sub_finish}` : ""} • ${SLAB_SPECS[i.slab as SlabId]?.label ?? i.slab} slab`,
    quantity: i.quantity,
    amountCents: i.total_cents,
  }));
}

export function orderEmailContext(order: OrderRow, items: OrderItemRow[], settings: ShopSettings): OrderEmailContext {
  return {
    orderNumber: order.order_number,
    customerName: order.customer_name,
    email: order.email,
    items: itemLines(items),
    subtotalCents: order.subtotal_cents,
    shippingCents: order.shipping_cents,
    taxCents: order.tax_cents,
    totalCents: order.total_cents,
    trackUrl: trackUrlFor(order),
    estimatedShipBy: order.production_due_at,
    productionDaysMin: settings.productionDaysMin,
    productionDaysMax: settings.productionDaysMax,
    supportEmail: settings.supportEmail,
  };
}

/* ── Order lifecycle ────────────────────────────────────────────────────────── */

/**
 * The receipt. `dedupeKey` is derived from the order, so webhook / poll / manual re-send can all
 * call this and exactly one email is queued.
 */
export async function sendOrderConfirmation(order: OrderRow, items: OrderItemRow[], settings: ShopSettings): Promise<void> {
  const msg = orderConfirmation(orderEmailContext(order, items, settings));
  await enqueueEmail({
    dedupeKey: `order_confirmation:${order.order_number}`,
    to: order.email,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: settings.supportEmail,
    kind: "order_confirmation",
    orderId: order.id,
  });
  deliverSoon();
}

export async function sendNewOrderNotification(order: OrderRow, items: OrderItemRow[]): Promise<void> {
  const msg = newOrderNotification({
    orderNumber: order.order_number,
    customerName: order.customer_name,
    email: order.email,
    totalCents: order.total_cents,
    items: itemLines(items),
    adminUrl: adminOrderUrl(order.id),
  });
  await enqueueEmail({
    dedupeKey: `order_admin_notice:${order.order_number}`,
    to: env().ADMIN_NOTIFY_EMAIL,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    kind: "order_admin_notice",
    orderId: order.id,
  });
  deliverSoon();
}

export async function sendOrderStageEmail(stage: "in_design" | "in_production", order: OrderRow, items: OrderItemRow[], settings: ShopSettings): Promise<void> {
  const msg = orderStageEmail(orderEmailContext(order, items, settings), stage);
  await enqueueEmail({
    dedupeKey: `order_stage:${order.order_number}:${stage}`,
    to: order.email,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: settings.supportEmail,
    kind: `order_${stage}`,
    orderId: order.id,
  });
  deliverSoon();
}

export async function sendOrderShippedEmail(order: OrderRow, items: OrderItemRow[], settings: ShopSettings): Promise<void> {
  const ctx = orderEmailContext(order, items, settings);
  const msg = orderShippedEmail({ ...ctx, carrier: order.shipping_carrier, trackingNumber: order.tracking_number, trackingUrl: order.tracking_url });
  await enqueueEmail({
    // Keyed on the tracking number: a corrected label legitimately sends a second, accurate email.
    dedupeKey: `order_shipped:${order.order_number}:${order.tracking_number ?? "manual"}`,
    to: order.email,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: settings.supportEmail,
    kind: "order_shipped",
    orderId: order.id,
  });
  deliverSoon();
}

export async function sendOrderDeliveredEmail(order: OrderRow, items: OrderItemRow[], settings: ShopSettings): Promise<void> {
  const msg = orderDeliveredEmail(orderEmailContext(order, items, settings));
  await enqueueEmail({
    dedupeKey: `order_delivered:${order.order_number}`,
    to: order.email,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: settings.supportEmail,
    kind: "order_delivered",
    orderId: order.id,
  });
  deliverSoon();
}

export async function sendShippingExceptionEmail(order: OrderRow, items: OrderItemRow[], settings: ShopSettings, detail: string | null): Promise<void> {
  const msg = shippingExceptionEmail({ ...orderEmailContext(order, items, settings), detail, trackingUrl: order.tracking_url });
  await enqueueEmail({
    // A parcel can hit more than one exception; keep them 90 minutes apart instead of one per scan.
    dedupeKey: `order_exception:${order.order_number}:${new Date().toISOString().slice(0, 13)}`,
    to: order.email,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: settings.supportEmail,
    kind: "order_exception",
    orderId: order.id,
  });
  deliverSoon();
}

export async function sendPaymentFailedEmail(order: OrderRow, settings: ShopSettings): Promise<void> {
  const msg = paymentFailedEmail({
    orderNumber: order.order_number,
    customerName: order.customer_name,
    totalCents: order.total_cents,
    supportEmail: settings.supportEmail,
  });
  await enqueueEmail({
    dedupeKey: `payment_failed:${order.order_number}`,
    to: order.email,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: settings.supportEmail,
    kind: "payment_failed",
    orderId: order.id,
  });
  deliverSoon();
}

/**
 * `refundedCents` is the CUMULATIVE amount refunded on the order after this refund. Using it as the
 * key means the manual-refund path and the `charge.refunded` webhook produce the identical
 * dedupe_key for the same money movement — so the customer gets one email, not two.
 */
export async function sendRefundEmail(order: OrderRow, settings: ShopSettings, amountCents: number | null, refundedCents?: number): Promise<void> {
  const cumulative = refundedCents ?? Math.max(0, order.refunded_cents ?? 0);
  const msg = refundEmail({
    orderNumber: order.order_number,
    customerName: order.customer_name,
    totalCents: order.total_cents,
    supportEmail: settings.supportEmail,
    amountCents,
  });
  await enqueueEmail({
    dedupeKey: `refund:${order.order_number}:${cumulative}`,
    to: order.email,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: settings.supportEmail,
    kind: "refund",
    orderId: order.id,
  });
  deliverSoon();
}

export async function sendOrderCancelledEmail(order: OrderRow, settings: ShopSettings, reason: string | null | undefined): Promise<void> {
  const msg = orderCancelledEmail({ orderNumber: order.order_number, customerName: order.customer_name, supportEmail: settings.supportEmail, reason: reason ?? null });
  await enqueueEmail({
    dedupeKey: `order_cancelled:${order.order_number}`,
    to: order.email,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: settings.supportEmail,
    kind: "order_cancelled",
    orderId: order.id,
  });
  deliverSoon();
}

/* ── Forms ──────────────────────────────────────────────────────────────────── */

export function inquiryContext(row: InquiryRow): InquiryEmailContext {
  return {
    id: row.id,
    projectName: row.project_name,
    collectionSize: row.collection_size,
    intendedUse: row.intended_use,
    budgetRange: row.budget_range,
    timeline: row.timeline,
    collectionLink: row.collection_link,
    email: row.email,
    xHandle: row.x_handle,
    message: row.message,
  };
}

export async function sendPartnershipEmails(row: InquiryRow, settings: ShopSettings): Promise<void> {
  const ctx = inquiryContext(row);
  const ack = partnershipAcknowledgement({ projectName: row.project_name, responseHours: settings.partnershipResponseHours, supportEmail: settings.supportEmail });
  const notify = partnershipNotification({ inquiry: ctx, adminUrl: `${appUrl()}/admin/partnerships` });
  await Promise.all([
    enqueueEmail({
      dedupeKey: `partnership_ack:${row.id}`,
      to: row.email,
      subject: ack.subject,
      html: ack.html,
      text: ack.text,
      replyTo: settings.supportEmail,
      kind: "partnership_ack",
    }),
    enqueueEmail({
      dedupeKey: `partnership_notice:${row.id}`,
      to: env().ADMIN_NOTIFY_EMAIL,
      subject: notify.subject,
      html: notify.html,
      text: notify.text,
      replyTo: row.email,
      kind: "partnership_notice",
    }),
  ]);
  deliverSoon();
}

export async function sendContactNotification(m: { id: string; name: string; email: string; order_number: string | null; subject: string | null; message: string }): Promise<void> {
  const msg = contactNotification({
    name: m.name,
    email: m.email,
    orderNumber: m.order_number,
    subject: m.subject,
    message: m.message,
    // The messages inbox lives at /admin/messages — this used to link to /admin?tab=messages,
    // a query string nothing ever read, so the email link went nowhere.
    adminUrl: `${appUrl()}/admin/messages`,
  });
  await enqueueEmail({
    dedupeKey: `contact_notice:${m.id}`,
    to: env().ADMIN_NOTIFY_EMAIL,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: m.email,
    kind: "contact_notice",
  });
  deliverSoon();
}

/**
 * Double opt-in confirmation. Keyed on the token hash: each subscribe attempt mints a fresh token,
 * so asking for a new link always sends a new email, while a retried request never doubles up.
 *
 * The long-lived unsubscribe token is passed as the outbox `secret`: the stored body and the
 * `List-Unsubscribe` header carry the placeholder, and the token itself only exists in memory at
 * delivery time.
 */
export async function sendNewsletterConfirmation(input: { to: string; confirmUrl: string; unsubscribeToken: string; tokenHash: string }): Promise<void> {
  const msg = newsletterConfirmation({
    confirmUrl: input.confirmUrl,
    unsubscribeUrl: newsletterUnsubscribeUrl(SECRET_PLACEHOLDER),
    oneClickUrl: newsletterOneClickUrl(SECRET_PLACEHOLDER),
  });
  await enqueueEmail({
    dedupeKey: `newsletter_confirm:${input.tokenHash}`,
    to: input.to,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    headers: msg.headers,
    kind: "newsletter_confirm",
    secret: input.unsubscribeToken,
  });
  deliverSoon();
}

/**
 * Admin sign-in link.
 *
 * The URL is a live 15-minute credential. It used to be stored verbatim in `email_outbox.html` and
 * `text_body` (kept for retries and shown in the admin messages screen), so anyone who could read
 * that table — a backup, a support tool, a leaked service-role key — could sign in as an owner.
 * The body now carries a placeholder and the URL is sealed; it is substituted at delivery and the
 * sealed copy is cleared the moment the message is sent or given up on.
 */
export async function sendMagicLink(to: string, url: string, ttlMinutes: number, tokenHash: string): Promise<void> {
  const msg = magicLinkEmail({ url: SECRET_PLACEHOLDER, email: to, ttlMinutes });
  await enqueueEmail({
    dedupeKey: `magic_link:${tokenHash}`,
    to,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    // Sign-in links are security-sensitive mail: retry hard, and alert loudly if it never lands.
    kind: "magic_link",
    secret: url,
  });
  deliverSoon();
}

/**
 * Waitlist acknowledgement. Deliberately a plain confirmation with no marketing consent implied —
 * asking to be told about one item is not subscribing to a newsletter, so this address never enters
 * `email_subscribers` from here.
 *
 * It does carry a working opt-out (page link + one-click header), because "we'll email you the
 * moment it's back" is a promise the recipient must be able to withdraw.
 */
export async function sendWaitlistConfirmation(itemTitle: string, to: string, unsubscribeToken: string): Promise<void> {
  const message = waitlistConfirmation({
    itemTitle,
    email: to,
    supportEmail: supportAddress(),
    unsubscribeUrl: waitlistUnsubscribeUrl(SECRET_PLACEHOLDER),
    oneClickUrl: waitlistOneClickUrl(SECRET_PLACEHOLDER),
  });
  await enqueueEmail({
    dedupeKey: `waitlist:${to.toLowerCase()}:${slugFor(itemTitle)}`,
    to,
    subject: message.subject,
    html: message.html,
    text: message.text,
    headers: message.headers,
    kind: "waitlist",
    secret: unsubscribeToken,
  });
  deliverSoon();
}

/**
 * A payment that failed before an order existed. There is no order row to hang this on — the
 * address comes from Stripe — so the caller supplies the dedupe key (one per payment intent /
 * session).
 */
export async function sendPaymentFailedNotice(input: { to: string; reason: string; dedupeKey: string }): Promise<void> {
  const msg = paymentFailedNotice({ reason: input.reason, retryUrl: `${appUrl()}/#forge`, supportEmail: supportAddress() });
  await enqueueEmail({
    dedupeKey: input.dedupeKey,
    to: input.to,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    kind: "payment_failed",
  });
  deliverSoon();
}

/** A checkout session that timed out. One note per session, never a follow-up campaign. */
export async function sendCheckoutExpiredNotice(input: { to: string; dedupeKey: string }): Promise<void> {
  const msg = checkoutExpiredEmail({ retryUrl: `${appUrl()}/#forge`, supportEmail: supportAddress() });
  await enqueueEmail({
    dedupeKey: input.dedupeKey,
    to: input.to,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    kind: "checkout_expired",
  });
  deliverSoon();
}

/** Stripe could not send a refund back. The customer has to hear it from us, not from their bank. */
export async function sendRefundFailedEmail(order: OrderRow, settings: ShopSettings, amountCents: number, reason: string, refundId: string): Promise<void> {
  const msg = refundFailedEmail({
    orderNumber: order.order_number,
    customerName: order.customer_name,
    supportEmail: settings.supportEmail,
    amountCents,
    reason,
  });
  await enqueueEmail({
    dedupeKey: `refund_failed:${refundId}`,
    to: order.email,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: settings.supportEmail,
    kind: "refund_failed",
    orderId: order.id,
  });
  deliverSoon();
}

function slugFor(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

function supportAddress(): string {
  return env().SUPPORT_EMAIL;
}

export { formatCents };
