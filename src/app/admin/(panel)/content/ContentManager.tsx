"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FormNotice } from "@/components/forms/Field";
import { Disclosure } from "@/components/picker/Disclosure";
import { SITE_CLAIMS, SITE_MEDIA_GROUPS, SITE_MEDIA_SLOTS, type MediaSlot } from "@/lib/site/registry";
import type { MediaOverrideRow } from "@/lib/db/siteContent";

const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml"];
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;

/**
 * /admin/content — replace any image the site renders, and edit the factual claims (slabs forged,
 * communities, rating). Uploads go straight to the public site-media bucket through a signed URL;
 * the override is verified and registered server-side before anything goes live.
 */
export function ContentManager({ initialClaims, initialOverrides }: { initialClaims: Record<string, string>; initialOverrides: MediaOverrideRow[] }) {
  const router = useRouter();

  /* ---------------- claims state ---------------- */
  const [claimValues, setClaimValues] = useState<Record<string, string>>({ ...initialClaims });
  const [claimBusyKey, setClaimBusyKey] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<{ key: string; message: string } | null>(null);
  const [claimSavedKey, setClaimSavedKey] = useState<string | null>(null);

  const saveClaim = async (key: string) => {
    const value = (claimValues[key] ?? "").trim();
    setClaimBusyKey(key);
    setClaimError(null);
    setClaimSavedKey(null);
    try {
      const res = await fetch("/api/admin/site-content/claims", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key, value }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message ?? "That didn’t save.");
      setClaimValues((prev) => ({ ...prev, [key]: data.claim.value }));
      setClaimSavedKey(key);
      router.refresh();
    } catch (err) {
      setClaimError({ key, message: (err as Error).message });
    } finally {
      setClaimBusyKey(null);
    }
  };

  const resetClaim = async (key: string) => {
    setClaimBusyKey(key);
    setClaimError(null);
    try {
      const res = await fetch(`/api/admin/site-content/claims?key=${encodeURIComponent(key)}`, { method: "DELETE" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message ?? "That didn’t reset.");
      setClaimValues((prev) => ({ ...prev, [key]: data.claim.value }));
      router.refresh();
    } catch (err) {
      setClaimError({ key, message: (err as Error).message });
    } finally {
      setClaimBusyKey(null);
    }
  };

  /* ---------------- media state ---------------- */
  const [overrides, setOverrides] = useState<Map<string, MediaOverrideRow>>(() => new Map(initialOverrides.map((row) => [row.key, row])));
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<{ key: string; message: string } | null>(null);
  const [query, setQuery] = useState("");
  const fileInputs = useRef(new Map<string, HTMLInputElement | null>());

  const activeUrl = (slot: MediaSlot) => overrides.get(slot.key)?.url ?? slot.key;

  const uploadReplacement = async (slot: MediaSlot, file: File) => {
    setUploadingKey(slot.key);
    setMediaError(null);
    try {
      if (!ACCEPTED_IMAGE_TYPES.includes(file.type.toLowerCase())) {
        throw new Error("Images only: JPG, PNG, WEBP, GIF, AVIF or SVG.");
      }
      if (file.size > MAX_MEDIA_BYTES) {
        throw new Error("That image is over 20 MB. Shrink it and try again.");
      }
      // 1. Mint the signed upload URL (server validates the slot + type + size).
      const signRes = await fetch("/api/admin/site-content/upload-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: slot.key, contentType: file.type, sizeBytes: file.size }),
      });
      const sign = await signRes.json().catch(() => null);
      if (!signRes.ok) throw new Error(sign?.error?.message ?? "We couldn’t start that upload.");

      // 2. Push the bytes straight to the public site-media bucket.
      const formData = new FormData();
      formData.append("cacheControl", "3600");
      formData.append("", file);
      const putRes = await fetch(sign.signedUrl, { method: "PUT", body: formData });
      if (!putRes.ok) throw new Error("The upload didn’t land. Check your connection and try again.");

      // 3. Register the override — the server verifies the object exists before it goes live.
      const registerRes = await fetch("/api/admin/site-content/media", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: slot.key, path: sign.path }),
      });
      const registered = await registerRes.json().catch(() => null);
      if (!registerRes.ok) throw new Error(registered?.error?.message ?? "The image didn’t go live.");

      setOverrides((prev) => new Map(prev).set(slot.key, registered.override as MediaOverrideRow));
      router.refresh();
    } catch (err) {
      setMediaError({ key: slot.key, message: (err as Error).message });
    } finally {
      setUploadingKey(null);
    }
  };

  const revertToDefault = async (slot: MediaSlot) => {
    setUploadingKey(slot.key);
    setMediaError(null);
    try {
      const res = await fetch(`/api/admin/site-content/media?key=${encodeURIComponent(slot.key)}`, { method: "DELETE" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message ?? "That didn’t revert.");
      setOverrides((prev) => {
        const next = new Map(prev);
        next.delete(slot.key);
        return next;
      });
      router.refresh();
    } catch (err) {
      setMediaError({ key: slot.key, message: (err as Error).message });
    } finally {
      setUploadingKey(null);
    }
  };

  const visibleSlots = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SITE_MEDIA_SLOTS;
    return SITE_MEDIA_SLOTS.filter((slot) =>
      [slot.key, slot.label, slot.group, slot.description].some((field) => field.toLowerCase().includes(q))
    );
  }, [query]);

  const grouped = useMemo(() => {
    const groups = new Map<string, MediaSlot[]>();
    for (const group of SITE_MEDIA_GROUPS) groups.set(group, []);
    for (const slot of visibleSlots) groups.get(slot.group)?.push(slot);
    return [...groups.entries()].filter(([, slots]) => slots.length > 0);
  }, [visibleSlots]);

  return (
    <div className="space-y-12">
      {/* ── Claims & metrics ─────────────────────────────────────────── */}
      <section className="space-y-4">
        <div>
          <h2 className="font-display font-bold text-[18px] uppercase tracking-tight">Claims &amp; Metrics</h2>
          <p className="mt-1 font-mono text-[11px] leading-relaxed text-[#F5F3EF]/45 max-w-[640px]">
            The factual numbers shown on the site. Saved values go live on the next page load;
            “Reset” restores the value that shipped at launch.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {SITE_CLAIMS.map((def) => {
            const value = claimValues[def.key] ?? def.defaultValue;
            const dirty = value.trim() !== def.defaultValue;
            const busy = claimBusyKey === def.key;
            return (
              <div key={def.key} className="p-5 bg-[#0F0F0F] border border-[#1A1A1A] space-y-3">
                <div className="flex items-baseline justify-between gap-3">
                  <label htmlFor={`claim-${def.key}`} className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/55 uppercase">
                    {def.label}
                  </label>
                  {dirty ? (
                    <span className="font-mono text-[9px] uppercase tracking-wider text-[#FF4D00]">Edited</span>
                  ) : (
                    <span className="font-mono text-[9px] uppercase tracking-wider text-[#F5F3EF]/25">Launch value</span>
                  )}
                </div>
                <input
                  id={`claim-${def.key}`}
                  value={value}
                  maxLength={def.maxLength}
                  onChange={(e) => setClaimValues((prev) => ({ ...prev, [def.key]: e.target.value }))}
                  className="w-full h-11 px-3 bg-[#141414] border border-[#2A2A2A] font-mono text-[13px] text-[#F5F3EF] focus:border-[#FF4D00]/50 outline-none transition-colors"
                />
                <p className="font-mono text-[10px] leading-snug text-[#F5F3EF]/35">{def.description}</p>
                {claimError?.key === def.key ? <p className="font-mono text-[10px] text-[#FF4D00]">{claimError.message}</p> : null}
                {claimSavedKey === def.key ? <p className="font-mono text-[10px] text-[#00E5FF]">Saved. Live on the next page load.</p> : null}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => saveClaim(def.key)}
                    className="h-9 px-4 bg-[#FF4D00] text-white font-mono text-[10px] font-bold uppercase tracking-wider hover:bg-[#FF4D00]/80 disabled:opacity-60 transition-colors"
                  >
                    {busy ? "Saving…" : "Save"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => resetClaim(def.key)}
                    className="h-9 px-4 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF]/60 font-mono text-[10px] uppercase tracking-wider hover:text-white hover:border-[#FF4D00]/40 disabled:opacity-60 transition-colors"
                  >
                    Reset to launch
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* ── Images ─────────────────────────────────────────────────────── */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-display font-bold text-[18px] uppercase tracking-tight">Images</h2>
            <p className="mt-1 font-mono text-[11px] leading-relaxed text-[#F5F3EF]/45 max-w-[640px]">
              Every image the site renders. Replace one and it goes live everywhere it appears;
              reverting puts the launch image back. Uploads accept JPG, PNG, WEBP, GIF, AVIF or SVG up to 20 MB.
            </p>
          </div>
          <div className="w-full sm:w-72">
            <label htmlFor="media-filter" className="sr-only">Filter images</label>
            <input
              id="media-filter"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by name, path or group…"
              className="w-full h-10 px-3 bg-[#141414] border border-[#2A2A2A] font-mono text-[12px] text-[#F5F3EF] placeholder:text-[#F5F3EF]/25 focus:border-[#FF4D00]/50 outline-none"
            />
          </div>
        </div>

        {mediaError ? <FormNotice tone="error" title="That swap didn’t go through">{mediaError.message}</FormNotice> : null}

        <div className="space-y-3">
          {grouped.map(([group, slots]) => (
            <Disclosure
              key={`${group}-${grouped.length <= 3}`}
              title={group}
              meta={`${slots.length} ${slots.length === 1 ? "image" : "images"}`}
              defaultOpen={grouped.length <= 3}
            >
              <ul className="divide-y divide-[#161616]">
                {slots.map((slot) => {
                  const overridden = overrides.has(slot.key);
                  const busy = uploadingKey === slot.key;
                  const current = activeUrl(slot);
                  return (
                    <li key={slot.key} className="p-4 flex flex-wrap items-center gap-4">
                      <div className="w-20 h-20 shrink-0 bg-[#080808] border border-[#1A1A1A] flex items-center justify-center overflow-hidden">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={current} alt={slot.label} loading="lazy" className="max-w-full max-h-full object-contain" onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = "0.25"; }} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-[13px] text-[#F5F3EF]">{slot.label}</span>
                          {overridden ? (
                            <span className="px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-wider text-[#00E5FF] border border-[#00E5FF]/30 bg-[#00E5FF]/10">Custom</span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-[#F5F3EF]/35 break-all">{slot.key}</div>
                        <p className="mt-1 font-mono text-[10px] leading-snug text-[#F5F3EF]/40">{slot.description}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <input
                          ref={(el) => {
                            fileInputs.current.set(slot.key, el);
                          }}
                          type="file"
                          accept={ACCEPTED_IMAGE_TYPES.join(",")}
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (file) uploadReplacement(slot, file);
                          }}
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => fileInputs.current.get(slot.key)?.click()}
                          className="h-9 px-4 bg-[#1A1A1A] border border-[#2A2A2A] font-mono text-[10px] uppercase tracking-wider text-[#F5F3EF]/75 hover:text-white hover:border-[#FF4D00]/40 disabled:opacity-60 transition-colors"
                        >
                          {busy ? "Uploading…" : overridden ? "Replace again" : "Replace"}
                        </button>
                        {overridden ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => revertToDefault(slot)}
                            className="h-9 px-4 bg-transparent border border-[#2A2A2A] font-mono text-[10px] uppercase tracking-wider text-[#FF4D00] hover:border-[#FF4D00]/50 disabled:opacity-60 transition-colors"
                          >
                            Revert
                          </button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Disclosure>
          ))}
          {grouped.length === 0 ? (
            <div className="p-8 text-center font-mono text-[12px] text-[#F5F3EF]/40 border border-dashed border-[#2A2A2A]">
              Nothing matches “{query}”.
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
