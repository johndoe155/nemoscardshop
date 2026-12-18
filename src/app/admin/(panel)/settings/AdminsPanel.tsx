"use client";

import { useEffect, useState } from "react";
import { FormNotice } from "@/components/forms/Field";
import { useConfirm } from "@/components/picker/ConfirmProvider";
import { Select } from "@/components/picker/Select";

interface AdminSummary {
  id: string;
  email: string;
  displayName: string;
  role: "owner" | "staff";
  isActive: boolean;
  totpEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

const ROLE_OPTIONS = [
  { value: "owner", label: "Owner (full access)" },
  { value: "staff", label: "Staff (orders only)" },
];

/**
 * Admin allowlist management (owner only).
 *
 * This screen is the missing half of the "no way to create an admin" blocker: without it, a departed
 * staff member could not be deactivated, a role could not be changed, and a lost authenticator could
 * only be reset by an owner running SQL. Everything here maps to an audited owner-only API call.
 *
 * Mirrors the settings screen's surface: `bg-[#0F0F0F]` panel, `border-[#1A1A1A]`, mono 12px body,
 * uppercase 10px labels, orange primary action.
 */
export function AdminsPanel({ viewerId }: { viewerId: string }) {
  const confirm = useConfirm();
  const [admins, setAdmins] = useState<AdminSummary[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<"owner" | "staff">("staff");

  useEffect(() => {
    let alive = true;
    fetch("/api/admin/admins", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!alive || !res.ok) return;
        setAdmins(data.admins ?? []);
        setCanManage(Boolean(data.canManage));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const refresh = async () => {
    const res = await fetch("/api/admin/admins", { cache: "no-store" });
    const data = await res.json().catch(() => null);
    if (res.ok) {
      setAdmins(data.admins ?? []);
      setCanManage(Boolean(data.canManage));
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setBusyId("new");
    try {
      const res = await fetch("/api/admin/admins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), displayName: displayName.trim() || email.split("@")[0], role }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message ?? "Couldn’t add that admin — try again.");
      setMessage({ tone: "success", text: `${data.admin.email} added as ${data.admin.role}. We emailed a sign-in link to them (it expires in 15 minutes). If it lapses, they can request a new one at ${data.signInUrl}.` });
      setEmail("");
      setDisplayName("");
      setRole("staff");
      await refresh();
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  };

  const patch = async (id: string, body: Record<string, unknown>, successText: string) => {
    setMessage(null);
    setBusyId(id);
    try {
      const res = await fetch(`/api/admin/admins?id=${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message ?? "Couldn’t update that admin — try again.");
      setMessage({ tone: "success", text: successText });
      await refresh();
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeactivate = async (admin: AdminSummary) => {
    const ok = await confirm({
      title: `Deactivate ${admin.displayName}?`,
      body: "Their session ends immediately and they can no longer sign in. You can reactivate them later.",
      confirmLabel: "Deactivate",
      tone: "danger",
    });
    if (!ok) return;
    await patch(admin.id, { isActive: false }, `${admin.email} deactivated.`);
  };

  const handleResetTotp = async (admin: AdminSummary) => {
    const ok = await confirm({
      title: `Reset two-factor for ${admin.displayName}?`,
      body: "Their authenticator stops working and they'll be asked to enrol a new one after their next magic-link sign-in. Do this only when they've lost the device.",
      confirmLabel: "Reset 2FA",
      tone: "danger",
    });
    if (!ok) return;
    await patch(admin.id, { resetTotp: true }, `Two-factor reset for ${admin.email}. They enrol again on next sign-in.`);
  };

  if (!canManage) {
    return (
      <div className="p-6 md:p-8 bg-[#0F0F0F] border border-[#1A1A1A] font-mono text-[12px]">
        <h2 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans mb-3">Admins</h2>
        <p className="text-[11px] text-[#F5F3EF]/40">Only the shop owner can manage admin access.</p>
      </div>
    );
  }

  return (
    <div className="p-6 md:p-8 bg-[#0F0F0F] border border-[#1A1A1A] space-y-6 font-mono text-[12px]">
      <div>
        <h2 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans">Admins</h2>
        <p className="text-[11px] text-[#F5F3EF]/40 mt-1">
          Owners can refund, change settings, export customer data and manage admins. Staff can work orders and
          inventory.
        </p>
      </div>

      {message && <FormNotice tone={message.tone} title={message.tone === "error" ? "That didn’t work" : "All done"}>{message.text}</FormNotice>}

      <ul className="divide-y divide-[#1A1A1A] border border-[#1A1A1A]">
        {loading ? (
          <li className="px-4 py-3 text-[11px] text-[#F5F3EF]/40">One sec, loading…</li>
        ) : admins.length === 0 ? (
          <li className="px-4 py-3 text-[11px] text-[#F5F3EF]/40">No admins yet.</li>
        ) : (
          admins.map((admin) => {
            const isSelf = admin.id === viewerId;
            return (
              <li key={admin.id} className="px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="min-w-[220px] flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[#F5F3EF]">{admin.displayName}</span>
                    {isSelf && (
                      <span className="text-[9px] px-1.5 py-0.5 border border-[#FF4D00]/40 text-[#FF4D00] tracking-widest uppercase">you</span>
                    )}
                    {!admin.isActive && (
                      <span className="text-[9px] px-1.5 py-0.5 border border-[#2A2A2A] text-[#F5F3EF]/40 tracking-widest uppercase">inactive</span>
                    )}
                  </div>
                  <div className="text-[11px] text-[#F5F3EF]/40 break-all">{admin.email}</div>
                </div>

                <div className="w-[150px]">
                  <span className={`text-[10px] tracking-widest uppercase ${admin.role === "owner" ? "text-[#FF4D00]" : "text-[#F5F3EF]/60"}`}>
                    {admin.role}
                  </span>
                </div>

                <div className="w-[130px] text-[10px] tracking-widest uppercase text-[#F5F3EF]/40">
                  {admin.totpEnabled ? "2FA on" : "2FA off"}
                </div>

                <div className="w-[160px] text-[10px] text-[#F5F3EF]/40">
                  {admin.lastLoginAt ? new Date(admin.lastLoginAt).toLocaleDateString() : "never signed in"}
                </div>

                <div className="flex items-center gap-2 ml-auto">
                  {admin.role === "staff" ? (
                    <button
                      type="button"
                      disabled={busyId === admin.id}
                      onClick={() => patch(admin.id, { role: "owner" }, `${admin.email} promoted to owner.`)}
                      className="px-2.5 py-1.5 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:border-[#FF4D00]/50 hover:text-white transition-colors disabled:opacity-40"
                    >
                      Make owner
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyId === admin.id || isSelf}
                      onClick={() => patch(admin.id, { role: "staff" }, `${admin.email} demoted to staff.`)}
                      className="px-2.5 py-1.5 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:border-[#FF4D00]/50 hover:text-white transition-colors disabled:opacity-40"
                    >
                      Make staff
                    </button>
                  )}

                  {admin.totpEnabled && (
                    <button
                      type="button"
                      disabled={busyId === admin.id}
                      onClick={() => handleResetTotp(admin)}
                      className="px-2.5 py-1.5 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:border-[#FF4D00]/50 hover:text-white transition-colors disabled:opacity-40"
                    >
                      Reset 2FA
                    </button>
                  )}

                  {admin.isActive ? (
                    <button
                      type="button"
                      disabled={busyId === admin.id || isSelf}
                      onClick={() => handleDeactivate(admin)}
                      className="px-2.5 py-1.5 border border-[#FF4D00]/30 text-[10px] uppercase tracking-widest text-[#FF4D00] hover:bg-[#FF4D00]/10 transition-colors disabled:opacity-40"
                    >
                      Deactivate
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyId === admin.id}
                      onClick={() => patch(admin.id, { isActive: true }, `${admin.email} reactivated.`)}
                      className="px-2.5 py-1.5 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:border-[#FF4D00]/50 hover:text-white transition-colors disabled:opacity-40"
                    >
                      Reactivate
                    </button>
                  )}
                </div>
              </li>
            );
          })
        )}
      </ul>

      <form onSubmit={handleAdd} noValidate className="space-y-4 pt-4 border-t border-[#1F1F1F]">
        <h3 className="font-display font-bold text-[14px] uppercase tracking-tight font-sans">Add an admin</h3>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-1">
            <label htmlFor="admin-email" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">Email</label>
            <input
              id="admin-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@nemoscardshop.us"
              className="w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] placeholder:text-[#F5F3EF]/25"
            />
          </div>
          <div className="md:col-span-1">
            <label htmlFor="admin-name" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">Display name</label>
            <input
              id="admin-name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Optional"
              className="w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] placeholder:text-[#F5F3EF]/25"
            />
          </div>
          <div className="md:col-span-1">
            <span className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">Role</span>
            <Select id="admin-role" options={ROLE_OPTIONS} value={role} onValueChange={(v) => setRole(v as "owner" | "staff")} />
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={busyId === "new" || email.trim().length === 0}
            className="h-11 px-8 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors disabled:opacity-40"
          >
            {busyId === "new" ? "Adding…" : "Add admin"}
          </button>
          <p className="text-[10px] text-[#F5F3EF]/40 max-w-[420px]">
            No password to share. We email them a sign-in link as soon as you add them.
          </p>
        </div>
      </form>
    </div>
  );
}
