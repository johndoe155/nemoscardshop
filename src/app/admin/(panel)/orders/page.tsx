import { ArrowIcon } from "@/components/ui/ArrowIcon";
import type { OrderRow, OrderStatus, PaymentStatus } from "@/lib/db/database.types";
import Link from "next/link";
import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { listOrders } from "@/lib/db/orders";
import { formatCents } from "@/lib/pricing/catalog";
import { Select } from "@/components/picker/Select";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "@/lib/validators";

const JOB_STATUS_LABELS: Record<OrderStatus, string> = {
  received: "Received",
  in_design: "In Design",
  in_production: "In Production",
  shipped: "Shipped",
  delivered: "Delivered",
  cancelled: "Cancelled",
};
const PAYMENT_LABELS: Record<PaymentStatus, string> = {
  paid: "Paid",
  refunded: "Refunded",
  partially_refunded: "Partially Refunded",
  failed: "Failed",
};

/** Built from the schema the list route parses with — the screen cannot offer a filter it would ignore. */
const JOB_STATUS_OPTIONS = [
  { value: "", label: "All Job Statuses" },
  ...ORDER_STATUSES.map((value) => ({ value, label: JOB_STATUS_LABELS[value] })),
];

const PAYMENT_OPTIONS = [
  { value: "", label: "All Payment States" },
  ...PAYMENT_STATUSES.map((value) => ({ value, label: PAYMENT_LABELS[value] })),
];
interface OrdersPageProps {
  searchParams: Promise<{ q?: string; status?: string; payment?: string }>;
}

export default async function AdminOrdersPage({ searchParams }: OrdersPageProps) {
  const { admin } = await requireAdminPage();
  const { q, status, payment } = await searchParams;

  let orders: OrderRow[] = [];
  try {
    const res = await listOrders({
      q: q,
      status: status as OrderStatus,
      paymentStatus: payment as PaymentStatus,
      pageSize: 100,
    });
    orders = res.rows;
  } catch (err) {
    console.warn("[admin-orders] DB load error:", (err as Error).message);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">
            FULFILLMENT
          </div>
          <h1 className="font-display font-black text-[28px] uppercase tracking-tight">
            Order Registry
          </h1>
        </div>

        {/* The CSV route is owner-only (it exports every order); staff were shown a link that 403'd. */}
        {admin.role === "owner" ? (
          <div className="flex items-center gap-3">
            <a
              href="/api/admin/orders?format=csv"
              className="px-4 py-2 bg-[#141414] border border-[#2A2A2A] font-mono text-[11px] tracking-wider uppercase text-[#F5F3EF]/70 hover:text-white hover:border-[#FF4D00]/50"
            >
              Export All CSV
            </a>
          </div>
        ) : null}
      </div>

      {/* Filter Bar */}
      <form method="GET" className="p-4 bg-[#0F0F0F] border border-[#1A1A1A] flex flex-wrap gap-4 items-center">
        <div className="flex-1 min-w-[240px]">
          <input
            name="q"
            defaultValue={q || ""}
            placeholder="Search by order #, email, customer name..."
            className="w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] font-mono text-[12px] text-[#F5F3EF] focus:border-[#FF4D00]/70 focus:outline-none"
          />
        </div>

        <Select name="status" label="Job status" size="compact" defaultValue={status || ""} options={JOB_STATUS_OPTIONS} panelMinWidth={208} className="w-full sm:w-[208px]" />

        <Select name="payment" label="Payment state" size="compact" defaultValue={payment || ""} options={PAYMENT_OPTIONS} panelMinWidth={208} className="w-full sm:w-[208px]" />

        <button
          type="submit"
          className="h-10 px-5 bg-[#FF4D00] text-white font-mono text-[11px] tracking-wider uppercase hover:bg-[#FF4D00]/80 font-bold"
        >
          Filter
        </button>

        {(q || status || payment) && (
          <Link
            href="/admin/orders"
            className="h-10 px-3 flex items-center font-mono text-[11px] text-[#F5F3EF]/40 hover:text-[#FF4D00]"
          >
            Clear
          </Link>
        )}
      </form>

      {/* Orders Table */}
      <div className="overflow-x-auto border border-[#1A1A1A] bg-[#0F0F0F]">
        <table className="w-full text-left font-mono text-[12px]">
          <thead>
            <tr className="border-b border-[#1A1A1A] text-[#F5F3EF]/40 text-[10px] tracking-wider uppercase bg-[#141414]">
              <th className="py-3 px-4">Order #</th>
              <th className="py-3 px-4">Customer</th>
              <th className="py-3 px-4">Items / Finish</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4">Payment</th>
              <th className="py-3 px-4 text-right">Total</th>
              <th className="py-3 px-4 text-right">Created</th>
              <th className="py-3 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1A1A1A]">
            {orders.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-12 text-center text-[#F5F3EF]/40 font-mono text-[11px]">
                  No orders match those filters — try widening them.
                </td>
              </tr>
            ) : (
              orders.map((o) => (
                <tr key={o.id} className="hover:bg-[#141414] transition-colors">
                  <td className="py-3 px-4 font-bold text-[#FF4D00]">
                    <Link href={`/admin/orders/${o.id}`} className="hover:underline">
                      {o.order_number}
                    </Link>
                  </td>
                  <td className="py-3 px-4">
                    <div>{o.customer_name || "—"}</div>
                    <div className="text-[10px] text-[#F5F3EF]/40">{o.email}</div>
                  </td>
                  <td className="py-3 px-4">
                    <span className="text-[11px] text-[#F5F3EF]/80">
                      Slab Job
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    <span className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-[#1A1A1A] border border-[#2A2A2A]">
                      {o.status.replace("_", " ")}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 text-[10px] uppercase tracking-wider ${
                          o.payment_status === "paid"
                            ? "bg-[#00E5FF]/10 text-[#00E5FF] border border-[#00E5FF]/30"
                            : "bg-[#FFE600]/10 text-[#FFE600] border border-[#FFE600]/30"
                        }`}
                      >
                        {o.payment_status.replace("_", " ")}
                      </span>
                      {/* Neither a chargeback nor a failed refund changes `payment_status`, so without
                          these the owner only finds out from an alert. */}
                      {o.dispute_status && (
                        <span className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-[#FF4D00]/20 text-[#FF4D00] border border-[#FF4D00]">
                          Disputed
                        </span>
                      )}
                      {o.refund_failed_at && (
                        <span className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-[#FF4D00]/20 text-[#FF4D00] border border-[#FF4D00]">
                          Refund failed
                        </span>
                      )}
                      {o.review_required && (
                        <span className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-[#FFE600]/10 text-[#FFE600] border border-[#FFE600]/40">
                          Hold
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right">
                    {formatCents(o.total_cents)}
                  </td>
                  <td className="py-3 px-4 text-right text-[11px] text-[#F5F3EF]/40">
                    {new Date(o.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                  </td>
                  <td className="py-3 px-4 text-right">
                    <Link
                      href={`/admin/orders/${o.id}`}
                      className="text-[#FF4D00] hover:underline font-bold"
                    >
                      Manage<ArrowIcon direction="right" className="ml-1.5" />
                    </Link>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
