import type { OrderStatus } from "@/lib/db/database.types";

/**
 * Order status state machine — the single source of truth for "what may follow what".
 *
 * Before this existed, `changeOrderStatus` accepted any of the six statuses, so a `delivered`
 * order could be walked back to `received` (wiping the customer's completed timeline), and the
 * cancel path never refunded anything. The transition table is mirrored by a database trigger
 * (see supabase/migrations/20261201000002_orders_lifecycle.sql) so no route, script or manual SQL
 * can bypass it either.
 *
 * Lifecycle:
 *
 *   received ──▶ in_design ──▶ in_production ──▶ shipped ──▶ delivered
 *       │            │               │              │
 *       └────────────┴───────────────┴──────────────┴────▶ cancelled
 *
 *   delivered / cancelled are terminal.
 *
 * `received → in_production` is allowed because a simple order can skip design; nothing is allowed
 * to run backwards, and nothing leaves a terminal state.
 */

export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  received: ["in_design", "in_production", "cancelled"],
  in_design: ["in_production", "cancelled"],
  in_production: ["shipped", "cancelled"],
  shipped: ["delivered", "cancelled"],
  delivered: [],
  cancelled: [],
};

export const TERMINAL_STATUSES: readonly OrderStatus[] = ["delivered", "cancelled"];

/** Statuses at which money must go back to the customer if the order is cancelled. */
export const REFUNDABLE_ON_CANCEL: readonly OrderStatus[] = ["received", "in_design", "in_production", "shipped"];

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  if (from === to) return true; // idempotent no-ops are fine
  return ORDER_TRANSITIONS[from].includes(to);
}

export function isTerminal(status: OrderStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/** Human-readable reason a transition is refused (shown verbatim in the admin UI). */
export function explainTransition(from: OrderStatus, to: OrderStatus): string {
  if (from === to) return `The order is already ${label(from)}.`;
  if (isTerminal(from)) {
    return `This order is ${label(from)} and can't move again. Open a new order, or add a note to the timeline.`;
  }
  const allowed = ORDER_TRANSITIONS[from].map(label).join(", ");
  return `An order that is ${label(from)} can only move to: ${allowed}.`;
}

export function label(status: OrderStatus): string {
  return (
    {
      received: "Received",
      in_design: "In design",
      in_production: "In production",
      shipped: "Shipped",
      delivered: "Delivered",
      cancelled: "Cancelled",
    } as const
  )[status];
}

/** The statuses the admin UI should offer as buttons for the order's current state. */
export function nextStatuses(from: OrderStatus): OrderStatus[] {
  return [...ORDER_TRANSITIONS[from]];
}

/** Timeline milestones that count as "the shop is working on it" (used by the purge job). */
export function isPreShipment(status: OrderStatus): boolean {
  return status === "received" || status === "in_design" || status === "in_production";
}
