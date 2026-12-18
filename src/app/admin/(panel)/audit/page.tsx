import Link from "next/link";
import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { AUDIT_ENTITY_TYPES, listAuditPage } from "@/lib/db/audit";
import type { AuditLogRow } from "@/lib/db/database.types";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

function compact(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  try {
    const text = JSON.stringify(value);
    return text === "{}" ? null : text;
  } catch {
    return null;
  }
}

/**
 * The append-only audit trail: who changed what, when, and what it looked like before.
 *
 * `writeAudit` has always recorded orders, refunds, labels, gallery, settings, admins, data
 * requests and more; this is the screen that makes it readable. Owner-only, because the before/after
 * snapshots contain customer data and operational detail staff do not otherwise see.
 */
export default async function AdminAuditPage({ searchParams }: { searchParams: Promise<{ type?: string; id?: string; page?: string }> }) {
  const { admin } = await requireAdminPage();
  const params = await searchParams;
  const entityType = (AUDIT_ENTITY_TYPES as readonly string[]).includes(params.type ?? "") ? (params.type as string) : "";
  const entityId = (params.id ?? "").trim().slice(0, 120);
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);

  // Owner-only: the before/after snapshots hold customer data. Checked BEFORE the query, so a staff
  // request never reads a row it will not be shown.
  if (admin.role !== "owner") {
    return (
      <div className="space-y-6">
        <div>
          <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">Accountability</div>
          <h1 className="font-display font-black text-[28px] uppercase tracking-tight">Audit Trail</h1>
        </div>
        <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] font-mono text-[11px] text-[#F5F3EF]/40">
          Only the shop owner can read the audit trail.
        </div>
      </div>
    );
  }

  let rows: AuditLogRow[] = [];
  let total = 0;
  let totalPages = 1;
  let dbError: string | null = null;

  try {
    const result = await listAuditPage({ entityType: entityType || undefined, entityId: entityId || undefined, page, pageSize: PAGE_SIZE });
    rows = result.rows;
    total = result.total;
    totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
  } catch (err) {
    dbError = (err as Error).message;
    console.error("[admin-audit] DB error:", err);
  }

  const href = (nextPage: number) => {
    const query = new URLSearchParams();
    if (entityType) query.set("type", entityType);
    if (entityId) query.set("id", entityId);
    query.set("page", String(nextPage));
    return `/admin/audit?${query.toString()}`;
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">Accountability</div>
        <h1 className="font-display font-black text-[28px] uppercase tracking-tight">Audit Trail</h1>
        <p className="font-mono text-[11px] text-[#F5F3EF]/40 mt-2 max-w-[70ch]">
          Append-only: every admin mutation, refund, label, settings change and data request, with the values before and after.
        </p>
      </div>

      <form method="GET" className="p-4 bg-[#0F0F0F] border border-[#1A1A1A] flex flex-wrap gap-4 items-end font-mono text-[12px]">
        <div>
          <label htmlFor="audit-type" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
            Entity type
          </label>
          <select
            id="audit-type"
            name="type"
            defaultValue={entityType}
            className="h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF]"
          >
            <option value="">All types</option>
            {AUDIT_ENTITY_TYPES.map((type) => (
              <option key={type} value={type}>
                {type.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </div>
        <div className="flex-1 min-w-[240px]">
          <label htmlFor="audit-id" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
            Entity id
          </label>
          <input
            id="audit-id"
            name="id"
            defaultValue={entityId}
            placeholder="Order or item UUID"
            className="w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] placeholder:text-[#F5F3EF]/25"
          />
        </div>
        <button
          type="submit"
          className="h-10 px-6 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors"
        >
          Filter
        </button>
        {entityType || entityId ? (
          <Link href="/admin/audit" className="h-10 px-4 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:text-white inline-flex items-center">
            Clear
          </Link>
        ) : null}
      </form>

      {dbError ? (
        <div className="p-4 border border-[#FF4D00]/40 bg-[#FF4D00]/5 font-mono text-[11px] text-[#FF4D00]">
          Couldn’t load the audit trail: {dbError}
        </div>
      ) : (
        <>
          <div className="font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/30">
            {total} entr{total === 1 ? "y" : "ies"}
          </div>

          <div className="overflow-x-auto border border-[#1A1A1A] bg-[#0F0F0F]">
            <table className="w-full text-left font-mono text-[12px]">
              <thead>
                <tr className="border-b border-[#1A1A1A] text-[#F5F3EF]/40 text-[10px] tracking-wider uppercase bg-[#141414]">
                  <th className="py-3 px-4">When</th>
                  <th className="py-3 px-4">Actor</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Entity</th>
                  <th className="py-3 px-4">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A1A1A]">
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-[#F5F3EF]/40 font-mono text-[11px]">
                      Nothing in the trail matches that filter.
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    const before = compact(row.before);
                    const after = compact(row.after);
                    return (
                      <tr key={row.id} className="hover:bg-[#141414] transition-colors align-top">
                        <td className="py-3 px-4 text-[11px] text-[#F5F3EF]/50 tabular whitespace-nowrap">
                          {new Date(row.created_at).toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-[11px] text-[#F5F3EF]/70 break-all">{row.actor_email ?? "system"}</td>
                        <td className="py-3 px-4 text-[#FF4D00] text-[11px]">{row.action}</td>
                        <td className="py-3 px-4 text-[11px]">
                          <div className="text-[#F5F3EF]/80">{row.entity_type.replace(/_/g, " ")}</div>
                          <div className="text-[#F5F3EF]/40 break-all">{row.entity_label ?? row.entity_id}</div>
                        </td>
                        <td className="py-3 px-4 text-[11px] max-w-[420px]">
                          {before || after ? (
                            <details className="group">
                              <summary className="cursor-pointer text-[#F5F3EF]/50 hover:text-white">Show values</summary>
                              <div className="mt-2 space-y-2">
                                {before ? (
                                  <div>
                                    <div className="text-[9px] uppercase tracking-widest text-[#F5F3EF]/30">Before</div>
                                    <pre className="whitespace-pre-wrap break-all text-[10px] text-[#F5F3EF]/60">{before}</pre>
                                  </div>
                                ) : null}
                                {after ? (
                                  <div>
                                    <div className="text-[9px] uppercase tracking-widest text-[#F5F3EF]/30">After</div>
                                    <pre className="whitespace-pre-wrap break-all text-[10px] text-[#F5F3EF]/60">{after}</pre>
                                  </div>
                                ) : null}
                              </div>
                            </details>
                          ) : (
                            <span className="text-[#F5F3EF]/25">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {totalPages > 1 ? (
        <nav aria-label="Audit pages" className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/50">
          <a href={href(Math.max(1, page - 1))} aria-disabled={page <= 1} className={page <= 1 ? "opacity-30 pointer-events-none" : "hover:text-white"}>
            ← Newer
          </a>
          <span>
            Page {page} / {totalPages}
          </span>
          <a href={href(Math.min(totalPages, page + 1))} aria-disabled={page >= totalPages} className={page >= totalPages ? "opacity-30 pointer-events-none" : "hover:text-white"}>
            Older →
          </a>
        </nav>
      ) : null}
    </div>
  );
}
