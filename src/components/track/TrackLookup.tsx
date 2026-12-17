"use client";
import Link from "next/link";

import { useEffect, useRef, useState } from "react";
import { OrderTimeline } from "./OrderTimeline";
import { FormNotice } from "@/components/forms/Field";
import { usePublicSettings } from "@/lib/usePublicConfig";
import type { PublicOrder } from "@/lib/orders/view";

type Status = "loading" | "found" | "not_found" | "error";

/**
 * Token-based lookup for the tracking link in our emails (/track/NMO-XXXXXX?k=…). The token is a
 * per-order capability, so the page works without re-entering an email.
 */
export function TrackLookup({ orderNumber, token }: { orderNumber: string; token: string | null }) {
  const settings = usePublicSettings();
  const [status, setStatus] = useState<Status>("loading");
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const res = await fetch("/api/order-status", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ orderNumber, email: "", token: token ?? "" }),
        });
        const data = (await res.json().catch(() => null)) as { order?: PublicOrder; error?: { message?: string } } | null;
        if (res.ok && data?.order) {
          setOrder(data.order);
          setStatus("found");
          return;
        }
        if (res.status === 404) {
          setStatus("not_found");
          return;
        }
        setMessage(data?.error?.message ?? "That’s on us, not you. Please try again.");
        setStatus("error");
      } catch {
        setMessage("Looks like your connection dropped. Check it and try again.");
        setStatus("error");
      }
    })();
  }, [orderNumber, token]);

  if (status === "loading") {
    return (
      <div className="border border-[#1A1A1A] bg-[#080808] p-6 md:p-10">
        <FormNotice tone="loading" title="On the case">
          Pulling the latest status now…
        </FormNotice>
      </div>
    );
  }

  if (status === "found" && order) {
    return (
      <div className="border border-[#1A1A1A] bg-[#080808] p-6 md:p-10">
        <OrderTimeline order={order} />
      </div>
    );
  }

  const supportEmail = settings?.supportEmail ?? "support@nemoscardshop.us";
  return (
    <div className="border border-[#1A1A1A] bg-[#080808] p-6 md:p-10 space-y-6">
      <FormNotice tone="error" title={status === "not_found" ? "We lost that one" : "That one’s on us"}>
        {status === "not_found"
          ? "No order matches those details (the link may have been cut short). Pop your order number and the email from your confirmation into the tracking form and we’ll take it from there."
          : message}
      </FormNotice>
      <div className="flex flex-wrap gap-3">
        <Link href="/#status" className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#F5F3EF] text-[#080808] hover:text-white transition-colors magnetic-btn">
          Open the tracking form
        </Link>
        <a href={`mailto:${supportEmail}?subject=${encodeURIComponent(`Order ${orderNumber}`)}`} className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#1A1A1A] text-[#F5F3EF] border border-[#2A2A2A] magnetic-btn magnetic-btn--dark hover:border-[#FF4D00]/50">
          Email support
        </a>
      </div>
    </div>
  );
}
