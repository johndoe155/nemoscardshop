import { z } from "zod";
import {
  BASE_SUB_FINISH_IDS,
  FINISH_IDS,
  MAX_QUANTITY,
  MIN_QUANTITY,
  SLAB_IDS,
} from "@/lib/pricing/catalog";
import { isShippingCountry } from "@/lib/countries";

/**
 * Zod schemas shared by the browser (inline validation before submit) and the server (the only
 * validation that matters). Keep every rule here so the two can never drift.
 */

export const ORDER_STATUSES = ["received", "in_design", "in_production", "shipped", "delivered", "cancelled"] as const;
export type OrderStatusValue = (typeof ORDER_STATUSES)[number];

/**
 * The `payment_status` database enum. The orders screen builds its payment filter from this list
 * (it offered "Unpaid", which the enum does not have and the list route silently read as "all").
 */
export const PAYMENT_STATUSES = ["paid", "refunded", "partially_refunded", "failed"] as const;
export type PaymentStatusValue = (typeof PAYMENT_STATUSES)[number];

export const INQUIRY_STATUSES = ["new", "contacted", "quoted", "won", "lost"] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];

export const MESSAGE_STATUSES = ["new", "read", "answered", "archived"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export const BUDGET_RANGES = ["< $500", "$500 – $2k", "$2k – $10k", "$10k+", "Not sure yet"] as const;

export const ORDER_NUMBER_PATTERN = /^NMO-[0-9A-HJKMNP-TV-Z]{6}$/;

const trimmed = (min: number, max: number) => z.string().trim().min(min, `At least ${min} characters, please`).max(max, `No more than ${max} characters`);
const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal(""));
const upperCode = () =>
  z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => isShippingCountry(v), "Pick a country from the list");

const honeypot = z.string().max(200).optional();
const turnstile = z.string().min(1).optional();

export const quoteSchema = z.object({
  finish: z.enum(FINISH_IDS),
  subFinish: z.enum(BASE_SUB_FINISH_IDS).optional(),
  slab: z.enum(SLAB_IDS),
  quantity: z.coerce.number().int().min(MIN_QUANTITY).max(MAX_QUANTITY, `Maximum ${MAX_QUANTITY} cards per order`),
  country: upperCode(),
  /**
   * Optional ready-made piece. When present the quote is the ITEM's price (the figure the shop card
   * shows) rather than the forge table's — the same rule `/api/checkout` applies, so the number the
   * customer is quoted is the number they are charged.
   */
  inventoryItemId: z.string().uuid().optional(),
});
export type QuoteInput = z.infer<typeof quoteSchema>;

export const emailSchema = z.email("That email doesn’t look quite right").max(254);

/** One configured slab in a checkout (a cart line). */
export const checkoutLineSchema = z.object({
  // Absent on a ready-made stock line (nothing to upload); required otherwise (checked below).
  artworkId: z.string().uuid().optional(),
  finish: z.enum(FINISH_IDS),
  subFinish: z.enum(BASE_SUB_FINISH_IDS).optional(),
  slab: z.enum(SLAB_IDS),
  quantity: z.coerce.number().int().min(MIN_QUANTITY).max(MAX_QUANTITY, `Maximum ${MAX_QUANTITY} cards per line`),
  /** Optional per-line inventory item (drop / shop stock) to reserve and decrement. */
  inventoryItemId: z.string().uuid().optional(),
}).superRefine((line, ctx) => {
  if (!line.artworkId && !line.inventoryItemId) {
    ctx.addIssue({ code: "custom", path: ["artworkId"], message: "Your artwork is missing — head back to step 1" });
  }
});
export type CheckoutLineInput = z.infer<typeof checkoutLineSchema>;

export const MAX_CART_LINES = 10;

const addressSchema = z.object({
  email: emailSchema,
  name: trimmed(2, 120),
  line1: trimmed(2, 120),
  line2: optionalText(120),
  city: trimmed(2, 80),
  state: optionalText(80),
  postal: trimmed(3, 12),
  country: upperCode(),
  phone: z
    .string()
    .trim()
    .max(32)
    .refine((v) => v === "" || /^[+()\d][\d\s().-]{5,31}$/.test(v), "That phone number doesn’t look right")
    .optional()
    .or(z.literal("")),
  consent: z.object({
    terms: z.literal(true, { error: "Please accept the Terms of Service to continue" }),
    ip: z.literal(true, { error: "Please confirm you hold the rights to print this artwork" }),
    refundPolicy: z.literal(true, { error: "Please acknowledge the made-to-order refund policy" }),
  }),
  /** Client-generated: lets the SERVER derive a stable Stripe idempotency key for this attempt. */
  idempotencyKey: z.string().min(16).max(80),
  turnstileToken: turnstile,
  /** Honeypot — must stay empty. Non-empty = bot; the route answers the normal error and stores nothing. */
  website: honeypot,
});

/**
 * Checkout input.
 *
 * A cart is `items: [...]` (1–10 configured slabs, each with its own artwork). The historic
 * single-artwork shape (top-level `artworkId`/`finish`/`slab`/`quantity`) is normalised into a
 * one-line cart, so the existing Forge flow keeps working unchanged while the payment path can
 * now charge for more than one artwork in a single session (it previously created exactly one line
 * item, so a multi-artwork cart could not be paid for at all).
 */
export const checkoutSchema = addressSchema
  .extend({
    items: z.array(checkoutLineSchema).min(1, "Add at least one slab").max(MAX_CART_LINES, `Maximum ${MAX_CART_LINES} artworks per order`).optional(),
    /**
     * Legacy single-line fields (still accepted, never required when `items` is present).
     *
     * `artworkId` is optional because a READY-MADE piece has no artwork to reference — it is
     * already finished. The superRefine below requires an artwork OR a stock item, so a forged
     * line without art is still rejected.
     */
    artworkId: z.string().uuid().optional(),
    finish: z.enum(FINISH_IDS).optional(),
    subFinish: z.enum(BASE_SUB_FINISH_IDS).optional(),
    slab: z.enum(SLAB_IDS).optional(),
    quantity: z.coerce.number().int().min(MIN_QUANTITY).max(MAX_QUANTITY).optional(),
    // Legacy top-level stock reference (the single-line Forge flow posts it here).
    inventoryItemId: z.string().uuid().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.items && value.items.length > 0) return;
    if (!value.finish || !value.slab || value.quantity === undefined) {
      ctx.addIssue({ code: "custom", path: ["items"], message: "Add at least one slab" });
      return;
    }
    // Every line needs either customer artwork (a forged slab) or a ready-made item to sell.
    if (!value.artworkId && !value.inventoryItemId) {
      ctx.addIssue({ code: "custom", path: ["artworkId"], message: "Your artwork is missing — head back to step 1" });
    }
  });
export type CheckoutInput = z.infer<typeof checkoutSchema>;

/** Normalises either shape into the canonical cart the rest of the payment path uses. */
export function toCheckoutCart(input: CheckoutInput): CheckoutLineInput[] {
  if (input.items && input.items.length > 0) return input.items;
  return [
    {
      artworkId: input.artworkId,
      finish: input.finish as CheckoutLineInput["finish"],
      subFinish: input.subFinish,
      slab: input.slab as CheckoutLineInput["slab"],
      quantity: input.quantity as number,
      // The legacy single-line shape sends `inventoryItemId` at the TOP level (that is what the
      // Forge panel posts) while the schema defines it per line — so this path used to drop the
      // stock reference and the customer's ready-made piece was never held or decremented.
      inventoryItemId: input.inventoryItemId,
    },
  ];
}

export const xHandleSchema = z
  .string()
  .trim()
  .max(20)
  .refine((v) => v === "" || /^@?[A-Za-z0-9_]{1,15}$/.test(v), "Enter a valid X handle, e.g. @nemoscardshop");

export const partnershipSchema = z.object({
  projectName: trimmed(2, 120),
  collectionSize: trimmed(1, 60),
  intendedUse: trimmed(2, 2000),
  budgetRange: z.enum(BUDGET_RANGES),
  timeline: trimmed(2, 200),
  collectionLink: z.union([z.literal(""), z.url("That link doesn’t look right")]).optional(),
  email: emailSchema,
  xHandle: xHandleSchema.optional().or(z.literal("")),
  message: optionalText(3000),
  turnstileToken: turnstile,
  website: honeypot,
});
export type PartnershipInput = z.infer<typeof partnershipSchema>;

export const newsletterSchema = z.object({
  email: emailSchema,
  source: z.string().trim().max(40).optional(),
  turnstileToken: turnstile,
  website: honeypot,
});
export type NewsletterInput = z.infer<typeof newsletterSchema>;

export const contactSchema = z.object({
  name: trimmed(2, 120),
  email: emailSchema,
  orderNumber: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => v === "" || ORDER_NUMBER_PATTERN.test(v), "Order numbers look like NMO-XXXXXX")
    .optional()
    .or(z.literal("")),
  subject: optionalText(120),
  message: trimmed(10, 5000),
  turnstileToken: turnstile,
  website: honeypot,
});
export type ContactInput = z.infer<typeof contactSchema>;

export const orderLookupSchema = z
  .object({
    orderNumber: z
      .string()
      .trim()
      .toUpperCase()
      .min(4, "Enter your order number")
      .max(24, "Enter your order number"),
    email: emailSchema.optional().or(z.literal("")),
    /** Per-order token from the tracking link in our emails — alternative to email. */
    token: z
      .string()
      .regex(/^[a-f0-9]{32,128}$/i, "Invalid tracking link")
      .optional()
      .or(z.literal("")),
  })
  .refine((v) => Boolean(v.email) || Boolean(v.token), { message: "Enter the email used for the order", path: ["email"] });
export type OrderLookupInput = z.infer<typeof orderLookupSchema>;

/* ── Admin ─────────────────────────────────────────────────────────────────── */

export const statusChangeSchema = z.object({
  /** Omitted when the request is only lifting a review hold. */
  status: z.enum(ORDER_STATUSES).optional(),
  note: optionalText(2000),
  /** Owner-only: clear `review_required` so a held order can go into production. */
  clearReview: z.boolean().optional(),
}).refine((value) => Boolean(value.clearReview) || value.status !== undefined, {
  message: "Choose a status",
  path: ["status"],
});

export const trackingSchema = z.object({
  carrier: z.string().trim().min(2).max(40),
  trackingNumber: z.string().trim().min(6, "Tracking numbers are at least 6 characters").max(64),
});

/**
 * Stripe's refund reasons. The admin control is built from this list (see
 * `OrderDetailActions.tsx`), so the UI can never offer a reason the API would reject — the F-03
 * bug was a hand-written option whose value the schema did not accept.
 */
export const REFUND_REASONS = ["requested_by_customer", "duplicate", "fraudulent", "abandoned"] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export const refundSchema = z.object({
  amountCents: z.coerce.number().int().positive().optional(),
  reason: z.enum(REFUND_REASONS).optional(),
  note: optionalText(1000),
});

export const orderNoteSchema = z.object({
  note: trimmed(1, 2000),
});

export const inquiryUpdateSchema = z.object({
  status: z.enum(INQUIRY_STATUSES),
  notes: optionalText(3000),
});

export const messageUpdateSchema = z.object({
  status: z.enum(MESSAGE_STATUSES),
  notes: optionalText(3000),
});

/** `gallery/yyyy/mm/<uuid>.<ext>` — exactly what POST /api/admin/gallery/upload-url mints. */
const GALLERY_PATH_PATTERN = /^gallery\/\d{4}\/\d{2}\/[0-9a-fA-F-]{36}\.(png|jpg|jpeg|webp|gif|avif|mp4|webm|mov)$/;

export const galleryItemSchema = z.object({
  id: z.string().uuid().optional(),
  title: trimmed(2, 120),
  collection: trimmed(2, 80),
  finish: z.enum(FINISH_IDS),
  subFinish: z.enum(BASE_SUB_FINISH_IDS).optional().or(z.literal("")),
  type: z.enum(["1/1", "batch"]),
  mediaKind: z.enum(["image", "video"]),
  /**
   * Object path inside the public gallery bucket (from the signed-upload flow). Constrained to the
   * shape the uploader produces so a hand-crafted request can't point at another user's object or a
   * path outside the gallery prefix.
   */
  storagePath: z.string().regex(GALLERY_PATH_PATTERN, "That upload reference looks off. Attach the file again"),
  posterPath: optionalText(300),
  quote: optionalText(600),
  commissioner: optionalText(80),
  priceLabel: optionalText(20),
  year: z.coerce.number().int().min(2015).max(2100),
  // A real boolean. `z.coerce.boolean()` is JavaScript's truthiness — `Boolean("false")` is `true` —
  // so a JSON body of `{ "published": "false" }` (or a checkbox left unchecked by a client that
  // serialises strings) PUBLISHED the item it was meant to hide.
  published: z.boolean(),
  /**
   * Position in the showcase (ascending). `listGalleryItems` has always ordered by it, but nothing
   * could set it, so the order was whatever the create-time `(max + 1) * 10` happened to produce.
   * Optional on create (the default still applies); the editor sends it on every save.
   */
  sortOrder: z.coerce.number().int().min(0).max(1_000_000).optional(),
});
export type GalleryItemInput = z.infer<typeof galleryItemSchema>;

/**
 * PATCH /api/admin/gallery/bulk — one change applied to many gallery items.
 * `priceMode` only matters together with `finish`:
 *   keep      change the foil, leave every price tag alone
 *   sync      (default) move price tags to the new foil's default, but never replace a custom price
 *   sync-all  set every price tag to the new foil's default, custom prices included
 */
export const galleryBulkSchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1, "Select at least one image").max(200, "Change at most 200 images at a time"),
    finish: z.enum(FINISH_IDS).optional(),
    priceMode: z.enum(["keep", "sync", "sync-all"]).optional(),
    published: z.boolean().optional(),
  })
  .refine((body) => body.finish !== undefined || body.published !== undefined, { message: "Choose something to change", path: ["finish"] });
export type GalleryBulkInput = z.infer<typeof galleryBulkSchema>;

/**
 * PATCH /api/admin/marquee-foil — set the foil type of marquee (launch) cards, or put them back on
 * the foil from the launch data with `finish: null`.
 */
export const marqueeFoilSchema = z.object({
  ids: z.array(z.string().trim().min(1).max(40)).min(1, "Select at least one image").max(200, "Change at most 200 images at a time"),
  finish: z.enum(FINISH_IDS).nullable(),
});
export type MarqueeFoilInput = z.infer<typeof marqueeFoilSchema>;

export const inventoryItemSchema = z.object({
  id: z.string().uuid().optional(),
  sku: trimmed(2, 40),
  title: trimmed(2, 120),
  stock: z.coerce.number().int().min(0),
  priceCents: z.coerce.number().int().min(0),
  // See galleryItemSchema.published: `z.coerce.boolean()` turns the string "false" into `true`.
  published: z.boolean(),
  waitlistOpen: z.boolean(),
});

export const settingsSchema = z
  .object({
    productionDaysMin: z.coerce.number().int().min(0).max(120),
    productionDaysMax: z.coerce.number().int().min(1).max(180),
    partnershipResponseHours: z.coerce.number().int().min(1).max(720),
    supportEmail: emailSchema,
    freeShippingCountries: z
      .string()
      .trim()
      .transform((v) =>
        v
          .split(/[,\s]+/)
          .map((c) => c.trim().toUpperCase())
          .filter(Boolean)
      )
      .refine((list) => list.length > 0 && list.every((c) => isShippingCountry(c)), "Use ISO codes, e.g. US, CA"),
    internationalShippingCents: z.coerce.number().int().min(0).max(100000),
  })
  .refine((s) => s.productionDaysMin <= s.productionDaysMax, {
    message: "The minimum can’t be higher than the maximum",
    path: ["productionDaysMax"],
  });

export const magicLinkSchema = z.object({
  email: emailSchema,
  turnstileToken: turnstile,
  website: honeypot,
});

export const mfaCodeSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from your authenticator app"),
});

/* ── Admin user management (owner only) ─────────────────────────────────────── */

export const adminInviteSchema = z.object({
  email: emailSchema,
  displayName: trimmed(1, 80),
  role: z.enum(["owner", "staff"]),
});

export const adminUpdateSchema = z
  .object({
    displayName: trimmed(1, 80).optional(),
    role: z.enum(["owner", "staff"]).optional(),
    // A real boolean: `z.coerce.boolean()` turns the string "false" into `true`, which would
    // REACTIVATE the account an owner meant to switch off (see galleryItemSchema.published).
    isActive: z.boolean().optional(),
    /** Owner-initiated 2FA reset: clears the encrypted secret and the enabled flag. */
    resetTotp: z.literal(true).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "Nothing to change yet" });

/* ── Data-subject requests (GDPR/CCPA tooling) ──────────────────────────────── */

export const dataRequestSchema = z.object({
  email: emailSchema,
  action: z.enum(["export", "delete"]),
});

/* ── Error formatting ───────────────────────────────────────────────────────── */

/** `error.issues` → `{ "address.city": "Required", ... }` (first message per path). */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join(".") || "_form";
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}

/** Client-side helper: run a schema and get either data or a field-error map. */
export function validate<T extends z.ZodType>(schema: T, value: unknown) {
  const result = schema.safeParse(value);
  if (result.success) return { ok: true as const, data: result.data };
  return { ok: false as const, errors: fieldErrors(result.error) };
}
