"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FormNotice } from "@/components/forms/Field";
import { useConfirm } from "@/components/picker/ConfirmProvider";
import type { SubscriberRow } from "@/lib/db/subscribers";

const STATUS_STYLE: Record<string, string> = {
  confirmed: "border-[#00E5FF]/40 text-[#00E5FF] bg-[#00E5FF]/5",
  pending: "border-[#FFE600]/40 text-[#FFE600] bg-[#FFE600]/5",
  unsubscribed: "border-[#2A2A2A] text-[#F5F3EF]/40",
};

/** `unsubscribe_source` is what the row records; these are the values the app writes. */
const SOURCE_LABEL: Record<string, string> = {
  email_link: "unsubscribe link",
  one_click: "one-click",
  admin: "admin",
};

const UNSUBSCRIBE_SOURCE_NOTE =
  "Unsubscribed rows are kept as the suppression record, so they are never mailed again, and a new signup from the same address stays suppressed.";

/**
 * Subscriber list.
 *
 * The only write is SUPPRESSION: an admin can take an address off the list (a complaint, a hard
 * bounce, somebody who keeps signing up) but can never flip a row to "confirmed", which would
 * defeat the point of consent. Suppression does exactly what the link in the email does, including
 * pushing the change to the marketing provider.
 *
 * The CSV button exports the view on screen; it is the escape hatch when no provider is configured.
 */
export function SubscribersManager({ initialRows }: { initialRows: SubscriberRow[] }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [rows] = useState<SubscriberRow[]>(initialRows);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const exportCsv = () => {
    try {
      // Quote-escape and neutralise formula lead-ins — a subscriber's address is attacker-supplied
      // text that ends up in a spreadsheet.
      const cell = (value: unknown) => {
        const text = String(value ?? "").replace(/^([=+\-@\t\r])/, "'$1");
        return /[",;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
      };
      const header = ["email", "status", "source", "confirmed_at", "unsubscribed_at", "unsubscribe_source", "created_at"];
      const lines = [header.join(",")];
      for (const row of rows) {
        lines.push(
          [row.email, row.status, row.consent_source ?? "—", row.confirmed_at ?? "", row.unsubscribed_at ?? "", row.unsubscribe_source ?? "", row.created_at]
            .map(cell)
            .join(",")
        );
      }
      const blob = new Blob([`\uFEFF${lines.join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `subscribers-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      setMessage({ tone: "success", text: `Exported ${rows.length} subscriber${rows.length === 1 ? "" : "s"} from this page.` });
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    }
  };

  const suppress = async (row: SubscriberRow) => {
    const confirmed = await confirm({
      title: `Stop emailing ${row.email}?`,
      body: "They are marked unsubscribed and the suppression is pushed to the marketing provider. This cannot be undone from here: the address would have to sign up and confirm again, and a fresh signup stays suppressed.",
      confirmLabel: "Suppress this address",
      tone: "danger",
    });
    if (!confirmed) return;

    setBusyId(row.id);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/subscribers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: row.email }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error((data as { error?: { message?: string } } | null)?.error?.message ?? "Couldn’t suppress that address.");
      const providerNote = data.providerSyncFailed ? " The marketing provider did not acknowledge it, so the email job will retry." : "";
      setMessage({ tone: "success", text: `${row.email} is suppressed.${providerNote}` });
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-mono text-[11px] text-[#F5F3EF]/40 max-w-[70ch]">
          <span className="text-[#00E5FF]">Confirmed</span> opted in · <span className="text-[#FFE600]">Pending</span> signed up, has not confirmed ·{" "}
          <span className="text-[#F5F3EF]/60">Unsubscribed</span> suppressed. {UNSUBSCRIBE_SOURCE_NOTE}
        </p>
        <button
          type="button"
          onClick={exportCsv}
          disabled={rows.length === 0}
          className="h-10 px-5 border border-[#2A2A2A] font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:border-[#FF4D00]/50 hover:text-white transition-colors disabled:opacity-40"
        >
          Export this page (CSV)
        </button>
      </div>

      <div className="overflow-x-auto border border-[#1A1A1A] bg-[#0F0F0F]">
        <table className="w-full text-left font-mono text-[12px]">
          <thead>
            <tr className="border-b border-[#1A1A1A] text-[#F5F3EF]/40 text-[10px] tracking-wider uppercase bg-[#141414]">
              <th className="py-3 px-4">Email</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4">Source</th>
              <th className="py-3 px-4">Provider</th>
              <th className="py-3 px-4 text-right">Confirmed</th>
              <th className="py-3 px-4 text-right">Unsubscribed</th>
              <th className="py-3 px-4 text-right">Joined</th>
              <th className="py-3 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1A1A1A]">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-12 text-center text-[#F5F3EF]/40 font-mono text-[11px]">
                  Nobody matches this view — try another filter.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="hover:bg-[#141414] transition-colors">
                  <td className="py-3 px-4 text-[#F5F3EF] break-all">{row.email}</td>
                  <td className="py-3 px-4">
                    <span className={`inline-block px-2 py-0.5 border text-[9px] uppercase tracking-widest ${STATUS_STYLE[row.status] ?? STATUS_STYLE.unsubscribed}`}>
                      {row.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-[#F5F3EF]/50">{row.consent_source ?? "—"}</td>
                  <td className="py-3 px-4">
                    {row.provider_sync_error ? (
                      <span className="text-[10px] text-[#FF4D00]" title={row.provider_sync_error}>
                        sync failed
                      </span>
                    ) : row.provider_synced_at ? (
                      <span className="text-[10px] text-[#F5F3EF]/40">synced</span>
                    ) : (
                      <span className="text-[10px] text-[#F5F3EF]/25">—</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right text-[#F5F3EF]/50">
                    {row.confirmed_at ? new Date(row.confirmed_at).toLocaleDateString() : "—"}
                  </td>
                  <td className="py-3 px-4 text-right text-[#F5F3EF]/50">
                    {row.unsubscribed_at ? (
                      <span title={new Date(row.unsubscribed_at).toLocaleString()}>
                        {new Date(row.unsubscribed_at).toLocaleDateString()}
                        <span className="block text-[9px] uppercase tracking-widest text-[#F5F3EF]/30">
                          {SOURCE_LABEL[row.unsubscribe_source ?? ""] ?? row.unsubscribe_source}
                        </span>
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-3 px-4 text-right text-[#F5F3EF]/50">{new Date(row.created_at).toLocaleDateString()}</td>
                  <td className="py-3 px-4 text-right">
                    {row.status === "unsubscribed" ? (
                      <span className="text-[10px] text-[#F5F3EF]/25">—</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => suppress(row)}
                        disabled={busyId !== null}
                        className="px-2 py-1 bg-[#141414] border border-[#2A2A2A] text-[10px] hover:border-[#FF4D00]/50 disabled:opacity-40"
                      >
                        {busyId === row.id ? "Suppressing…" : "Suppress"}
                      </button>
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
