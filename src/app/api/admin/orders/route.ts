import { z } from "zod";
import { exportOrders, listOrders } from "@/lib/db/orders";
import { writeAudit } from "@/lib/db/audit";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { ApiError, ok, parse } from "@/lib/api/http";
import { ordersToCsv } from "@/lib/csv";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const listQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum([...ORDER_STATUSES, "all"]).catch("all"),
  paymentStatus: z.enum([...PAYMENT_STATUSES, "all"]).catch("all"),
  from: z.string().date().optional().or(z.literal("")),
  to: z.string().date().optional().or(z.literal("")),
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce.number().int().min(1).max(100).catch(25),
});

/** GET /api/admin/orders — JSON list (search/filter/pagination) or `?format=csv` for bookkeeping. */
export const GET = adminRoute(async (req, _ctx, authed, ipHash) => {
  const url = new URL(req.url);

  if (url.searchParams.get("format") === "csv") {
    // A CSV of every order is a bulk dump of names, emails, phones and home addresses. Staff need
    // the order list to do fulfilment; exporting the customer database is an owner decision.
    await requireOwnerApi();
    const result = await exportOrders();
    // A partial export must never look complete: the bookkeeper would reconcile against a file that
    // is silently missing orders. Refuse instead, and tell them what to do.
    if (result.truncated) {
      throw new ApiError(
        409,
        `This export would contain ${result.limit.toLocaleString()} orders, the safety cap. Narrow it by status or date range, or ask for a bigger cap.`,
        "export_too_large"
      );
    }
    await writeAudit({
      actor: authed.admin,
      action: "orders.export",
      entityType: "order",
      entityId: "all",
      entityLabel: `${result.rows.length} orders`,
      after: { rows: result.rows.length },
      ipHash,
    });
    const csv = ordersToCsv(result.rows);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="nemo-orders-${new Date().toISOString().slice(0, 10)}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const filters = parse(listQuerySchema, Object.fromEntries(url.searchParams.entries()));
  const page = await listOrders({
    q: filters.q,
    status: filters.status,
    paymentStatus: filters.paymentStatus,
    from: filters.from ? new Date(`${filters.from}T00:00:00.000Z`).toISOString() : undefined,
    to: filters.to ? new Date(`${filters.to}T23:59:59.999Z`).toISOString() : undefined,
    page: filters.page,
    pageSize: filters.pageSize,
  });
  return ok(page);
});
