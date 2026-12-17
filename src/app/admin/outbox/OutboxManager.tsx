"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FormNotice } from "@/components/forms/Field";
import type { OutboxSummary } from "@/lib/db/outbox";

const STATUS_STYLE: Record<string, string> = {
  sent: "border-[#00E5FF]/40 text-[#00E5FF] bg-[#00E5FF]/5",
  pending: "border-[#FFE600]/40 text-[#FFE600] bg-[#FFE600]/5",
  failed: "border-[#FF4D00]/40 text-[#FF4D00] bg-[#FF4D00]/5",
  skipped: "border-[#2A2A2A] text-[#F5F3EF]/40",
};

const REQUEUEABLE = new Set(["failed", "pending", "skipped"]);

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "—");

/**
 * The delivery-state table for transactional email.
 *
 * Every message is queued in `email_outbox` before it is sent, so a Resend outage, a bad address or
 * a template error shows up here as `pending` / `failed` with the provider's last error — and can be
 * retried — instead of vanishing. Bodies and sealed secrets are never sent to this screen.
 */
export function OutboxManager({ rows }: { rows: OutboxSummary[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const requeue = async (row: OutboxSummary) => {
    setBusyId(row.id);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/outbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: row.id }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error((data as { error?: { message?: string } } | null)?.error?.message ?? "Couldn’t requeue that message — try again.");
      setMessage({ tone: "success", text: `“${row.subject}” is queued again and will be sent on the next flush.` });
      router.refresh();
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      {message && <FormNotice tone={message.tone} title={message.tone === "error" ? "That didn’t work" : "All done"}>{message.text}</FormNotice>}

      <div className="overflow-x-auto border border-[#1A1A1A] bg-[#0F0F0F]">
        <table className="w-full text-left font-mono text-[12px]">
          <thead>
            <tr className="border-b border-[#1A1A1A] text-[#F5F3EF]/40 text-[10px] tracking-wider uppercase bg-[#141414]">
              <th className="py-3 px-4">To</th>
              <th className="py-3 px-4">Subject</th>
              <th className="py-3 px-4">Kind</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4">Attempts</th>
              <th className="py-3 px-4">Last error</th>
              <th className="py-3 px-4 text-right">Queued</th>
              <th className="py-3 px-4 text-right">Next / sent</th>
              <th className="py-3 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1A1A1A]">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-12 text-center text-[#F5F3EF]/40 font-mono text-[11px]">
                  Nothing in this view — try another status.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="hover:bg-[#141414] transition-colors">
                  <td className="py-3 px-4 text-[#F5F3EF] break-all">{row.to_email}</td>
                  <td className="py-3 px-4 text-[#F5F3EF]/80 max-w-[260px] truncate" title={row.subject}>
                    {row.subject}
                  </td>
                  <td className="py-3 px-4 text-[10px] uppercase tracking-wider text-[#F5F3EF]/50">{row.kind}</td>
                  <td className="py-3 px-4">
                    <span className={`inline-block px-2 py-0.5 border text-[9px] uppercase tracking-widest ${STATUS_STYLE[row.status] ?? STATUS_STYLE.skipped}`}>
                      {row.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 tabular text-[#F5F3EF]/60">
                    {row.attempts} / {row.max_attempts}
                  </td>
                  <td className="py-3 px-4 text-[11px] text-[#FF4D00] max-w-[280px] truncate" title={row.last_error ?? undefined}>
                    {row.last_error ?? "—"}
                  </td>
                  <td className="py-3 px-4 text-right text-[11px] text-[#F5F3EF]/40 tabular">{when(row.created_at)}</td>
                  <td className="py-3 px-4 text-right text-[11px] text-[#F5F3EF]/40 tabular">
                    {row.status === "sent" ? when(row.sent_at) : row.status === "failed" ? "gave up" : when(row.next_attempt_at)}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {REQUEUEABLE.has(row.status) ? (
                      <button
                        type="button"
                        onClick={() => requeue(row)}
                        disabled={busyId !== null}
                        className="px-2 py-1 bg-[#141414] border border-[#2A2A2A] text-[10px] hover:border-[#FF4D00]/50 disabled:opacity-40"
                      >
                        {busyId === row.id ? "Queueing…" : "Requeue"}
                      </button>
                    ) : (
                      <span className="text-[10px] text-[#F5F3EF]/25">—</span>
                    )}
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
