import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { listOutbox, type OutboxSummary } from "@/lib/db/outbox";
import { OutboxManager } from "./OutboxManager";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;
const STATUSES = ["all", "failed", "pending", "sent", "skipped"] as const;
type StatusFilter = (typeof STATUSES)[number];

export default async function AdminOutboxPage({ searchParams }: { searchParams: Promise<{ status?: string; page?: string }> }) {
  await requireAdminPage();
  const params = await searchParams;
  const status: StatusFilter = (STATUSES as readonly string[]).includes(params.status ?? "") ? (params.status as StatusFilter) : "all";
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);

  let rows: OutboxSummary[] = [];
  let total = 0;
  let totalPages = 1;
  let dbError: string | null = null;

  try {
    const result = await listOutbox({ status, page, pageSize: PAGE_SIZE });
    rows = result.rows;
    total = result.total;
    totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
  } catch (err) {
    dbError = (err as Error).message;
    console.error("[admin-outbox] DB error:", err);
  }

  const href = (next: { status?: StatusFilter; page?: number }) => {
    const query = new URLSearchParams();
    query.set("status", next.status ?? status);
    query.set("page", String(next.page ?? page));
    return `/admin/outbox?${query.toString()}`;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between items-end gap-4">
        <div>
          <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">Transactional email</div>
          <h1 className="font-display font-black text-[28px] uppercase tracking-tight">Email Outbox</h1>
          <p className="font-mono text-[11px] text-[#F5F3EF]/40 mt-2 max-w-[70ch]">
            Every message is queued here before it is sent and retried with backoff. Failed rows keep the provider’s last error; requeue
            one after fixing the cause (address, domain, template).
          </p>
        </div>

        <div className="flex flex-wrap gap-2 font-mono text-[10px] uppercase tracking-widest">
          {STATUSES.map((key) => (
            <a
              key={key}
              href={href({ status: key, page: 1 })}
              className={`px-3 py-2 border transition-colors ${
                status === key ? "border-[#FF4D00] text-[#FF4D00] bg-[#FF4D00]/5" : "border-[#2A2A2A] text-[#F5F3EF]/60 hover:text-white"
              }`}
            >
              {key}
            </a>
          ))}
        </div>
      </div>

      {dbError ? (
        <div className="p-4 border border-[#FF4D00]/40 bg-[#FF4D00]/5 font-mono text-[11px] text-[#FF4D00]">
          Couldn’t load the outbox: {dbError}
        </div>
      ) : (
        <>
          <div className="font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/30">
            {total} message{total === 1 ? "" : "s"} {status === "all" ? "" : `(${status})`}
          </div>
          <OutboxManager rows={rows} />
        </>
      )}

      {totalPages > 1 ? (
        <nav aria-label="Outbox pages" className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/50">
          <a href={href({ page: Math.max(1, page - 1) })} aria-disabled={page <= 1} className={page <= 1 ? "opacity-30 pointer-events-none" : "hover:text-white"}>
            ← Newer
          </a>
          <span>
            Page {page} / {totalPages}
          </span>
          <a href={href({ page: Math.min(totalPages, page + 1) })} aria-disabled={page >= totalPages} className={page >= totalPages ? "opacity-30 pointer-events-none" : "hover:text-white"}>
            Older →
          </a>
        </nav>
      ) : null}
    </div>
  );
}
