"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FormNotice } from "@/components/forms/Field";
import { useConfirm } from "@/components/picker/ConfirmProvider";

interface Enrolment {
  secret: string;
  uri: string;
}

const apiError = (data: unknown, fallback: string): string =>
  (data as { error?: { message?: string } } | null)?.error?.message ?? fallback;

/**
 * Two-factor enrolment for the signed-in admin.
 *
 * `POST /api/admin/auth/totp` (start / enable / disable) shipped without a caller, so nobody could
 * ever turn 2FA on and the whole second-factor stack — replay guard, key rotation — was unused. This
 * is that caller. Each admin manages their own factor; an owner can still reset somebody else's from
 * the Admins panel when a device is lost.
 */
export function TwoFactorPanel({ enabled, encryptionReady }: { enabled: boolean; encryptionReady: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();

  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const call = async (body: Record<string, unknown>, success: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/auth/totp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiError(data, "That didn’t work. Try again."));
      if (body.action === "start") {
        setEnrolment({ secret: data.secret as string, uri: data.uri as string });
        setCode("");
        setMessage({ tone: "success", text: "Add the key below to your authenticator, then enter the 6-digit code it shows." });
      } else {
        setEnrolment(null);
        setCode("");
        setMessage({ tone: "success", text: success });
        router.refresh();
      }
    } catch (err) {
      setMessage({ tone: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    const ok = await confirm({
      title: "Turn off two-factor?",
      body: "Your account goes back to magic-link sign-in only. Enter the current 6-digit code to confirm.",
      confirmLabel: "Turn off 2FA",
      tone: "danger",
    });
    if (!ok) return;
    await call({ action: "disable", code: code.trim() }, "Two-factor is off for your account.");
  };

  return (
    <div className="p-6 md:p-8 bg-[#0F0F0F] border border-[#1A1A1A] space-y-6 font-mono text-[12px]">
      <div>
        <h2 className="font-display font-bold text-[16px] uppercase tracking-tight font-sans">Two-factor authentication</h2>
        <p className="text-[11px] text-[#F5F3EF]/40 mt-1">
          A time-based code from an authenticator app, required after your magic link. The secret is encrypted with its own key, so
          rotating the session secret never locks you out of your second factor.
        </p>
      </div>

      {message && <FormNotice tone={message.tone} title={message.tone === "error" ? "That didn’t work" : "All done"}>{message.text}</FormNotice>}

      {enabled ? (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 border border-[#00E5FF]/40 bg-[#00E5FF]/5 text-[#00E5FF] text-[9px] uppercase tracking-widest">2FA on</span>
            <span className="text-[11px] text-[#F5F3EF]/50">Sign-in asks for your 6-digit code after the magic link.</span>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="totp-disable-code" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
                Current code
              </label>
              <input
                id="totp-disable-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                placeholder="123456"
                className="w-[140px] h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] tabular tracking-widest"
              />
            </div>
            <button
              type="button"
              onClick={handleDisable}
              disabled={busy || code.length !== 6}
              className="h-10 px-5 border border-[#FF4D00]/30 text-[10px] uppercase tracking-widest text-[#FF4D00] hover:bg-[#FF4D00]/10 transition-colors disabled:opacity-40"
            >
              {busy ? "Working…" : "Turn off 2FA"}
            </button>
          </div>
        </div>
      ) : enrolment ? (
        <div className="space-y-4">
          <div>
            <span className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">Setup key (base32)</span>
            <code className="block p-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] break-all select-all">{enrolment.secret}</code>
            <p className="text-[10px] text-[#F5F3EF]/40 mt-1">
              In your authenticator choose “Enter a setup key”, type it exactly as shown, and keep the app set to TOTP / 6 digits / 30 seconds.
            </p>
          </div>
          <div>
            <span className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">otpauth URI</span>
            <code className="block p-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF]/60 break-all select-all text-[11px]">{enrolment.uri}</code>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="totp-enable-code" className="block text-[10px] uppercase text-[#F5F3EF]/60 mb-1">
                Code from your app
              </label>
              <input
                id="totp-enable-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                placeholder="123456"
                className="w-[140px] h-10 px-3 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF] tabular tracking-widest"
              />
            </div>
            <button
              type="button"
              onClick={() => call({ action: "enable", code: code.trim() }, "Two-factor is on. Your next sign-in will ask for a code.")}
              disabled={busy || code.length !== 6}
              className="h-10 px-6 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors disabled:opacity-40"
            >
              {busy ? "Verifying…" : "Turn on 2FA"}
            </button>
            <button
              type="button"
              onClick={() => {
                setEnrolment(null);
                setCode("");
                setMessage(null);
              }}
              disabled={busy}
              className="h-10 px-5 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:text-white hover:border-[#FF4D00]/50 transition-colors disabled:opacity-40"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {encryptionReady ? null : (
            <FormNotice tone="error" title="Two-factor can’t be set up here">
              This deployment has no <code>TOTP_ENCRYPTION_KEY</code>, so a second-factor secret could not be stored safely. Add the key to the
              environment and redeploy, then come back.
            </FormNotice>
          )}
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => call({ action: "start" }, "")}
              disabled={busy || !encryptionReady}
              className="h-11 px-8 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors disabled:opacity-40"
            >
              {busy ? "Generating…" : "Set up two-factor"}
            </button>
            <span className="text-[11px] text-[#F5F3EF]/40">Not enabled on your account yet.</span>
          </div>
        </div>
      )}
    </div>
  );
}
