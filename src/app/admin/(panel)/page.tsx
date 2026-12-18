import { ArrowIcon } from "@/components/ui/ArrowIcon";
import type { OrderRow, InquiryRow, ContactMessageRow } from "@/lib/db/database.types";
import Link from "next/link";
import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { dashboardStats, listOrders } from "@/lib/db/orders";
import { listInquiriesPage } from "@/lib/db/inquiries";
import { listMessagesPage } from "@/lib/db/messages";
import { formatCents } from "@/lib/pricing/catalog";

const RECENT_PAGE_SIZE = 10;

export default async function AdminDashboardPage() {
  const { admin } = await requireAdminPage();
  const isOwner = admin.role === "owner";

  let orders: OrderRow[] = [];
  let inquiries: InquiryRow[] = [];
  let messages: ContactMessageRow[] = [];
  let stats: Awaited<ReturnType<typeof dashboardStats>> | null = null;
  let dbError: string | null = null;

  try {
    // Metrics are exact counts over the whole table (plus a paged revenue sum), never derived from
    // the ten newest orders the table below shows.
    const [statsResult, ordersResult, inquiriesResult, messagesResult] = await Promise.all([
      dashboardStats(),
      listOrders({ pageSize: RECENT_PAGE_SIZE }),
      listInquiriesPage({ status: "all", page: 1, pageSize: 5 }),
      listMessagesPage({ status: "all", page: 1, pageSize: 5 }),
    ]);
    stats = statsResult;
    orders = ordersResult.rows;
    inquiries = inquiriesResult.rows;
    messages = messagesResult.rows;
  } catch (err) {
    dbError = (err as Error).message;
    console.warn("[admin-dashboard] DB load warning:", dbError);
  }

  return (
    <div className="space-y-10">
      <div>
        <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">
          OPERATIONS OVERVIEW
        </div>
        <h1 className="font-display font-black text-[28px] uppercase tracking-tight">
          Nemo Command Center
        </h1>
      </div>

      {dbError ? (
        <div className="p-4 border border-[#FF4D00]/40 bg-[#FF4D00]/5 font-mono text-[11px] text-[#FF4D00]">
          Couldn’t load the dashboard: {dbError}
        </div>
      ) : null}

      {/* Metrics Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A]">
          <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 uppercase mb-2">
            Active Slab Jobs
          </div>
          <div className="font-display font-black text-[32px] text-[#00E5FF]">
            {stats ? stats.awaitingProduction + stats.inProduction : "—"}
          </div>
          <div className="font-mono text-[11px] text-[#F5F3EF]/50 mt-1">
            {stats ? `${stats.awaitingProduction} awaiting • ${stats.inProduction} in production` : "In queue / design / production"}
          </div>
        </div>

        <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A]">
          <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 uppercase mb-2">
            Orders
          </div>
          <div className="font-display font-black text-[32px] text-[#F5F3EF]">
            {stats ? stats.totalOrders : "—"}
          </div>
          <div className="font-mono text-[11px] text-[#F5F3EF]/50 mt-1">
            {stats ? `${stats.paidOrders} paid • ${stats.shipped} shipped` : "All time"}
          </div>
        </div>

        <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A]">
          <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 uppercase mb-2">
            Net Revenue
          </div>
          <div className="font-display font-black text-[32px] text-[#FFE600]">
            {stats ? formatCents(stats.revenueCents) : "—"}
          </div>
          <div className="font-mono text-[11px] text-[#F5F3EF]/50 mt-1">
            {stats ? `${formatCents(stats.last7DaysCents)} in the last 7 days` : "Paid orders, less refunds"}
          </div>
        </div>

        <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A]">
          <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 uppercase mb-2">
            Pending Inquiries
          </div>
          <div className="font-display font-black text-[32px] text-[#FF4D00]">
            {stats ? stats.newInquiries : "—"}
          </div>
          <div className="font-mono text-[11px] text-[#F5F3EF]/50 mt-1">
            {stats ? `${stats.newMessages} unread message${stats.newMessages === 1 ? "" : "s"}` : "New community partnerships"}
          </div>
        </div>
      </div>

      {/* Email outbox health — a stuck confirmation is a support ticket waiting to happen. */}
      <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] flex flex-wrap items-center justify-between gap-4 font-mono text-[12px]">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
          <div>
            <span className="text-[10px] tracking-widest uppercase text-[#F5F3EF]/40 block mb-1">Email failed</span>
            <span className={`font-display font-black text-[24px] ${stats && stats.failedEmails > 0 ? "text-[#FF4D00]" : "text-[#F5F3EF]"}`}>
              {stats ? stats.failedEmails : "—"}
            </span>
          </div>
          <div>
            <span className="text-[10px] tracking-widest uppercase text-[#F5F3EF]/40 block mb-1">Email pending</span>
            <span className="font-display font-black text-[24px] text-[#F5F3EF]">{stats ? stats.pendingEmails : "—"}</span>
          </div>
          <p className="text-[11px] text-[#F5F3EF]/40 max-w-[46ch]">
            Transactional email is queued first and retried hourly. Failed messages are kept with their last error so they can be requeued.
          </p>
        </div>
        <Link href="/admin/outbox" className="text-[11px] text-[#FF4D00] hover:underline uppercase">
          Open outbox<ArrowIcon direction="right" className="ml-1.5" />
        </Link>
      </div>

      {/* Recent Orders Table */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display font-bold text-[18px] uppercase tracking-tight">
            Recent Orders
          </h2>
          <div className="flex gap-2">
            {/* The CSV route is owner-only; staff used to be shown a link that answered 403. */}
            {isOwner ? (
              <a
                href="/api/admin/orders?format=csv"
                className="px-3 py-1.5 bg-[#141414] border border-[#2A2A2A] font-mono text-[11px] tracking-wider uppercase text-[#F5F3EF]/70 hover:text-white hover:border-[#FF4D00]/50"
              >
                Export CSV
              </a>
            ) : null}
            <Link
              href="/admin/orders"
              className="px-3 py-1.5 bg-[#FF4D00] text-white font-mono text-[11px] tracking-wider uppercase hover:bg-[#FF4D00]/80"
            >
              All Orders<ArrowIcon direction="right" className="ml-1.5" />
            </Link>
          </div>
        </div>

        <div className="overflow-x-auto border border-[#1A1A1A] bg-[#0F0F0F]">
          <table className="w-full text-left font-mono text-[12px]">
            <thead>
              <tr className="border-b border-[#1A1A1A] text-[#F5F3EF]/40 text-[10px] tracking-wider uppercase bg-[#141414]">
                <th className="py-3 px-4">Order #</th>
                <th className="py-3 px-4">Customer</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Payment</th>
                <th className="py-3 px-4 text-right">Total</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1A1A1A]">
              {orders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-[#F5F3EF]/40 font-mono text-[11px]">
                    No orders yet — the registry is waiting for its first one.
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
                      <span className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-[#1A1A1A] border border-[#2A2A2A]">
                        {o.status.replace("_", " ")}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`px-2 py-0.5 text-[10px] uppercase tracking-wider ${
                          o.payment_status === "paid"
                            ? "bg-[#00E5FF]/10 text-[#00E5FF] border border-[#00E5FF]/30"
                            : "bg-[#FFE600]/10 text-[#FFE600] border border-[#FFE600]/30"
                        }`}
                      >
                        {o.payment_status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      {formatCents(o.total_cents)}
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
        <p className="font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/30">
          The {RECENT_PAGE_SIZE} newest orders. Totals above count every order.
        </p>
      </div>

      {/* Split Rows: Partnerships & Contact Messages */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display font-bold text-[16px] uppercase tracking-tight">
              Partnership Inquiries
            </h2>
            <Link href="/admin/partnerships" className="font-mono text-[11px] text-[#FF4D00] hover:underline uppercase">
              View All<ArrowIcon direction="right" className="ml-1.5" />
            </Link>
          </div>
          <div className="p-4 bg-[#0F0F0F] border border-[#1A1A1A] space-y-3 font-mono text-[12px]">
            {inquiries.length === 0 ? (
              <div className="py-6 text-center text-[#F5F3EF]/40 text-[11px]">No partnership inquiries yet.</div>
            ) : (
              inquiries.map((inq) => (
                <div key={inq.id} className="p-3 bg-[#141414] border border-[#222] flex justify-between items-center">
                  <div>
                    <div className="font-bold text-[#F5F3EF]">{inq.project_name}</div>
                    <div className="text-[10px] text-[#F5F3EF]/50">{inq.email} • {inq.collection_size} units</div>
                  </div>
                  <span className="px-2 py-0.5 text-[9px] uppercase tracking-wider bg-[#1A1A1A] border border-[#2A2A2A]">
                    {inq.status}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display font-bold text-[16px] uppercase tracking-tight">
              Customer Contact Messages
            </h2>
            <Link href="/admin/messages" className="font-mono text-[11px] text-[#FF4D00] hover:underline uppercase">
              View All<ArrowIcon direction="right" className="ml-1.5" />
            </Link>
          </div>
          <div className="p-4 bg-[#0F0F0F] border border-[#1A1A1A] space-y-3 font-mono text-[12px]">
            {messages.length === 0 ? (
              <div className="py-6 text-center text-[#F5F3EF]/40 text-[11px]">No messages yet — inbox is spotless.</div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="p-3 bg-[#141414] border border-[#222] flex justify-between items-center">
                  <div>
                    <div className="font-bold text-[#F5F3EF]">{m.name}</div>
                    <div className="text-[10px] text-[#F5F3EF]/50">{m.email} • {m.subject}</div>
                  </div>
                  <span className="px-2 py-0.5 text-[9px] uppercase tracking-wider bg-[#1A1A1A] border border-[#2A2A2A]">
                    {m.status}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
