import { appUrl } from "@/lib/env";
import { formatCents } from "@/lib/pricing/catalog";

/**
 * Transactional email templates — inline-styled HTML (email clients strip <style>) plus a plain
 * text alternative. Visual language mirrors the site: near-black surfaces, cream copy, orange
 * labels, sharp corners.
 *
 * There are no images: headings, labels, row names and buttons are all live text.
 *   • Clients that support web fonts (Apple Mail, iOS Mail, Thunderbird…) load the site's own font
 *     files through fontFaces() and show Syne / Manrope / Mona Sans exactly as the site does.
 *   • Gmail and Outlook ignore @font-face, so every `font-family` below is a stack that continues
 *     into the closest fonts those clients actually have (see F).
 */

export interface EmailMessage {
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

const C = {
  bg: "#080808",
  surface: "#111111",
  surface2: "#1A1A1A",
  border: "#2A2A2A",
  text: "#F5F3EF",
  dim: "rgba(245,243,239,0.6)",
  faint: "rgba(245,243,239,0.4)",
  orange: "#FF4D00",
  /**
   * `faint` pre-mixed over the two row surfaces. Row names used to be images that carried their own
   * colour; as live text they need a colour Outlook for Windows understands (it drops `rgba()`).
   */
  rowLabel: "#6C6B6A",
  rowLabelAlt: "#72716F",
};

/**
 * Font stacks. The first family is the site's own face (what Apple Mail & co. load); the rest are
 * what Gmail and Outlook fall back to, chosen to sit as close to it as stock fonts allow:
 *   • Manrope (body, buttons): a clean geometric sans. 'Avenir Next' on Apple devices is the nearest
 *     shape; elsewhere Arial, which is also the metric match the site itself uses for its own
 *     `Manrope Fallback` (globals.css), so line breaks land where they do on the site.
 *   • Mona Sans (labels, small print): a grotesque in the Helvetica/Arial mould, and again Arial is
 *     the site's own `Mona Sans Fallback`.
 *   • Syne 800 (headings): very wide and very heavy. 'Arial Black' is the closest wide, heavy stock
 *     face on Windows and macOS; 'Avenir Next' (Heavy at weight 800) covers iOS; Android resolves
 *     `sans-serif` at weight 800 to Roboto Black.
 */
const F = {
  body: "'Manrope','Avenir Next','Helvetica Neue',Arial,sans-serif",
  label: "'Mona Sans','Helvetica Neue',Helvetica,Arial,sans-serif",
  head: "'Syne','Arial Black','Avenir Next','Helvetica Neue',Arial,sans-serif",
};

/**
 * Font declarations in longhand. Outlook for Windows parses only part of the `font:` shorthand (it can
 * lose the family or the line-height), which would silently discard the fallback stack.
 */
const ft = (role: keyof typeof F, weight: number, size: number, lineHeight: string) =>
  `font-family:${F[role]};font-weight:${weight};font-size:${size}px;line-height:${lineHeight}`;

/**
 * Outlook for Windows (Word engine) ignores @font-face and can drop to Times New Roman when a web
 * font heads the stack. This conditional block, which every other client reads as a comment, pins it
 * to the closest fonts it has. 'Arial Black' is already a black weight, so bold is switched off for
 * it (Word would otherwise smear a synthetic bold on top).
 */
const MSO_FONTS = `<!--[if mso]><style>body,table,td,p,div,a,span,strong,h1{font-family:Arial,sans-serif !important}h1{font-family:'Arial Black',Arial,sans-serif !important;font-weight:normal !important}</style><![endif]-->`;

const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function formatDate(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { timeZone: "UTC", ...opts });
}

/**
 * The same files the site serves from /fonts/, referenced by absolute URL, with the site's own
 * weight ranges and unicode-ranges (see globals.css) so glyph coverage matches the site.
 */
function fontFaces(): string {
  const face = (family: string, weight: string, file: string, range = "") =>
    `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;src:url('${appUrl()}/fonts/${file}') format('woff2');${range}}`;
  return [
    face("Manrope", "200 800", "manrope/manrope-latin-wght-normal.woff2", "unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;"),
    face("Manrope", "200 800", "manrope/manrope-latin-ext-wght-normal.woff2", "unicode-range:U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF;"),
    face("Manrope", "200 800", "manrope/manrope-vietnamese-wght-normal.woff2", "unicode-range:U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB;"),
    face("Mona Sans", "200 900", "mona-sans/mona-sans-latin-wght-normal.woff2"),
    face("Syne", "400 800", "syne/syne-latin-wght-normal.woff2"),
  ].join("");
}

/**
 * A button that holds its shape in Outlook for Windows, which ignores padding and background on an
 * inline <a>: the colour sits on a table cell (`bgcolor`, with `mso-padding-alt` for Outlook), while
 * every other client uses the <a>'s own padding so the whole button is the tap target.
 */
function button(label: string, href: string, o: { top: number; bottom: number; padX: number; lineHeight: number }): string {
  const pad = `16px ${o.padX}px`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:${o.top}px 0 ${o.bottom}px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${C.orange}" style="background:${C.orange};mso-padding-alt:${pad}"><a href="${esc(href)}" style="display:inline-block;padding:${pad};${ft("body", 600, 12, `${o.lineHeight}px`)};letter-spacing:0.14em;text-transform:uppercase;text-decoration:none;color:#FFFFFF"><span style="color:#FFFFFF">${esc(label)}</span></a></td></tr></table></td></tr></table>`;
}

function layout(opts: { heading: string; intro: string; body: string; cta?: { label: string; href: string }; footnote?: string }): string {
  const cta = opts.cta ? button(opts.cta.label, opts.cta.href, { top: 28, bottom: 8, padX: 20, lineHeight: 16 }) : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${fontFaces()}</style>${MSO_FONTS}</head><body style="margin:0;background:${C.bg};padding:32px 16px;font-family:${F.body};color:${C.text}">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:${C.surface};border:1px solid ${C.border}">
    <tr><td style="padding:20px 28px;border-bottom:1px solid ${C.border};${ft("label", 500, 10, "14px")};letter-spacing:0.3em;text-transform:uppercase;color:${C.orange}">NEMO'S CARD SHOP • TOUCH GRASS. TOUCH SLABS.</td></tr>
    <tr><td style="padding:32px 28px 8px">
      <h1 style="margin:0 0 16px;${ft("head", 800, 28, "30px")};letter-spacing:-0.02em;text-transform:uppercase;color:${C.text};word-break:break-word;overflow-wrap:break-word">${esc(opts.heading)}</h1>
      <p style="margin:0 0 12px;font-family:${F.body};font-size:15px;line-height:1.6;color:${C.text}">${opts.intro}</p>
      ${opts.body}
      ${cta}
    </td></tr>
    ${opts.footnote ? `<tr><td style="padding:8px 28px 28px;${ft("label", 400, 11, "1.6")};color:${C.faint}">${opts.footnote}</td></tr>` : ""}
    <tr><td style="padding:20px 28px;border-top:1px solid ${C.border};${ft("label", 400, 11, "1.6")};color:${C.faint}">You&apos;re receiving this because of an order or request on nemoscardshop.us. Questions? Reply to this email and a human answers.</td></tr>
  </table></body></html>`;
}

function rowsHtml(rows: [string, string][]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border:1px solid ${C.border}">${rows
    .map(
      ([k, v], i) =>
        `<tr style="${i % 2 ? `background:${C.surface2}` : ""}"><td style="padding:12px 14px;${ft("label", 500, 10, "14px")};letter-spacing:0.16em;text-transform:uppercase;color:${i % 2 ? C.rowLabelAlt : C.rowLabel};width:44%">${esc(k)}</td><td style="padding:12px 14px;font-family:${F.body};font-size:14px;text-align:right">${v}</td></tr>`
    )
    .join("")}</table>`;
}

const label = (text: string) => `<div style="${ft("label", 500, 10, "14px")};letter-spacing:0.3em;color:${C.orange};text-transform:uppercase;margin:24px 0 8px">${esc(text)}</div>`;

/* ── Orders ─────────────────────────────────────────────────────────────────── */

export interface OrderEmailLine {
  title: string;
  detail: string;
  quantity: number;
  amountCents: number;
}

export interface OrderEmailContext {
  orderNumber: string;
  customerName: string;
  email: string;
  items: OrderEmailLine[];
  subtotalCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
  trackUrl: string;
  estimatedShipBy: string | null;
  productionDaysMin: number;
  productionDaysMax: number;
  supportEmail: string;
}

export function orderConfirmation(o: OrderEmailContext): EmailMessage {
  const itemRows = o.items
    .map(
      (i) =>
        `<tr><td style="padding:10px 14px;border-bottom:1px solid ${C.border}"><div style="font-family:${F.body};font-size:14px;font-weight:600">${esc(i.title)}</div><div style="${ft("label", 400, 11, "1.5")};color:${C.dim}">${esc(i.detail)} • ×${i.quantity}</div></td><td style="padding:10px 14px;border-bottom:1px solid ${C.border};font-family:${F.body};text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums">${esc(formatCents(i.amountCents, { withCents: true }))}</td></tr>`
    )
    .join("");
  const body = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${C.border};border-bottom:0">${itemRows}</table>
    ${rowsHtml([
      ["Subtotal", esc(formatCents(o.subtotalCents, { withCents: true }))],
      ["Shipping", o.shippingCents === 0 ? "Free" : esc(formatCents(o.shippingCents, { withCents: true }))],
      ["Tax", esc(formatCents(o.taxCents, { withCents: true }))],
      ["Total paid", `<strong>${esc(formatCents(o.totalCents, { withCents: true }))}</strong>`],
    ])}
    ${label("What happens next")}
    <p style="margin:0;font-family:${F.body};font-size:14px;line-height:1.6;color:${C.dim}">Your artwork is tucked safely in the vault and queued for design. Slabs ship ${o.productionDaysMin}–${o.productionDaysMax} days after production starts${o.estimatedShipBy ? ` (right now we’re aiming for <strong style="color:${C.text}">${esc(formatDate(o.estimatedShipBy, { weekday: "short", month: "short", day: "numeric" }))}</strong>)` : ""}. We email you at every stage, and the tracking page below always shows exactly where things stand.</p>`;
  return {
    subject: `Order ${o.orderNumber} confirmed: we're on it`,
    html: layout({
      heading: `You're in. Order received`,
      intro: `Thanks ${esc(o.customerName.split(" ")[0] || "collector")}, payment for <strong>${esc(o.orderNumber)}</strong> is confirmed.`,
      body,
      cta: { label: "Track your slab", href: o.trackUrl },
      footnote: `Made to order: once production starts the order is generally non-refundable, but defects are reprinted free, always. Details in Shipping &amp; Returns on the site.`,
    }),
    text: [
      `NEMO'S CARD SHOP: ORDER RECEIVED`,
      `Order ${o.orderNumber} for ${o.customerName} (${o.email})`,
      ``,
      ...o.items.map((i) => `${i.title} — ${i.detail} ×${i.quantity} — ${formatCents(i.amountCents, { withCents: true })}`),
      ``,
      `Subtotal: ${formatCents(o.subtotalCents, { withCents: true })}`,
      `Shipping: ${o.shippingCents === 0 ? "Free" : formatCents(o.shippingCents, { withCents: true })}`,
      `Tax: ${formatCents(o.taxCents, { withCents: true })}`,
      `Total paid: ${formatCents(o.totalCents, { withCents: true })}`,
      ``,
      `Your slab ships ${o.productionDaysMin}-${o.productionDaysMax} days after production starts.`,
      `Track it any time: ${o.trackUrl}`,
      `Questions: ${o.supportEmail}`,
    ].join("\n"),
  };
}

export function orderStageEmail(o: OrderEmailContext, stage: "in_design" | "in_production"): EmailMessage {
  const copy = {
    in_design: {
      heading: "In design",
      subject: `${o.orderNumber}: in design`,
      intro: `Your artwork is in the studio. We’re colour-correcting and proofing it so the foil lands exactly where it should.`,
    },
    in_production: {
      heading: "In production",
      subject: `${o.orderNumber}: on the press`,
      intro: `Your slab is being printed, foiled and sealed shut. This is the long stretch. We’ll email you the second it ships.`,
    },
  }[stage];
  return {
    subject: copy.subject,
    html: layout({
      heading: copy.heading,
      intro: copy.intro,
      body: rowsHtml([
        ["Order", `<strong style="font-family:${F.label};letter-spacing:0.08em">${esc(o.orderNumber)}</strong>`],
        ["Est. ship by", o.estimatedShipBy ? esc(formatDate(o.estimatedShipBy, { weekday: "short", month: "short", day: "numeric" })) : "—"],
      ]),
      cta: { label: "Track your slab", href: o.trackUrl },
    }),
    text: `NEMO'S CARD SHOP: ${copy.heading.toUpperCase()}\n\n${copy.intro}\n\nOrder: ${o.orderNumber}\nTrack: ${o.trackUrl}`,
  };
}

export function orderShippedEmail(o: OrderEmailContext & { carrier: string | null; trackingNumber: string | null; trackingUrl: string | null }): EmailMessage {
  return {
    subject: `${o.orderNumber} has shipped${o.trackingNumber ? ` • ${o.trackingNumber}` : ""}`,
    html: layout({
      heading: "Shipped",
      intro: `Your slab is on its way. Tracking is live below, and we’ll shout when it lands.`,
      body: rowsHtml([
        ["Carrier", esc(o.carrier ?? "Carrier")],
        ["Tracking", o.trackingNumber ? `<strong style="font-family:${F.label};letter-spacing:0.08em">${esc(o.trackingNumber)}</strong>` : "Pending"],
      ]),
      cta: o.trackingUrl ? { label: "Open carrier tracking", href: o.trackingUrl } : { label: "Track your slab", href: o.trackUrl },
      footnote: `Order timeline: ${esc(o.trackUrl)}`,
    }),
    text: `NEMO'S CARD SHOP: SHIPPED\n\nOrder ${o.orderNumber} is on its way.\nCarrier: ${o.carrier ?? "-"}\nTracking: ${o.trackingNumber ?? "pending"}\nCarrier link: ${o.trackingUrl ?? "-"}\nTimeline: ${o.trackUrl}`,
  };
}

export function orderDeliveredEmail(o: OrderEmailContext): EmailMessage {
  return {
    subject: `${o.orderNumber} delivered: post your slab`,
    html: layout({
      heading: "Delivered",
      intro: `It landed. Unbox it, tilt it into the light, and tag <strong>@nemoscardshop</strong>, and we repost our favourites.`,
      body: rowsHtml([["Order", `<strong style="font-family:${F.label};letter-spacing:0.08em">${esc(o.orderNumber)}</strong>`]]),
      cta: { label: "Track your slab", href: o.trackUrl },
      footnote: `Something off with the finish or the seal? Reply with a photo and we’ll reprint it free, no fuss.`,
    }),
    text: `NEMO'S CARD SHOP: DELIVERED\n\nOrder ${o.orderNumber} has been delivered. Post your slab and tag @nemoscardshop.\nTimeline: ${o.trackUrl}`,
  };
}

export function shippingExceptionEmail(o: OrderEmailContext & { detail: string | null; trackingUrl: string | null }): EmailMessage {
  return {
    subject: `Delivery update for ${o.orderNumber}`,
    html: layout({
      heading: "Small shipping update",
      intro: `The carrier flagged a snag on your package. We’re already on it. Nothing you need to do.`,
      body: rowsHtml([
        ["Order", `<strong style="font-family:${F.label};letter-spacing:0.08em">${esc(o.orderNumber)}</strong>`],
        ["Carrier note", esc(o.detail ?? "Exception reported by carrier")],
      ]),
      cta: o.trackingUrl ? { label: "Open carrier tracking", href: o.trackingUrl } : { label: "Track your slab", href: o.trackUrl },
      footnote: `Questions? ${esc(o.supportEmail)}`,
    }),
    text: `NEMO'S CARD SHOP: SHIPPING UPDATE\n\nOrder ${o.orderNumber}: ${o.detail ?? "carrier exception"}.\nTimeline: ${o.trackUrl}`,
  };
}

export function paymentFailedEmail(o: Pick<OrderEmailContext, "orderNumber" | "customerName" | "totalCents" | "supportEmail">): EmailMessage {
  return {
    subject: `Payment for ${o.orderNumber} could not be completed`,
    html: layout({
      heading: "That payment didn't go through",
      intro: `We couldn’t take payment for order <strong>${esc(o.orderNumber)}</strong> (${esc(formatCents(o.totalCents, { withCents: true }))}). Nothing shipped and nothing is owed. If a card hiccupped, just place the order again and we’ll pick it right up.`,
      body: "",
      footnote: `Need a hand? ${esc(o.supportEmail)}`,
    }),
    text: `NEMO'S CARD SHOP: PAYMENT FAILED\n\nWe couldn't collect payment for ${o.orderNumber}. You can place the order again any time.\n${o.supportEmail}`,
  };
}

export function refundEmail(o: Pick<OrderEmailContext, "orderNumber" | "customerName" | "totalCents" | "supportEmail"> & { amountCents: number | null }): EmailMessage {
  const amount = o.amountCents ?? o.totalCents;
  return {
    subject: `Refund issued for ${o.orderNumber}`,
    html: layout({
      heading: "Refund on its way",
      intro: `We’ve sent a refund of <strong>${esc(formatCents(amount, { withCents: true }))}</strong> back to your original payment method for order <strong>${esc(o.orderNumber)}</strong>. Banks usually take 5–10 business days to show it.`,
      body: "",
      footnote: `Questions? ${esc(o.supportEmail)}`,
    }),
    text: `NEMO'S CARD SHOP: REFUND\n\n${formatCents(amount, { withCents: true })} refunded for ${o.orderNumber}. Allow 5-10 business days.\n${o.supportEmail}`,
  };
}

/**
 * `refund.failed` — Stripe could not send the money back (an expired or closed card, a disputed
 * charge, an account that no longer exists). Without this the customer's last word from us is
 * "Refund issued", and the money never arrives.
 */
export function refundFailedEmail(
  o: Pick<OrderEmailContext, "orderNumber" | "customerName" | "supportEmail"> & { amountCents: number; reason: string }
): EmailMessage {
  const amount = formatCents(o.amountCents, { withCents: true });
  return {
    subject: `We still owe you a refund for ${o.orderNumber}`,
    html: layout({
      heading: "Your refund didn't land",
      intro: `The bank refused our refund of <strong>${esc(amount)}</strong> for order <strong>${esc(o.orderNumber)}</strong>, so you have not been repaid yet. That is on us to sort out. Reply to this email and we’ll arrange another way to send it.`,
      body: "",
      footnote: `Reference for our team: ${esc(o.reason.replace(/_/g, " "))} • ${esc(o.supportEmail)}`,
    }),
    text: `NEMO'S CARD SHOP: REFUND NOT COMPLETED\n\nThe bank refused our ${amount} refund for ${o.orderNumber}, so you have not been repaid yet. Reply to this email and we'll arrange another way.\n${o.supportEmail}`,
  };
}

/**
 * A payment that failed before an order existed (a declined card, or a bank transfer that never
 * settled). The customer is on Stripe's error page with nothing from us; this says plainly that
 * nothing was charged and how to try again.
 */
export function paymentFailedNotice(o: { reason: string; retryUrl: string; supportEmail: string }): EmailMessage {
  return {
    subject: "Your payment didn't go through, but nothing was charged",
    html: layout({
      heading: "That payment didn't go through",
      intro: `We couldn’t take payment for your Nemo’s Card Shop order (${esc(o.reason)}). You have not been charged, and nothing has been ordered.`,
      body: "",
      cta: { label: "Try again", href: o.retryUrl },
      footnote: `If it keeps failing, your bank may be blocking the payment, or write to ${esc(o.supportEmail)} and we’ll help.`,
    }),
    text: `NEMO'S CARD SHOP: PAYMENT NOT COMPLETED\n\nWe couldn't take payment for your order (${o.reason}). You have not been charged.\n\nTry again: ${o.retryUrl}\n${o.supportEmail}`,
  };
}

/** A checkout session that timed out without payment. One short note, never a campaign. */
export function checkoutExpiredEmail(o: { retryUrl: string; supportEmail: string }): EmailMessage {
  return {
    subject: "Your Nemo's checkout timed out, but nothing was charged",
    html: layout({
      heading: "Your checkout timed out",
      intro: `You started an order with us but the checkout window closed before payment went through. You have not been charged and nothing has been reserved.`,
      body: "",
      cta: { label: "Pick up where you left off", href: o.retryUrl },
      footnote: `This is the only email we’ll send about it. Questions? ${esc(o.supportEmail)}`,
    }),
    text: `NEMO'S CARD SHOP: CHECKOUT TIMED OUT\n\nYour checkout closed before payment went through. You have not been charged.\n\nStart again: ${o.retryUrl}\n${o.supportEmail}`,
  };
}

export function orderCancelledEmail(o: Pick<OrderEmailContext, "orderNumber" | "customerName" | "supportEmail"> & { reason: string | null }): EmailMessage {
  return {
    subject: `Order ${o.orderNumber} was cancelled`,
    html: layout({
      heading: "Order cancelled",
      intro: `Order <strong>${esc(o.orderNumber)}</strong> has been cancelled${o.reason ? `: ${esc(o.reason)}` : ""}. Anything you paid is refunded in full, no questions asked.`,
      body: "",
      footnote: `Questions? ${esc(o.supportEmail)}`,
    }),
    text: `NEMO'S CARD SHOP: ORDER CANCELLED\n\n${o.orderNumber} was cancelled${o.reason ? `: ${o.reason}` : ""}.\n${o.supportEmail}`,
  };
}

/* ── Forms ──────────────────────────────────────────────────────────────────── */

export interface InquiryEmailContext {
  id: string;
  projectName: string;
  collectionSize: string;
  intendedUse: string;
  budgetRange: string;
  timeline: string;
  collectionLink: string | null;
  email: string;
  xHandle: string | null;
  message: string | null;
}

export function partnershipAcknowledgement(o: { projectName: string; responseHours: number; supportEmail: string }): EmailMessage {
  return {
    subject: `We got it: "${o.projectName}"`,
    html: layout({
      heading: "Inquiry received. It's with Nemo",
      intro: `Thanks for thinking of us for <strong>${esc(o.projectName)}</strong>. Nemo reads every partnership note himself and replies within <strong>${o.responseHours} hours</strong>, usually a lot sooner.`,
      body: `<p style="margin:0;font-family:${F.body};font-size:14px;line-height:1.6;color:${C.dim}">Got reference images, a deck or a contract address? Just hit reply. It lands in the same thread and we&apos;ll take it from there.</p>`,
      footnote: `No auto-quotes, no drip sequences. One human, one reply. Promise.`,
    }),
    text: `NEMO'S CARD SHOP: INQUIRY RECEIVED\n\nThanks for "${o.projectName}". Nemo replies within ${o.responseHours} hours.\n${o.supportEmail}`,
  };
}

export function partnershipNotification(o: { inquiry: InquiryEmailContext; adminUrl: string }): EmailMessage {
  const i = o.inquiry;
  return {
    subject: `🔔 Partnership inquiry: ${i.projectName}${i.budgetRange ? ` (${i.budgetRange})` : ""}`,
    html: layout({
      heading: "New partnership inquiry",
      intro: `<strong>${esc(i.projectName)}</strong> • ${esc(i.collectionSize)} • ${esc(i.timeline)}`,
      body: `${rowsHtml([
        ["Intended use", esc(i.intendedUse)],
        ["Budget", esc(i.budgetRange)],
        ["Contact", `<a href="mailto:${esc(i.email)}" style="color:${C.text}">${esc(i.email)}</a>`],
        ["X", i.xHandle ? esc(i.xHandle) : "—"],
        ["Collection link", i.collectionLink ? `<a href="${esc(i.collectionLink)}" style="color:${C.orange}">open</a>` : "—"],
        ["Message", i.message ? esc(i.message).slice(0, 600) : "—"],
      ])}
      ${button("Open in admin", o.adminUrl, { top: 8, bottom: 8, padX: 28, lineHeight: 12 })}`,
    }),
    text: [
      `NEW PARTNERSHIP INQUIRY`,
      `Project: ${i.projectName} (${i.collectionSize})`,
      `Use: ${i.intendedUse}`,
      `Budget: ${i.budgetRange} • Timeline: ${i.timeline}`,
      `Contact: ${i.email}${i.xHandle ? ` • X: ${i.xHandle}` : ""}`,
      i.collectionLink ? `Link: ${i.collectionLink}` : "",
      i.message ? `\n${i.message}` : "",
      ``,
      `Admin: ${o.adminUrl}`,
    ]
      .filter((l) => l !== "")
      .join("\n"),
  };
}

export function contactNotification(o: {
  name: string;
  email: string;
  orderNumber: string | null;
  subject: string | null;
  message: string;
  adminUrl: string;
}): EmailMessage {
  return {
    subject: `✉️ ${o.subject || "New message"} from ${o.name}${o.orderNumber ? ` (${o.orderNumber})` : ""}`,
    html: layout({
      heading: "New support message",
      intro: `<strong>${esc(o.name)}</strong> &lt;<a href="mailto:${esc(o.email)}" style="color:${C.text}">${esc(o.email)}</a>&gt;${o.orderNumber ? ` • order <span style="font-family:${F.label}">${esc(o.orderNumber)}</span>` : ""}`,
      body: `<p style="margin:0;padding:16px;background:${C.surface2};border:1px solid ${C.border};font-family:${F.body};font-size:14px;line-height:1.6;white-space:pre-wrap">${esc(o.message)}</p>
      ${button("Open in admin", o.adminUrl, { top: 8, bottom: 8, padX: 28, lineHeight: 12 })}`,
    }),
    text: `NEW SUPPORT MESSAGE\n\nFrom: ${o.name} <${o.email}>${o.orderNumber ? `\nOrder: ${o.orderNumber}` : ""}\n\n${o.message}\n\nAdmin: ${o.adminUrl}`,
  };
}

export function newOrderNotification(o: { orderNumber: string; customerName: string; email: string; totalCents: number; items: OrderEmailLine[]; adminUrl: string }): EmailMessage {
  return {
    subject: `🧾 New order ${o.orderNumber} (${formatCents(o.totalCents, { withCents: true })})`,
    html: layout({
      heading: "New paid order",
      intro: `<strong style="font-family:${F.label};letter-spacing:0.08em">${esc(o.orderNumber)}</strong> • ${esc(o.customerName)} • <a href="mailto:${esc(o.email)}" style="color:${C.text}">${esc(o.email)}</a>`,
      body: `${o.items.map((i) => `<div style="padding:10px 0;border-bottom:1px solid ${C.border}"><div style="font-family:${F.body};font-size:14px;font-weight:600">${esc(i.title)}</div><div style="${ft("label", 400, 11, "1.5")};color:${C.dim}">${esc(i.detail)} • ×${i.quantity} • ${esc(formatCents(i.amountCents, { withCents: true }))}</div></div>`).join("")}
      ${button("Open order", o.adminUrl, { top: 20, bottom: 8, padX: 28, lineHeight: 12 })}`,
    }),
    text: `NEW PAID ORDER\n\n${o.orderNumber} — ${o.customerName} <${o.email}> — ${formatCents(o.totalCents, { withCents: true })}\n${o.items.map((i) => `• ${i.title} (${i.detail}) ×${i.quantity}`).join("\n")}\n\nAdmin: ${o.adminUrl}`,
  };
}

/* ── Newsletter / auth ──────────────────────────────────────────────────────── */

/**
 * Double opt-in confirmation.
 *
 * Two different unsubscribe URLs on purpose:
 *   • `unsubscribeUrl` is the PAGE a person lands on when they click the link in the footer;
 *   • `oneClickUrl` is the ENDPOINT the mail provider POSTs to for RFC 8058 one-click
 *     unsubscribe (`List-Unsubscribe-Post: List-Unsubscribe=One-Click`). Pointing the header at the
 *     page meant every one-click attempt hit a GET-only route and did nothing.
 */
export function newsletterConfirmation(o: { confirmUrl: string; unsubscribeUrl: string; oneClickUrl: string }): EmailMessage {
  return {
    subject: "Confirm your subscription to Nemo's drops",
    html: layout({
      heading: "One tap to confirm",
      intro: `You asked for drop alerts and vault news. Confirm below and you’re on the list. That’s genuinely it.`,
      body: "",
      cta: { label: "Confirm subscription", href: o.confirmUrl },
      footnote: `Didn’t sign up? Ignore this email or <a href="${esc(o.unsubscribeUrl)}" style="color:${C.orange}">remove your address</a>. No hard feelings, and we never share it.`,
    }),
    text: `CONFIRM YOUR SUBSCRIPTION\n\nClick to confirm: ${o.confirmUrl}\n\nDidn't sign up? Ignore this email, or remove your address: ${o.unsubscribeUrl}`,
    headers: { "List-Unsubscribe": `<${o.oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

export function magicLinkEmail(o: { url: string; email: string; ttlMinutes: number }): EmailMessage {
  return {
    subject: "Your Nemo's admin sign-in link",
    html: layout({
      heading: "Sign in to the vault",
      intro: `This link signs you into the admin as <strong>${esc(o.email)}</strong>. It works exactly once and expires in <strong>${o.ttlMinutes} minutes</strong>.`,
      body: `<p style="margin:0;${ft("label", 400, 11, "1.6")};color:${C.faint};word-break:break-all">${esc(o.url)}</p>`,
      cta: { label: "Sign in", href: o.url },
      footnote: `Didn’t request this? Ignore it; the link dies on its own.`,
    }),
    text: `ADMIN SIGN-IN\n\n${o.url}\n\nExpires in ${o.ttlMinutes} minutes. Didn't request it? Ignore this email.`,
  };
}

/**
 * Waitlist acknowledgement for a sold-out drop item.
 *
 * Kept to the transactional minimum: what they asked about, what happens next, and a support
 * address. No marketing copy and no unsubscribe header, because this is not a list subscription.
 */
/**
 * "It's back" — sent by the restock sweep to everyone who was waiting (see lib/waitlist.ts).
 *
 * Kept next to the confirmation because the pair is the whole waitlist experience: one email when
 * you join, one when the thing returns. It carries a real CTA to the shop, because a restock email
 * without a link is a notification, not an opportunity.
 */
export function backInStock(args: { itemTitle: string; itemUrl: string; supportEmail: string; unsubscribeUrl: string; oneClickUrl: string }): EmailMessage {
  const { itemTitle, itemUrl, supportEmail, unsubscribeUrl, oneClickUrl } = args;
  const subject = `${itemTitle} is back in stock`;
  const text = [
    `${itemTitle} is back.`,
    "",
    `Stock is limited and sold out once already, so have a look: ${itemUrl}`,
    "",
    `You're getting this because you asked to be told. No further news about it unless you ask. Questions? ${supportEmail}`,
    `Stop these updates: ${unsubscribeUrl}`,
  ].join("\n");

  const html = layout({
    heading: "It's back",
    intro: `<strong>${esc(itemTitle)}</strong> is back in stock: limited units, first come.`,
    body: `<p style="margin:0;color:${C.faint};font-family:${F.body};font-size:13px;line-height:1.6">You asked to be told when this returned. We won't email you about it again unless you ask. Questions go to <a href="mailto:${esc(supportEmail)}" style="color:${C.orange}">${esc(supportEmail)}</a>.</p>`,
    cta: { label: "See it before it goes", href: itemUrl },
    footnote: `Don’t want these updates? <a href="${esc(unsubscribeUrl)}" style="color:${C.orange}">Stop restock emails for this piece</a>.`,
  });

  return {
    subject,
    html,
    text,
    headers: { "List-Unsubscribe": `<${oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

export function waitlistConfirmation(args: { itemTitle: string; email: string; supportEmail: string; unsubscribeUrl: string; oneClickUrl: string }): EmailMessage {
  const { itemTitle, email, supportEmail, unsubscribeUrl, oneClickUrl } = args;
  const subject = `You're on the list for ${itemTitle}`;
  const text = [
    `You're on the list for ${itemTitle}.`,
    "",
    "We'll email you the moment it's back in stock. No other mail unless you ask for it.",
    "",
    `Not you? Reply to this message, write to ${supportEmail}, or use this link to take ${email} off the list: ${unsubscribeUrl}`,
  ].join("\n");

  const html = layout({
    heading: "You're on the list",
    intro: `We'll let you know the moment <strong>${esc(itemTitle)}</strong> is back in stock.`,
    body: `<p style="margin:0;color:${C.faint};font-family:${F.body};font-size:13px;line-height:1.6">No other mail from this unless you ask for it. Not you? Write to <a href="mailto:${esc(supportEmail)}" style="color:${C.orange}">${esc(supportEmail)}</a> and we'll remove ${esc(email)}.</p>`,
    footnote: `Changed your mind? <a href="${esc(unsubscribeUrl)}" style="color:${C.orange}">Take this address off the list</a>.`,
  });

  return {
    subject,
    html,
    text,
    headers: { "List-Unsubscribe": `<${oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}
