import type { OrderEventRow, OrderItemRow, OrderRow } from "@/lib/db/database.types";
import type { ShopSettings } from "@/lib/db/settings";
import { FINISH_LABELS, SLAB_SPECS, type FinishId, type SlabId } from "@/lib/pricing/catalog";

/**
 * Turns an order + its `order_events` into the customer-facing timeline. Every date shown is either
 * a real event timestamp or an estimate computed from the production-time settings — nothing is
 * typed in by hand.
 */

export const MILESTONES = ["received", "in_design", "in_production", "shipped", "delivered"] as const;
export type Milestone = (typeof MILESTONES)[number];

export interface DateWindow {
  start: string; // ISO date (yyyy-mm-dd)
  end: string;
}

export interface TimelineStep {
  key: Milestone;
  label: string;
  description: string;
  state: "done" | "current" | "upcoming" | "cancelled";
  /** Real timestamp when the step happened. */
  at: string | null;
  /** Estimated window when it has not happened yet. */
  estimate: DateWindow | null;
}

export interface ActivityItem {
  type: string;
  label: string | null;
  description: string | null;
  at: string;
}

export interface OrderTimeline {
  steps: TimelineStep[];
  /** Index of the current step, or -1 when everything is done / cancelled. */
  currentIndex: number;
  etaShip: DateWindow | null;
  etaDelivery: DateWindow | null;
}

export interface PublicOrderItem {
  title: string;
  finish: string;
  slab: string;
  quantity: number;
}

export interface PublicOrder {
  orderNumber: string;
  status: OrderRow["status"];
  paymentStatus: OrderRow["payment_status"];
  createdAt: string;
  summary: string;
  items: PublicOrderItem[];
  tracking: { carrier: string | null; number: string | null; url: string | null } | null;
  timeline: OrderTimeline;
  activity: ActivityItem[];
  supportEmail: string;
  trackUrl: string;
}

const DAY = 86_400_000;

function addDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * DAY).toISOString().slice(0, 10);
}

function shipWindow(createdAt: string, s: Pick<ShopSettings, "productionDaysMin" | "productionDaysMax">): DateWindow {
  return { start: addDays(createdAt, s.productionDaysMin), end: addDays(createdAt, s.productionDaysMax) };
}

function deliveryWindow(shipDate: string, country: string): DateWindow {
  const domestic = country.toUpperCase() === "US";
  return { start: addDays(shipDate, domestic ? 3 : 7), end: addDays(shipDate, domestic ? 6 : 14) };
}

function formatWindow(w: DateWindow | null): string {
  if (!w) return "";
  const f = (d: string) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return w.start === w.end ? f(w.start) : `${f(w.start)} – ${f(w.end)}`;
}

function milestoneEvent(events: OrderEventRow[], key: Milestone): OrderEventRow | undefined {
  return events.find((e) => e.type === key);
}

export function buildTimeline(order: Pick<OrderRow, "created_at" | "status" | "country" | "shipping_carrier" | "tracking_number">, events: OrderEventRow[], settings: Pick<ShopSettings, "productionDaysMin" | "productionDaysMax">): OrderTimeline {
  const cancelled = order.status === "cancelled";
  const etaShip = shipWindow(order.created_at, settings);
  const etaDelivery = deliveryWindow(etaShip.end, order.country);

  let currentFound = false;
  const steps: TimelineStep[] = MILESTONES.map((key) => {
    const ev = milestoneEvent(events, key);
    const done = Boolean(ev);
    let state: TimelineStep["state"];
    if (done) state = "done";
    else if (cancelled) state = "cancelled";
    else if (!currentFound) {
      state = "current";
      currentFound = true;
    } else state = "upcoming";

    let estimate: DateWindow | null = null;
    if (!done) {
      estimate =
        key === "received"
          ? { start: order.created_at.slice(0, 10), end: order.created_at.slice(0, 10) }
          : key === "in_design"
            ? { start: addDays(order.created_at, 0), end: addDays(order.created_at, 1) }
            : key === "in_production"
              ? { start: addDays(order.created_at, 1), end: addDays(order.created_at, 2) }
              : key === "shipped"
                ? etaShip
                : deliveryWindow(etaShip.end, order.country);
    }

    const description = describe(key, done, order, estimate);
    return { key, label: LABELS[key], description, state, at: ev?.occurred_at ?? null, estimate };
  });

  // "Current" is the first milestone without an event. If everything is done there is none.
  const currentIndex = steps.findIndex((s) => s.state === "current");
  return { steps, currentIndex, etaShip: cancelled ? null : etaShip, etaDelivery: cancelled ? null : etaDelivery };
}

const LABELS: Record<Milestone, string> = {
  received: "Received",
  in_design: "In Design",
  in_production: "In Production",
  shipped: "Shipped",
  delivered: "Delivered",
};

function describe(key: Milestone, done: boolean, order: Pick<OrderRow, "shipping_carrier" | "tracking_number">, estimate: DateWindow | null): string {
  const est = estimate ? formatWindow(estimate) : "";
  switch (key) {
    case "received":
      return done ? "Payment confirmed • your artwork is safe in the vault" : `Est. ${est}`;
    case "in_design":
      return done ? "Colours corrected and proofed, ready for the press" : `Est. ${est}`;
    case "in_production":
      return done ? "Printing, foiling and sealing your slab shut" : `Est. ${est}`;
    case "shipped":
      return done
        ? `Shipped via ${order.shipping_carrier ?? "carrier"}${order.tracking_number ? ` • ${order.tracking_number}` : ""}`
        : `Est. ${est}`;
    case "delivered":
      return done ? "Delivered • post it and tag @nemoscardshop (we repost the good ones)" : `Est. ${est}`;
  }
}

/**
 * Event types a customer may see on their own timeline.
 *
 * `note` is deliberately absent: `addNote`, the review-hold bookkeeping and the payment
 * reconciliation entries in the Stripe webhook all write `note` events, and they are internal staff
 * commentary ("Cleared from the order page", "amount mismatch", "oversold"). Publishing them put
 * staff notes and automated finance warnings in front of the buyer.
 */
const ACTIVITY_TYPES = new Set(["in_transit", "out_for_delivery", "exception", "pre_transit", "returned", "refunded", "payment_failed", "cancelled"]);

export function toPublicOrder(
  order: OrderRow,
  items: OrderItemRow[],
  events: OrderEventRow[],
  settings: Pick<ShopSettings, "productionDaysMin" | "productionDaysMax" | "supportEmail">,
  trackUrl: string
): PublicOrder {
  const publicItems: PublicOrderItem[] = items.map((i) => ({
    title: i.title,
    finish: FINISH_LABELS[i.finish as FinishId] ?? i.finish,
    slab: SLAB_SPECS[i.slab as SlabId]?.label ?? i.slab,
    quantity: i.quantity,
  }));

  const summary = publicItems
    .slice(0, 2)
    .map((i) => `${i.title} • ${i.finish}`)
    .join(" + ");

  const activity: ActivityItem[] = events
    .filter((e) => ACTIVITY_TYPES.has(e.type))
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
    .slice(0, 6)
    .map((e) => ({ type: e.type, label: e.label, description: e.description, at: e.occurred_at }));

  return {
    orderNumber: order.order_number,
    status: order.status,
    paymentStatus: order.payment_status,
    createdAt: order.created_at,
    summary,
    items: publicItems,
    tracking: order.tracking_number ? { carrier: order.shipping_carrier, number: order.tracking_number, url: order.tracking_url } : null,
    timeline: buildTimeline(order, events, settings),
    activity,
    supportEmail: settings.supportEmail,
    trackUrl,
  };
}

/** Customer-facing label for an event type (timeline "latest scans" list). */
export function activityLabel(type: string): string {
  switch (type) {
    case "in_transit":
      return "In transit";
    case "out_for_delivery":
      return "Out for delivery";
    case "pre_transit":
      return "Label created";
    case "exception":
      return "Delivery exception";
    case "returned":
      return "Returned to sender";
    case "refunded":
      return "Refunded";
    case "payment_failed":
      return "Payment failed";
    case "cancelled":
      return "Cancelled";
    default:
      return type.replace(/_/g, " ");
  }
}
