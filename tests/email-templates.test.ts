import { describe, expect, it, vi } from "vitest";

/**
 * Email template contract.
 *
 * Mail has no staging environment: a template that renders wrong goes straight to a customer's
 * inbox, and the people who would notice (Gmail and Outlook users) are not the people testing. These
 * tests render every template with realistic input and pin what must never regress:
 *
 *   • no images at all: brand type is live text, so nothing depends on a hosted PNG;
 *   • the site's real fonts are declared for clients that support web fonts (Apple Mail…);
 *   • every font-family is a stack with a stock fallback, for clients that do not (Gmail, Outlook);
 *   • every link, subject, plain-text part and header the flow depends on survives rendering, in
 *     particular the `{{secret}}` placeholder that `renderOutboxMessage` swaps for a live token.
 */

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://shop.test";
});

import {
  backInStock,
  checkoutExpiredEmail,
  contactNotification,
  magicLinkEmail,
  newOrderNotification,
  newsletterConfirmation,
  orderCancelledEmail,
  orderConfirmation,
  orderDeliveredEmail,
  orderShippedEmail,
  orderStageEmail,
  partnershipAcknowledgement,
  partnershipNotification,
  paymentFailedEmail,
  paymentFailedNotice,
  refundEmail,
  refundFailedEmail,
  shippingExceptionEmail,
  waitlistConfirmation,
  type EmailMessage,
  type OrderEmailContext,
} from "@/lib/email/templates";
import { SECRET_PLACEHOLDER } from "@/lib/crypto/secretBox";

const order: OrderEmailContext = {
  orderNumber: "NMO-ABC123",
  customerName: "Ada Lovelace",
  email: "ada@example.com",
  items: [{ title: "Bored Ape #1", detail: "Holo • Premium slab", quantity: 2, amountCents: 5000 }],
  subtotalCents: 5000,
  shippingCents: 0,
  taxCents: 412,
  totalCents: 5412,
  trackUrl: "https://shop.test/track/NMO-ABC123?k=tok",
  estimatedShipBy: "2026-12-30T00:00:00Z",
  productionDaysMin: 7,
  productionDaysMax: 10,
  supportEmail: "support@shop.test",
};
const waitlistArgs = {
  itemTitle: "Genesis Slab",
  supportEmail: order.supportEmail,
  unsubscribeUrl: `https://shop.test/unsubscribe/waitlist?token=${SECRET_PLACEHOLDER}`,
  oneClickUrl: `https://shop.test/api/inventory/waitlist/unsubscribe?token=${SECRET_PLACEHOLDER}`,
};

/** Every template, with the heading it must show and whether it carries the sealed-secret placeholder. */
const TEMPLATES: { name: string; build: () => EmailMessage; heading: string; secret?: boolean; cta?: string }[] = [
  { name: "orderConfirmation", build: () => orderConfirmation(order), heading: "You're in. Order received", cta: "Track your slab" },
  { name: "orderStage(in_design)", build: () => orderStageEmail(order, "in_design"), heading: "In design", cta: "Track your slab" },
  { name: "orderStage(in_production)", build: () => orderStageEmail(order, "in_production"), heading: "In production", cta: "Track your slab" },
  {
    name: "orderShipped",
    build: () => orderShippedEmail({ ...order, carrier: "UPS", trackingNumber: "1Z999", trackingUrl: "https://carrier.test/t?a=1&b=2" }),
    heading: "Shipped",
    cta: "Open carrier tracking",
  },
  {
    name: "orderShipped (no tracking yet)",
    build: () => orderShippedEmail({ ...order, carrier: null, trackingNumber: null, trackingUrl: null }),
    heading: "Shipped",
    cta: "Track your slab",
  },
  { name: "orderDelivered", build: () => orderDeliveredEmail(order), heading: "Delivered", cta: "Track your slab" },
  {
    name: "shippingException",
    build: () => shippingExceptionEmail({ ...order, detail: "Address <unreadable> & \"damaged\"", trackingUrl: null }),
    heading: "Small shipping update",
    cta: "Track your slab",
  },
  { name: "paymentFailed", build: () => paymentFailedEmail(order), heading: "That payment didn't go through" },
  { name: "refund", build: () => refundEmail({ ...order, amountCents: 1234 }), heading: "Refund on its way" },
  { name: "refundFailed", build: () => refundFailedEmail({ ...order, amountCents: 1234, reason: "charge_disputed" }), heading: "Your refund didn't land" },
  {
    name: "paymentFailedNotice",
    build: () => paymentFailedNotice({ reason: "card_declined", retryUrl: "https://shop.test/#forge", supportEmail: order.supportEmail }),
    heading: "That payment didn't go through",
    cta: "Try again",
  },
  {
    name: "checkoutExpired",
    build: () => checkoutExpiredEmail({ retryUrl: "https://shop.test/#forge", supportEmail: order.supportEmail }),
    heading: "Your checkout timed out",
    cta: "Pick up where you left off",
  },
  { name: "orderCancelled", build: () => orderCancelledEmail({ ...order, reason: "Customer asked" }), heading: "Order cancelled" },
  {
    name: "partnershipAcknowledgement",
    build: () => partnershipAcknowledgement({ projectName: "Cool <Project>", responseHours: 48, supportEmail: order.supportEmail }),
    heading: "Inquiry received. It's with Nemo",
  },
  {
    name: "partnershipNotification",
    build: () =>
      partnershipNotification({
        inquiry: {
          id: "1",
          projectName: "Cool Project",
          collectionSize: "10k",
          intendedUse: "merch",
          budgetRange: "$5k",
          timeline: "Q1",
          collectionLink: "https://collection.test/c?a=1&b=2",
          email: "p@collection.test",
          xHandle: "@cool",
          message: "hello\nworld",
        },
        adminUrl: "https://shop.test/admin/partnerships",
      }),
    heading: "New partnership inquiry",
    cta: "Open in admin",
  },
  {
    name: "contactNotification",
    build: () => contactNotification({ name: "Bob", email: "bob@example.com", orderNumber: "NMO-1", subject: "Hi", message: "Where is it?", adminUrl: "https://shop.test/admin/messages" }),
    heading: "New support message",
    cta: "Open in admin",
  },
  {
    name: "newOrderNotification",
    build: () => newOrderNotification({ orderNumber: "NMO-1", customerName: "Bob", email: "bob@example.com", totalCents: 5412, items: order.items, adminUrl: "https://shop.test/admin/orders/1" }),
    heading: "New paid order",
    cta: "Open order",
  },
  {
    name: "newsletterConfirmation",
    build: () =>
      newsletterConfirmation({
        confirmUrl: "https://shop.test/newsletter/confirm?t=1",
        unsubscribeUrl: `https://shop.test/unsubscribe?token=${SECRET_PLACEHOLDER}`,
        oneClickUrl: `https://shop.test/api/newsletter/unsubscribe?token=${SECRET_PLACEHOLDER}`,
      }),
    heading: "One tap to confirm",
    secret: true,
    cta: "Confirm subscription",
  },
  {
    name: "magicLink",
    build: () => magicLinkEmail({ url: SECRET_PLACEHOLDER, email: "admin@shop.test", ttlMinutes: 15 }),
    heading: "Sign in to the vault",
    secret: true,
    cta: "Sign in",
  },
  {
    name: "backInStock",
    build: () => backInStock({ ...waitlistArgs, itemUrl: "https://shop.test/shop" }),
    heading: "It's back",
    secret: true,
    cta: "See it before it goes",
  },
  { name: "waitlistConfirmation", build: () => waitlistConfirmation({ ...waitlistArgs, email: "w@example.com" }), heading: "You're on the list", secret: true },
];

const decode = (t: string) => t.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const stripTags = (html: string) => decode(html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const familyDeclarations = (html: string) =>
  [...html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<!--[\s\S]*?-->/g, "").matchAll(/font-family:([^;"]+)/g)].map((m) => m[1]);

describe("email templates: no images", () => {
  for (const t of TEMPLATES) {
    it(`${t.name} contains no <img> and no hosted email art`, () => {
      const { html } = t.build();
      expect(html).not.toMatch(/<img\b/i);
      expect(html).not.toMatch(/\/email\/[\w-]+\.png/);
      expect(html).not.toMatch(/url\(\s*['"]?[^)'"]*\.(png|jpe?g|gif|webp|svg)/i);
    });
  }
});

describe("email templates: brand text is live text", () => {
  for (const t of TEMPLATES) {
    it(`${t.name} shows its heading, brand line and button as real text`, () => {
      const { html } = t.build();
      const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html);
      expect(h1).not.toBeNull();
      expect(decode(h1![1])).toBe(t.heading);
      // Uppercase comes from CSS, so the text stays readable by screen readers and previews.
      expect(html).toMatch(/<h1[^>]*text-transform:uppercase/);
      const visible = stripTags(html);
      expect(visible).toContain("NEMO'S CARD SHOP • TOUCH GRASS. TOUCH SLABS.");
      if (t.cta) {
        const link = new RegExp(`<a href="[^"]+"[^>]*>\\s*<span[^>]*>${t.cta.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</span>\\s*</a>`);
        expect(html).toMatch(link);
      }
    });
  }

  it("keeps the row names (Subtotal, Total paid…) as text", () => {
    const visible = stripTags(orderConfirmation(order).html);
    for (const name of ["Subtotal", "Shipping", "Tax", "Total paid", "What happens next"]) expect(visible).toContain(name);
  });
});

describe("email templates: fonts", () => {
  it("declares the site's own font files, with the site's weights, for clients that load web fonts", () => {
    const { html } = orderConfirmation(order);
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1];
    for (const file of [
      "manrope/manrope-latin-wght-normal.woff2",
      "manrope/manrope-latin-ext-wght-normal.woff2",
      "manrope/manrope-vietnamese-wght-normal.woff2",
      "mona-sans/mona-sans-latin-wght-normal.woff2",
      "syne/syne-latin-wght-normal.woff2",
    ]) {
      expect(style).toContain(`url('https://shop.test/fonts/${file}') format('woff2')`);
    }
    expect(style).toContain("font-family:'Syne';font-style:normal;font-weight:400 800");
    expect(style).toContain("font-family:'Mona Sans';font-style:normal;font-weight:200 900");
    expect(style.match(/font-family:'Manrope'/g)).toHaveLength(3);
  });

  for (const t of TEMPLATES) {
    it(`${t.name}: every font-family is a brand stack that ends in stock fonts`, () => {
      const families = familyDeclarations(t.build().html);
      expect(families.length).toBeGreaterThan(5);
      for (const f of families) {
        expect(f).toMatch(/^'(Manrope|Mona Sans|Syne)',/);
        expect(f).toMatch(/Arial/);
        expect(f).toMatch(/sans-serif$/);
      }
    });
  }

  it("sets the heading in Syne with a wide, heavy fallback", () => {
    const h1 = /<h1[^>]*>/.exec(orderConfirmation(order).html)![0];
    expect(h1).toContain("font-family:'Syne','Arial Black'");
    expect(h1).toContain("font-weight:800");
  });

  it("uses longhand font properties only (Outlook for Windows mishandles the font: shorthand)", () => {
    for (const t of TEMPLATES) expect(t.build().html.replace(/<style[\s\S]*?<\/style>/g, "")).not.toMatch(/[\s;"]font:\s*[\d"']/);
  });

  it("pins Outlook for Windows to stock fonts through an mso-only block", () => {
    const { html } = magicLinkEmail({ url: SECRET_PLACEHOLDER, email: "a@b.test", ttlMinutes: 15 });
    expect(html).toMatch(/<!--\[if mso\]><style>[\s\S]*font-family:Arial,sans-serif !important[\s\S]*<\/style><!\[endif\]-->/);
    expect(html).toContain("'Arial Black'");
  });
});

describe("email templates: the flow still gets everything it needs", () => {
  for (const t of TEMPLATES) {
    it(`${t.name} has a subject, a plain-text part and balanced markup`, () => {
      const m = t.build();
      expect(m.subject.length).toBeGreaterThan(5);
      expect(m.text.length).toBeGreaterThan(20);
      expect(m.html.startsWith("<!doctype html>")).toBe(true);
      for (const tag of ["table", "tr", "td", "a", "p", "div", "h1", "strong", "span"]) {
        const open = (m.html.match(new RegExp(`<${tag}[\\s>]`, "g")) ?? []).length;
        const close = (m.html.match(new RegExp(`</${tag}>`, "g")) ?? []).length;
        expect(open).toBe(close);
      }
    });
  }

  for (const t of TEMPLATES.filter((x) => x.secret)) {
    it(`${t.name} keeps the sealed-secret placeholder in html, text and headers`, () => {
      const m = t.build();
      // enqueueEmail refuses a secret without the placeholder, and renderOutboxMessage swaps it at delivery.
      expect(m.html).toContain(SECRET_PLACEHOLDER);
      expect(`${m.text}${JSON.stringify(m.headers ?? {})}`).toContain(SECRET_PLACEHOLDER);
    });
  }

  it("keeps the magic-link URL in the button and the fallback paragraph", () => {
    const { html } = magicLinkEmail({ url: SECRET_PLACEHOLDER, email: "a@b.test", ttlMinutes: 15 });
    expect(html.split(SECRET_PLACEHOLDER)).toHaveLength(3);
    expect(html).toContain(`<a href="${SECRET_PLACEHOLDER}"`);
  });

  it("keeps one-click unsubscribe headers on the list emails", () => {
    for (const msg of [
      newsletterConfirmation({ confirmUrl: "https://shop.test/c", unsubscribeUrl: "https://shop.test/u", oneClickUrl: "https://shop.test/o" }),
      backInStock({ ...waitlistArgs, itemUrl: "https://shop.test/shop" }),
      waitlistConfirmation({ ...waitlistArgs, email: "w@example.com" }),
    ]) {
      expect(msg.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
      expect(msg.headers?.["List-Unsubscribe"]).toMatch(/^<https:\/\/shop\.test\/.+>$/);
    }
  });

  it("escapes customer-controlled text in the html part", () => {
    const html = partnershipAcknowledgement({ projectName: "<script>alert(1)</script>", responseHours: 48, supportEmail: "s@shop.test" }).html;
    expect(html).not.toContain("<script>");
    const contact = contactNotification({ name: "<b>x</b>", email: "e@x.test", orderNumber: null, subject: null, message: "<img src=x onerror=alert(1)>", adminUrl: "https://shop.test/admin/messages" }).html;
    expect(contact).not.toMatch(/<img\b/i);
    expect(contact).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("renders the order confirmation's money and tracking link unchanged", () => {
    const { html, text } = orderConfirmation(order);
    for (const amount of ["$50.00", "$4.12", "$54.12"]) expect(html).toContain(amount);
    expect(html).toContain('<a href="https://shop.test/track/NMO-ABC123?k=tok"');
    expect(text).toContain("Total paid: $54.12");
  });
});
