import type { ContactMessageRow } from "@/lib/db/database.types";
import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { listMessagesPage } from "@/lib/db/messages";
import { MessageRowActions } from "./MessageRowActions";

const PAGE_SIZE = 25;

export default async function AdminMessagesPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireAdminPage();
  const params = await searchParams;
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);

  let messages: ContactMessageRow[] = [];
  let total = 0;
  let totalPages = 1;
  let dbError: string | null = null;

  try {
    const result = await listMessagesPage({ status: "all", page, pageSize: PAGE_SIZE });
    messages = result.rows;
    total = result.total;
    totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
  } catch (err) {
    dbError = (err as Error).message;
    console.error("[admin-messages] DB error:", err);
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-end gap-4">
        <div>
          <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">
            SUPPORT INBOX
          </div>
          <h1 className="font-display font-black text-[28px] uppercase tracking-tight">
            Customer Inquiries
          </h1>
        </div>
        {!dbError ? (
          <div className="font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/40">
            {total} message{total === 1 ? "" : "s"} total
          </div>
        ) : null}
      </div>

      {dbError ? (
        <div className="p-4 border border-[#FF4D00]/40 bg-[#FF4D00]/5 font-mono text-[11px] text-[#FF4D00]">
          Couldn’t load messages: {dbError}
        </div>
      ) : null}

      <div className="overflow-x-auto border border-[#1A1A1A] bg-[#0F0F0F]">
        <table className="w-full text-left font-mono text-[12px]">
          <thead>
            <tr className="border-b border-[#1A1A1A] text-[#F5F3EF]/40 text-[10px] tracking-wider uppercase bg-[#141414]">
              <th className="py-3 px-4">From</th>
              <th className="py-3 px-4">Subject</th>
              <th className="py-3 px-4">Message</th>
              <th className="py-3 px-4">Order Ref</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Received</th>
              <th className="py-3 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1A1A1A]">
            {messages.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-[#F5F3EF]/40 font-mono text-[11px]">
                  {page > 1 ? "Nothing on this page — try an older one." : "No support messages yet — the inbox is spotless."}
                </td>
              </tr>
            ) : (
              messages.map((m) => (
                <tr key={m.id} className="hover:bg-[#141414] transition-colors">
                  <td className="py-3 px-4">
                    <div className="font-bold text-[#F5F3EF]">{m.name}</div>
                    <div className="text-[10px] text-[#F5F3EF]/40">{m.email}</div>
                  </td>
                  <td className="py-3 px-4 text-[#FFE600] font-bold">
                    {m.subject}
                  </td>
                  <td className="py-3 px-4 text-[#F5F3EF]/70 max-w-[320px] whitespace-pre-wrap text-[11px]">
                    {m.message}
                  </td>
                  <td className="py-3 px-4 text-[11px] text-[#FF4D00]">
                    {m.order_number || "—"}
                  </td>
                  <td className="py-3 px-4">
                    <span className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-[#1A1A1A] border border-[#2A2A2A]">
                      {m.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right text-[11px] text-[#F5F3EF]/40">
                    {new Date(m.created_at).toLocaleDateString()}
                  </td>
                  <td className="py-3 px-4 text-right">
                    <MessageRowActions messageId={m.id} currentStatus={m.status} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 ? (
        <nav aria-label="Messages pages" className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/50">
          <a
            href={`/admin/messages?page=${Math.max(1, page - 1)}`}
            aria-disabled={page <= 1}
            className={page <= 1 ? "opacity-30 pointer-events-none" : "hover:text-white"}
          >
            ← Newer
          </a>
          <span>
            Page {page} / {totalPages}
          </span>
          <a
            href={`/admin/messages?page=${Math.min(totalPages, page + 1)}`}
            aria-disabled={page >= totalPages}
            className={page >= totalPages ? "opacity-30 pointer-events-none" : "hover:text-white"}
          >
            Older →
          </a>
        </nav>
      ) : null}
    </div>
  );
}
