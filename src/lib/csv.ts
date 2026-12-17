import "server-only";
import type { OrderRow } from "@/lib/db/database.types";
import { countryName } from "@/lib/countries";
import type { ShipAddress } from "@/lib/db/database.types";

/**
 * CSV generation for the orders export.
 *
 * Two things this file exists to prevent:
 *
 *  1. **Formula injection.** A customer can type anything into their shipping name. A cell that
 *     starts with `=`, `+`, `-`, `@`, or a control character (`\t`, `\r`) is executed as a formula
 *     by Excel / Numbers / Google Sheets when the bookkeeper opens the export — `=HYPERLINK(...)`
 *     exfiltrates the sheet, `=cmd|...` historically ran commands. Those cells are now prefixed
 *     with a single quote (the spreadsheet convention) and the leading character is neutralised.
 *  2. **Silent truncation.** The export used to stop at whatever PostgREST returned (~1000 rows
 *     regardless of the requested 5000), so a busy month produced a short file that looked
 *     complete. `exportOrders()` now pages, and the route refuses to emit a partial file.
 */

/** Characters a spreadsheet interprets as the start of a formula. */
const FORMULA_PREFIX = /^[=+\-@\u0009\u000D]/;

/**
 * Neutralises a value so a spreadsheet treats it as text, never as a formula.
 *
 * Excel/Sheets/Numbers ignore leading whitespace when deciding, so the check runs against the first
 * NON-WHITESPACE character — `"  =HYPERLINK(...)"` is just as dangerous as the unpadded form. Tabs
 * and carriage returns are folded to spaces first (they are also the vector for header-splitting),
 * and any cell whose payload starts with a formula lead-in gets a literal apostrophe, which both
 * Excel and Sheets strip on display and never execute.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = String(value)
    // Unicode line separators and bare CR/LF inside a cell break the row grid when quoted.
    .replace(/[\u2028\u2029]/g, " ")
    .replace(/\r\n?/g, " ")
    .replace(/\t/g, " ");

  if (FORMULA_PREFIX.test(text.replace(/^\s+/, ""))) text = `'${text}`;

  if (/[",;]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsvRows(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) lines.push(row.map(escapeCsvCell).join(","));
  // BOM keeps Excel happy with UTF-8 names; CRLF is the RFC 4180 line ending.
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

const HEADERS = [
  "Order number",
  "Placed",
  "Status",
  "Payment status",
  "Customer",
  "Email",
  "Phone",
  "Address line 1",
  "Address line 2",
  "City",
  "State",
  "Postal code",
  "Country",
  "Carrier",
  "Tracking number",
  "Tracking URL",
  "Subtotal (cents)",
  "Shipping (cents)",
  "Tax (cents)",
  "Total (cents)",
  "Refunded (cents)",
  "Stripe session",
  "Stripe payment intent",
] as const;

/**
 * Orders store the destination as a single `ship_to` JSONB document, so the export flattens it here
 * (one column per address line keeps the file usable in a spreadsheet without JSON parsing).
 */
function shipTo(order: OrderRow): Partial<ShipAddress> {
  const value = order.ship_to;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as unknown as Partial<ShipAddress>) : {};
}

export function ordersToCsv(orders: readonly OrderRow[]): string {
  const rows = orders.map((o) => {
    const address = shipTo(o);
    const country = address.country ?? o.country;
    return [
    o.order_number,
    o.created_at,
    o.status,
    o.payment_status,
    o.customer_name,
    o.email,
    o.phone ?? address.phone ?? "",
    address.line1 ?? "",
    address.line2 ?? "",
    address.city ?? "",
    address.state ?? "",
    address.postal ?? "",
    country ? countryName(country) : "",
    o.shipping_carrier ?? "",
    o.tracking_number ?? "",
    o.tracking_url ?? "",
    o.subtotal_cents,
    o.shipping_cents,
    o.tax_cents,
    o.total_cents,
    o.refunded_cents,
    o.stripe_session_id ?? "",
    o.stripe_payment_intent_id ?? "",
    ];
  });
  return toCsvRows(HEADERS, rows);
}

export const ORDER_CSV_HEADERS = HEADERS;
