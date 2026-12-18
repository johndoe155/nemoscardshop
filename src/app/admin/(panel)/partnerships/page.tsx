import type { InquiryRow } from "@/lib/db/database.types";
import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { listInquiriesPage } from "@/lib/db/inquiries";
import { InquiryRowActions } from "./InquiryRowActions";

const PAGE_SIZE = 25;

export default async function AdminPartnershipsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireAdminPage();
  const params = await searchParams;
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);

  let inquiries: InquiryRow[] = [];
  let total = 0;
  let totalPages = 1;
  let dbError: string | null = null;

  try {
    const result = await listInquiriesPage({ status: "all", page, pageSize: PAGE_SIZE });
    inquiries = result.rows;
    total = result.total;
    totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
  } catch (err) {
    dbError = (err as Error).message;
    console.error("[admin-partnerships] DB error:", err);
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-end gap-4">
        <div>
          <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">
            COMMUNITY &amp; B2B
          </div>
          <h1 className="font-display font-black text-[28px] uppercase tracking-tight">
            Partnership Pipeline
          </h1>
        </div>
        {!dbError ? (
          <div className="font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/40">
            {total} inquir{total === 1 ? "y" : "ies"} total
          </div>
        ) : null}
      </div>

      {dbError ? (
        <div className="p-4 border border-[#FF4D00]/40 bg-[#FF4D00]/5 font-mono text-[11px] text-[#FF4D00]">
          Couldn’t load inquiries: {dbError}
        </div>
      ) : null}

      <div className="overflow-x-auto border border-[#1A1A1A] bg-[#0F0F0F]">
        <table className="w-full text-left font-mono text-[12px]">
          <thead>
            <tr className="border-b border-[#1A1A1A] text-[#F5F3EF]/40 text-[10px] tracking-wider uppercase bg-[#141414]">
              <th className="py-3 px-4">Project</th>
              <th className="py-3 px-4">Contact</th>
              <th className="py-3 px-4">Run Size</th>
              <th className="py-3 px-4">Use / Intent</th>
              <th className="py-3 px-4">Budget / Timeline</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1A1A1A]">
            {inquiries.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-[#F5F3EF]/40 font-mono text-[11px]">
                  {page > 1 ? "Nothing on this page — try an older one." : "No partnership proposals yet — the pipeline is warming up."}
                </td>
              </tr>
            ) : (
              inquiries.map((inq) => (
                <tr key={inq.id} className="hover:bg-[#141414] transition-colors">
                  <td className="py-3 px-4 font-bold text-[#F5F3EF]">
                    <div>{inq.project_name}</div>
                    {inq.collection_link && (
                      <div className="text-[10px] text-[#F5F3EF]/40 font-mono">
                        {inq.collection_link.slice(0, 10)}...
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <div>{inq.email}</div>
                    {inq.x_handle && (
                      <div className="text-[10px] text-[#00E5FF]">@{inq.x_handle.replace("@", "")}</div>
                    )}
                  </td>
                  <td className="py-3 px-4 font-bold text-[#FFE600]">
                    {inq.collection_size} slabs
                  </td>
                  <td className="py-3 px-4 text-[#F5F3EF]/70 max-w-[200px] truncate">
                    {inq.intended_use}
                  </td>
                  <td className="py-3 px-4 text-[11px] text-[#F5F3EF]/60">
                    <div>{inq.budget_range || "Flexible"}</div>
                    <div className="text-[10px] text-[#F5F3EF]/40">{inq.timeline || "No timeline given"}</div>
                  </td>
                  <td className="py-3 px-4">
                    <span className="px-2 py-0.5 text-[10px] uppercase tracking-wider bg-[#1A1A1A] border border-[#2A2A2A]">
                      {inq.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right">
                    <InquiryRowActions inquiryId={inq.id} currentStatus={inq.status} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 ? (
        <nav aria-label="Partnership pages" className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/50">
          <a
            href={`/admin/partnerships?page=${Math.max(1, page - 1)}`}
            aria-disabled={page <= 1}
            className={page <= 1 ? "opacity-30 pointer-events-none" : "hover:text-white"}
          >
            ← Newer
          </a>
          <span>
            Page {page} / {totalPages}
          </span>
          <a
            href={`/admin/partnerships?page=${Math.min(totalPages, page + 1)}`}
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
