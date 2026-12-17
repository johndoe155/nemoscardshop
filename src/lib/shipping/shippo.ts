import "server-only";
import type { OrderRow, ShipAddress } from "@/lib/db/database.types";
import { env, hasKeys, requireKeys } from "@/lib/env";
import { trackingUrlFor } from "./carriers";

/**
 * Shippo REST client (fetch-based, no SDK): create a shipment, pick a rate, buy the label, and
 * normalise carrier tracking events. Only the admin uses this; customers never touch Shippo.
 *
 * API: https://docs.goshippo.com/ (Shippo API 2018-02-08, JSON over HTTPS, `ShippoToken` auth)
 *
 * Fixes in this module (P2-19):
 *   • **Customs declarations** for international shipments. A label to the UK/CA/EU without a
 *     `customs_declaration` is rejected by the carrier (the purchase fails at the worst moment) or,
 *     worse, ships without the required paperwork. Declarations are built from the order itself.
 *   • **Address validation is now ACTED ON**: `validate: true` was passed and the response ignored.
 *     A corrected/invalid address now surfaces as a warning the admin must see before buying,
 *     instead of being silently shipped to a bad address.
 *   • **Rate suitability**: "cheapest" could pick a freight/LTL service that can't deliver to a
 *     residential address, or a service with no tracking. Rates are filtered to suitable ones
 *     (and the filter is reported when it changes the outcome).
 *   • **Preview doesn't buy anything**: the admin GET creates a shipment only when explicitly asked
 *     (`?create=1`); otherwise it reuses a stored shipment id. Repeated GETs no longer spam Shippo.
 *   • **Second-label guard** (in the service layer) + label URL persistence.
 *   • **Webhook secret never travels in the query string**: the URL token is replaced by an HMAC
 *     signature over the raw body (see the webhook route).
 */

const API_BASE = "https://api.goshippo.com";

export class ShippingError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "ShippingError";
    this.status = status;
  }
}

export function isShippoConfigured(): boolean {
  return hasKeys("SHIPPO_API_KEY");
}

async function shippo<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { SHIPPO_API_KEY } = requireKeys("Shippo", "SHIPPO_API_KEY");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: `ShippoToken ${SHIPPO_API_KEY}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    if (!res.ok) {
      const detail = typeof body === "object" && body !== null && "messages" in body ? JSON.stringify((body as { messages?: unknown }).messages) : String(body).slice(0, 300);
      throw new ShippingError(`Shippo ${init.method ?? "GET"} ${path} failed (${res.status}): ${detail}`, res.status === 401 ? 503 : 502);
    }
    return body as T;
  } finally {
    clearTimeout(timer);
  }
}

/* ── Addresses & parcels ────────────────────────────────────────────────────── */

export interface ShippoAddress {
  name: string;
  street1: string;
  street2?: string;
  city: string;
  state?: string;
  zip: string;
  country: string;
  phone?: string;
  email?: string;
  validate?: boolean;
}

export function toShippoAddress(a: ShipAddress & { email?: string }): ShippoAddress {
  return {
    name: a.name,
    street1: a.line1,
    street2: a.line2 ?? undefined,
    city: a.city,
    state: a.state ?? undefined,
    zip: a.postal,
    country: a.country,
    phone: a.phone ?? undefined,
    email: a.email,
    validate: true,
  };
}

export function fromShippoAddress(): ShippoAddress {
  const e = env();
  return {
    name: e.SHIP_FROM_NAME,
    street1: e.SHIP_FROM_STREET,
    city: e.SHIP_FROM_CITY,
    state: e.SHIP_FROM_STATE || undefined,
    zip: e.SHIP_FROM_ZIP,
    country: e.SHIP_FROM_COUNTRY,
    phone: e.SHIP_FROM_PHONE || undefined,
  };
}

/**
 * One parcel per slab is the template's assumption — `SHIPPO_PARCEL_*` describes a SINGLE slab with
 * padding. A 3-slab order was therefore rated, labelled and declared as a 1.2 lb box: the customer
 * was charged for the lightest possible shipment, the carrier billed the difference (or rejected
 * the parcel at the counter), and the customs form understated the weight.
 *
 * The plan packs slabs into as few boxes as the weight/height caps allow, evenly filled.
 */
const MAX_PARCEL_WEIGHT_LB = 25;
const MAX_PARCEL_HEIGHT_IN = 18;
/**
 * Shippo accepts many parcels per shipment, but USPS does not rate multi-piece at all, and a
 * "buy the cheapest suitable rate" button has no business quietly choosing freight for a pallet's
 * worth of boxes. Past this the owner arranges shipping and types the tracking number in.
 */
const MAX_PARCELS_PER_SHIPMENT = 10;

export interface ShippoParcel {
  length: string;
  width: string;
  height: string;
  distance_unit: "in";
  weight: string;
  mass_unit: "lb";
}

export interface ParcelPlan {
  parcels: ShippoParcel[];
  unitsPerParcel: number;
  parcelCount: number;
  /** Gross weight of everything in the shipment, in pounds. */
  totalWeightLb: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function parcelPlan(quantity: number): ParcelPlan {
  const e = env();
  const units = Math.max(1, Math.trunc(Number.isFinite(quantity) ? quantity : 1));
  const unitWeight = Math.max(0.1, e.SHIPPO_PARCEL_WEIGHT_LB);
  const unitHeight = Math.max(0.1, e.SHIPPO_PARCEL_HEIGHT_IN);

  const unitsPerParcel = Math.max(1, Math.min(Math.floor(MAX_PARCEL_WEIGHT_LB / unitWeight), Math.floor(MAX_PARCEL_HEIGHT_IN / unitHeight)));
  const parcelCount = Math.ceil(units / unitsPerParcel);
  if (parcelCount > MAX_PARCELS_PER_SHIPMENT) {
    throw new ShippingError(
      `This order is ${units} pieces (${parcelCount} parcels), which is too many to label automatically. Arrange the shipment yourself, then enter the tracking number manually.`,
      409
    );
  }

  // Spread the remainder over the first parcels so no box is left almost empty.
  const base = Math.floor(units / parcelCount);
  const extra = units % parcelCount;
  const parcels: ShippoParcel[] = [];
  for (let i = 0; i < parcelCount; i += 1) {
    const count = base + (i < extra ? 1 : 0);
    parcels.push({
      length: String(e.SHIPPO_PARCEL_LENGTH_IN),
      width: String(e.SHIPPO_PARCEL_WIDTH_IN),
      height: String(round2(count * unitHeight)),
      distance_unit: "in",
      weight: String(round2(count * unitWeight)),
      mass_unit: "lb",
    });
  }

  return { parcels, unitsPerParcel, parcelCount, totalWeightLb: round2(units * unitWeight) };
}

/* ── Customs ───────────────────────────────────────────────────────────────── */

export interface CustomsItem {
  description: string;
  quantity: number;
  netWeight: string;
  massUnit: "lb";
  valueAmount: string;
  valueCurrency: string;
  originCountry: string;
  tariffNumber?: string;
}

export interface CustomsDeclaration {
  contents_type: "MERCHANDISE" | "GIFT" | "DOCUMENT" | "RETURN_MERCHANDISE" | "SAMPLE";
  contents_explanation: string;
  non_delivery_option: "RETURN" | "ABANDON";
  certify: true;
  certify_signer: string;
  items: CustomsItem[];
}

/**
 * Customs line items for an international shipment.
 *
 * Printed, framed artwork is a physical good with a declared value. The value used is the ORDER's
 * (what the customer actually paid for the goods, excluding shipping and tax — carriers reject a
 * declared value that includes freight).
 *
 * Shippo's customs-item contract is TOTALS, not per-unit figures (API 2018-02-08):
 *   • `net_weight`   = "Total weight of this item, i.e. quantity * weight per item"
 *   • `value_amount` = "Total value of this item, i.e. quantity * value per item"
 *   • `quantity`     = the actual number of units
 * The old code sent the PER-UNIT value alongside the full quantity, so a 3-slab order worth $300
 * was declared as $100 — an undervaluation that customs can reassess, fine, or hold the parcel for.
 * There is one line for the whole shipment, so the line totals are simply the shipment totals.
 */
export function customsDeclarationFor(order: Pick<OrderRow, "ship_to" | "customer_name" | "subtotal_cents" | "currency" | "country">, itemCount: number): CustomsDeclaration {
  const e = env();
  const units = Math.max(1, Math.trunc(itemCount));
  // A declared value of $0.01 on a real order is a red flag to customs; never go below $1.
  const declaredCents = Math.max(order.subtotal_cents, 100);
  const totalWeight = parcelPlan(units).totalWeightLb;

  return {
    contents_type: "MERCHANDISE",
    contents_explanation: "Printed and framed collectible card artwork (made to order).",
    // Abandoning an undeliverable international parcel silently destroys the customer's order;
    // returning it costs us a label but keeps the relationship and the goods.
    non_delivery_option: "RETURN",
    certify: true,
    certify_signer: e.SHIP_FROM_NAME,
    items: [
      {
        // HS 4911.91 — printed pictures, designs and photographs.
        description: "Printed artwork on rigid slab",
        quantity: units,
        netWeight: String(Math.max(0.1, totalWeight)),
        massUnit: "lb",
        valueAmount: (declaredCents / 100).toFixed(2),
        valueCurrency: order.currency || "USD",
        originCountry: e.SHIP_FROM_COUNTRY,
        tariffNumber: "491191",
      },
    ],
  };
}

/** True when the destination requires a customs declaration (anything but the ship-from country). */
export function requiresCustoms(country: string): boolean {
  return (country || "").toUpperCase() !== env().SHIP_FROM_COUNTRY.toUpperCase();
}

/* ── Shipments, rates, labels ───────────────────────────────────────────────── */

export interface ShippoRate {
  id: string;
  provider: string;
  service: string;
  amountCents: number;
  currency: string;
  estimatedDays: number | null;
}

export interface ShipmentQuote {
  shipmentId: string;
  rates: ShippoRate[];
  /** Address validation problems Shippo reported — the admin must see these before buying. */
  addressWarnings: string[];
  /** Rates that were excluded as unsuitable, for transparency. */
  excludedCount: number;
  /** How the order was packed. `parcelCount > 1` means a multi-piece shipment (not USPS). */
  parcelCount: number;
  unitsPerParcel: number;
  totalWeightLb: number;
}

interface RawRate {
  object_id: string;
  provider: string;
  amount: string;
  currency: string;
  servicelevel?: { name?: string; token?: string } | null;
  estimated_days?: number | null;
  duration_terms?: string | null;
  attributes?: string[] | null;
}

interface RawAddress {
  validation_results?: {
    is_valid?: boolean;
    messages?: { source?: string; code?: string; text?: string; type?: string }[];
  } | null;
}

/**
 * Services that must never be auto-selected: freight/LTL (no residential delivery, requires a dock
 * appointment and a phone call) and any rate the carrier flags as not tracking-capable. Before this,
 * "cheapest" could pick an LTL freight class for a single slab — the label was bought and the parcel
 * was then rejected at pickup.
 */
const UNSUITABLE_SERVICE = /(freight|ltl|truckload|pallet|cargo)/i;

function isSuitableRate(rate: RawRate, multiPiece: boolean): boolean {
  const service = `${rate.servicelevel?.name ?? ""} ${rate.servicelevel?.token ?? ""}`;
  if (UNSUITABLE_SERVICE.test(service)) return false;
  // USPS does not rate multi-piece shipments. Letting it through means the label buys, the first
  // box is accepted, and the rest are refused at the counter.
  if (multiPiece && rate.provider.toLowerCase() === "usps") return false;
  const attributes = (rate.attributes ?? []).map((a) => a.toLowerCase());
  if (attributes.includes("no_tracking")) return false;
  if (attributes.includes("requires_contract") && attributes.includes("residential")) return false;
  return Number.parseFloat(rate.amount) > 0;
}

function addressWarnings(address: RawAddress | undefined): string[] {
  const results = address?.validation_results;
  if (!results) return [];
  if (results.is_valid === false) {
    return ["Shippo could not validate this destination address. Confirm it with the customer before buying a label."];
  }
  return (results.messages ?? [])
    .filter((m) => m.type === "warning" || m.code === "Address Correction")
    .map((m) => m.text ?? m.code ?? "Address warning")
    .slice(0, 4);
}

export interface ShipmentInput {
  /** Number of items in the order — drives the customs declaration's quantity/value split. */
  itemCount?: number;
  /** Reuse a shipment already created for this order instead of creating another one. */
  shipmentId?: string | null;
}

export async function createShipment(
  order: Pick<OrderRow, "ship_to" | "email" | "customer_name" | "subtotal_cents" | "currency" | "country">,
  input: ShipmentInput = {}
): Promise<ShipmentQuote> {
  const shipTo = order.ship_to as unknown as ShipAddress;
  const plan = parcelPlan(input.itemCount ?? 1);

  // Reusing an existing shipment is free and idempotent: the admin can look at rates as many times
  // as they like without creating a Shippo object per glance.
  if (input.shipmentId) {
    const existing = await shippo<{ object_id: string; rates: RawRate[] }>(`/shipments/${encodeURIComponent(input.shipmentId)}`);
    return shapeQuote(existing, [], plan);
  }

  const payload: Record<string, unknown> = {
    address_from: fromShippoAddress(),
    address_to: toShippoAddress({ ...shipTo, email: order.email }),
    parcels: plan.parcels,
    async: false,
    metadata: `order:${order.customer_name}`.slice(0, 100),
  };

  if (requiresCustoms(shipTo.country)) {
    payload.customs_declaration = customsDeclarationFor(order, input.itemCount ?? 1);
  }

  const res = await shippo<{ object_id: string; rates: RawRate[]; address_to?: RawAddress }>("/shipments", {
    method: "POST",
    body: JSON.stringify(payload),
  });

  return shapeQuote(res, addressWarnings(res.address_to), plan);
}

function shapeQuote(res: { object_id: string; rates: RawRate[] }, warnings: string[], plan: ParcelPlan): ShipmentQuote {
  const all = (res.rates ?? []).filter((r) => r && r.object_id);
  const suitable = all.filter((rate) => isSuitableRate(rate, plan.parcelCount > 1));

  // When nothing suitable is left, a single-parcel shipment still shows the raw rates (an owner can
  // judge a freight quote). A MULTI-PIECE shipment does not: every rate left would be one the
  // carrier cannot actually carry, and buying the "cheapest" of those loses the parcels at the
  // counter. It shows nothing instead, and the label call says why.
  const usable = suitable.length > 0 ? suitable : plan.parcelCount > 1 ? [] : all;

  const rates = usable
    .map((r) => ({
      id: r.object_id,
      provider: r.provider,
      service: r.servicelevel?.name ?? r.provider,
      amountCents: Math.round(Number.parseFloat(r.amount) * 100),
      currency: r.currency,
      estimatedDays: typeof r.estimated_days === "number" ? r.estimated_days : null,
    }))
    .sort((a, b) => a.amountCents - b.amountCents);

  return {
    shipmentId: res.object_id,
    rates,
    addressWarnings: warnings,
    excludedCount: all.length - suitable.length,
    parcelCount: plan.parcelCount,
    unitsPerParcel: plan.unitsPerParcel,
    totalWeightLb: plan.totalWeightLb,
  };
}

export interface LabelResult {
  transactionId: string;
  carrier: string;
  carrierLabel: string;
  trackingNumber: string;
  trackingUrl: string | null;
  trackingStatus: string | null;
  labelUrl: string | null;
  amountCents: number;
  currency: string;
}

interface RawTransaction {
  object_id: string;
  status?: string | null;
  tracking_number: string | null;
  tracking_url_provider: string | null;
  tracking_status?: { status?: string; status_date?: string | null } | null;
  label_url: string | null;
  rate?: { provider?: string; amount?: string; currency?: string } | null;
  messages?: { text?: string }[] | null;
}

/**
 * Buys a label for a rate.
 *
 * The `metadata.order_id` on the transaction is what makes a second purchase attributable after the
 * fact; Shippo itself will happily sell two labels for the same parcel.
 */
export async function buyLabel(rateId: string, metadata: { orderId: string; orderNumber: string }): Promise<LabelResult> {
  const tx = await shippo<RawTransaction>("/transactions", {
    method: "POST",
    body: JSON.stringify({
      rate: rateId,
      label_file_type: "PDF_4x6",
      async: false,
      metadata: `order:${metadata.orderNumber}`.slice(0, 100),
    }),
  });

  if (tx.status && tx.status.toUpperCase() !== "SUCCESS") {
    const reason = (tx.messages ?? []).map((m) => m.text).filter(Boolean).join("; ");
    throw new ShippingError(`Shippo could not buy that label${reason ? `: ${reason}` : ` (status ${tx.status})`}`);
  }
  if (!tx.tracking_number) throw new ShippingError("Shippo returned a transaction without a tracking number");

  const carrier = tx.rate?.provider ?? "other";
  return {
    transactionId: tx.object_id,
    carrier,
    carrierLabel: carrier,
    trackingNumber: tx.tracking_number,
    trackingUrl: trackingUrlFor(carrier, tx.tracking_number, tx.tracking_url_provider),
    trackingStatus: tx.tracking_status?.status ?? null,
    labelUrl: tx.label_url,
    amountCents: Math.round(Number.parseFloat(tx.rate?.amount ?? "0") * 100),
    currency: tx.rate?.currency ?? "USD",
  };
}

/**
 * Creates the shipment and buys the cheapest SUITABLE rate (optionally only from one carrier).
 *
 * Returns the quote alongside the label so the caller can persist the shipment id (for the rate
 * preview) and surface address warnings in the audit trail.
 */
export async function buyCheapestLabel(
  order: Pick<OrderRow, "ship_to" | "email" | "customer_name" | "subtotal_cents" | "currency" | "country" | "id" | "order_number">,
  carrierPreference?: string | null,
  options: { itemCount?: number } = {}
): Promise<LabelResult & { shipmentId: string; addressWarnings: string[]; parcelCount: number; totalWeightLb: number }> {
  const quote = await createShipment(order, { itemCount: options.itemCount });
  const pool = carrierPreference ? quote.rates.filter((r) => r.provider.toLowerCase() === carrierPreference.toLowerCase()) : quote.rates;
  const rate = (pool.length ? pool : quote.rates)[0];
  if (!rate) {
    throw new ShippingError(
      quote.parcelCount > 1
        ? `No suitable multi-piece rate was returned for these ${quote.parcelCount} parcels. Enter the tracking number manually once the shipment is arranged.`
        : "No suitable shipping rates were returned for this address"
    );
  }

  const label = await buyLabel(rate.id, { orderId: order.id, orderNumber: order.order_number });
  return {
    ...label,
    shipmentId: quote.shipmentId,
    addressWarnings: quote.addressWarnings,
    parcelCount: quote.parcelCount,
    totalWeightLb: quote.totalWeightLb,
  };
}

/** Registers a non-Shippo tracking number so Shippo sends us carrier scan webhooks too. */
export async function registerTrack(carrier: string, trackingNumber: string): Promise<void> {
  await shippo("/tracks", { method: "POST", body: JSON.stringify({ carrier, tracking_number: trackingNumber }) });
}

/* ── Tracking webhooks ──────────────────────────────────────────────────────── */

export interface ShippoTrack {
  tracking_number?: string;
  carrier?: string;
  tracking_url_provider?: string | null;
  tracking_status?: {
    status?: "UNKNOWN" | "PRE_TRANSIT" | "TRANSIT" | "DELIVERED" | "RETURNED" | "FAILURE" | string;
    status_details?: string | null;
    status_date?: string | null;
    location?: string | null;
  } | null;
}

export interface MappedTrackEvent {
  /** order_events.type */
  type: "in_transit" | "out_for_delivery" | "delivered" | "exception" | "pre_transit";
  label: string;
  description: string;
  /** Terminal statuses move the order's own status forward. */
  terminal: "delivered" | "exception" | null;
  occurredAt: string;
  dedupeKey: string;
}

/**
 * Maps a Shippo tracking status onto an order event.
 *
 * Dedupe keys are STATE-based, not timestamp-based: a carrier that re-sends the same scan (or
 * Shippo retrying a webhook) must collapse onto the existing `order_events` row. The old keys
 * embedded `status_date`, so every redelivery produced a fresh timeline entry and a fresh email.
 */
export function mapTrackUpdate(track: ShippoTrack, fallbackCarrier: string): MappedTrackEvent | null {
  const status = (track.tracking_status?.status ?? "UNKNOWN").toUpperCase();
  const details = (track.tracking_status?.status_details ?? "").toLowerCase();
  const occurredAt = track.tracking_status?.status_date ?? new Date().toISOString();
  const location = track.tracking_status?.location ?? undefined;
  const where = location ? ` • ${location}` : "";
  const carrier = (track.carrier ?? fallbackCarrier).replace(/_/g, " ");
  const tracking = track.tracking_number ?? "unknown";

  if (status === "DELIVERED") {
    return { type: "delivered", label: "Delivered", description: `Delivered by ${carrier}${where}.`, terminal: "delivered", occurredAt, dedupeKey: `carrier:delivered:${tracking}` };
  }
  if (status === "FAILURE" || status === "RETURNED" || details.includes("fail") || details.includes("return")) {
    const key = status === "RETURNED" ? "returned" : "failure";
    return {
      type: "exception",
      label: status === "RETURNED" ? "Returned to sender" : "Delivery exception",
      description: `${carrier} reported: ${track.tracking_status?.status_details || status}${where}`,
      terminal: "exception",
      occurredAt,
      dedupeKey: `carrier:${key}:${tracking}`,
    };
  }
  if (details.includes("out_for_delivery") || details.includes("out for delivery")) {
    return { type: "out_for_delivery", label: "Out for delivery", description: `Out for delivery with ${carrier}${where}.`, terminal: null, occurredAt, dedupeKey: `carrier:out_for_delivery:${tracking}` };
  }
  if (status === "PRE_TRANSIT" || status === "UNKNOWN") {
    return { type: "pre_transit", label: "Label created", description: `${carrier} label created; awaiting first scan.`, terminal: null, occurredAt, dedupeKey: `carrier:pre_transit:${tracking}` };
  }
  return { type: "in_transit", label: "In transit", description: `In transit with ${carrier}${where}.`, terminal: null, occurredAt, dedupeKey: `carrier:transit:${tracking}` };
}
