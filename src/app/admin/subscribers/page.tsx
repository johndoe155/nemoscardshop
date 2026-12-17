import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { listSubscribersPage } from "@/lib/db/subscribers";
import type { SubscriberRow } from "@/lib/db/subscribers";
import { SubscribersManager } from "./SubscribersManager";

export const dynamic = "force-dynamic";

const TABS = [
  { key: "all", label: "All" },
  { key: "confirmed", label: "Confirmed" },
  { key: "pending", label: "Pending" },
  { key: "unsubscribed", label: "Unsubscribed" },
] as const;

type StatusFilter = (typeof TABS)[number]["key"];

/**
 * Newsletter subscribers.
 *
 * The double opt-in flow wrote rows nobody could see: `listSubscribers` existed and was never called
 * from a page, so a confirmed subscriber was invisible, a provider-sync failure was invisible, and
 * the only way to answer "how many people are on the list" was SQL. Status counts are read from the
 * same query as the page (see `listSubscribersPage`) so the totals can't drift from the rows, and
 * the search box and status tabs are plain GET parameters so a filtered view is a shareable URL.
 */
export default async function AdminSubscribersPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string; page?: string }> }) {
  await requireAdminPage();
  const params = await searchParams;
  const status: StatusFilter = (TABS.map((tab) => tab.key) as string[]).includes(params.status ?? "") ? (params.status as StatusFilter) : "all";
  const query = (params.q ?? "").trim().slice(0, 120);
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);

  let rows: SubscriberRow[] = [];
  let counts = { confirmed: 0, pending: 0, unsubscribed: 0, total: 0 };
  let total = 0;
  let totalPages = 1;
  let dbError: string | null = null;

  try {
    const result = await listSubscribersPage({ status, q: query || undefined, page, pageSize: 50 });
    rows = result.rows;
    counts = result.counts;
    total = result.total;
    totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
  } catch (err) {
    dbError = (err as Error).message;
    console.error("[admin-subscribers] DB error:", err);
  }

  const href = (next: { status?: StatusFilter; page?: number }) => {
    const search = new URLSearchParams();
    search.set("status", next.status ?? status);
    if (query) search.set("q", query);
    search.set("page", String(next.page ?? page));
    return `/admin/subscribers?${search.toString()}`;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between items-end gap-4">
        <div>
          <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">Marketing</div>
          <h1 className="font-display font-black text-[28px] uppercase tracking-tight">Subscribers</h1>
          <p className="font-mono text-[11px] text-[#F5F3EF]/40 mt-2">
            Double opt-in only. Unsubscribes propagate to the marketing provider.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 font-mono text-[10px] uppercase tracking-widest">
          {[
            { key: "all", label: "All", value: counts.total },
            { key: "confirmed", label: "Confirmed", value: counts.confirmed },
            { key: "pending", label: "Pending", value: counts.pending },
            { key: "unsubscribed", label: "Unsubscribed", value: counts.unsubscribed },
          ].map((tab) => (
            <a
              key={tab.key}
              href={href({ status: tab.key as StatusFilter, page: 1 })}
              className={`px-3 py-2 border transition-colors ${
                status === tab.key ? "border-[#FF4D00] text-[#FF4D00] bg-[#FF4D00]/5" : "border-[#2A2A2A] text-[#F5F3EF]/60 hover:text-white"
              }`}
            >
              {tab.label} <span className="text-[#F5F3EF]/35">{tab.value}</span>
            </a>
          ))}
        </div>
      </div>

      <form method="GET" className="p-4 bg-[#0F0F0F] border border-[#1A1A1A] flex flex-wrap items-end gap-3 font-mono text-[12px]">
        <input type="hidden" name="status" value={status} />
        <div className="flex-1 min-w-[240px]">
          <label htmlFor="subscriber-q" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
            Search by email
          </label>
          <input
            id="subscriber-q"
            name="q"
            type="search"
            defaultValue={query}
            placeholder="name@domain.com"
            className="w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] placeholder:text-[#F5F3EF]/25"
          />
        </div>
        <button
          type="submit"
          className="h-10 px-6 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors"
        >
          Search
        </button>
        {query ? (
          <a href={`/admin/subscribers?status=${status}`} className="h-10 px-4 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:text-white inline-flex items-center">
            Clear
          </a>
        ) : null}
      </form>

      {dbError ? (
        <div className="p-4 border border-[#FF4D00]/40 bg-[#FF4D00]/5 font-mono text-[11px] text-[#FF4D00]">
          Couldn’t load subscribers: {dbError}
        </div>
      ) : (
        <>
          <div className="font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/30">
            {total} subscriber{total === 1 ? "" : "s"} {status === "all" ? "" : `(${status})`}
            {query ? ` matching “${query}”` : ""}
          </div>
          <SubscribersManager initialRows={rows} />
        </>
      )}

      {totalPages > 1 ? (
        <nav aria-label="Subscriber pages" className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/50">
          <a href={href({ page: Math.max(1, page - 1) })} aria-disabled={page <= 1} className={page <= 1 ? "opacity-30 pointer-events-none" : "hover:text-white"}>
            ← Previous
          </a>
          <span>
            Page {page} / {totalPages}
          </span>
          <a href={href({ page: Math.min(totalPages, page + 1) })} aria-disabled={page >= totalPages} className={page >= totalPages ? "opacity-30 pointer-events-none" : "hover:text-white"}>
            Next →
          </a>
        </nav>
      ) : null}
    </div>
  );
}
