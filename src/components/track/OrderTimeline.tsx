"use client";

import { ArrowIcon } from "@/components/ui/ArrowIcon";
import { mediaUrl } from "@/lib/site/media";
import type { PublicOrder, TimelineStep } from "@/lib/orders/view";
import { activityLabel } from "@/lib/orders/view";
import { carrierLabel } from "@/lib/shipping/carriers";
import { formatDateTime, formatRelativeDay, formatWindow } from "@/lib/dates";

/**
 * Customer-facing order timeline. Every date is either a real `order_events` timestamp or an
 * estimate computed from the production-time settings — nothing here is hard-coded copy.
 */
export function OrderTimeline({ order, onNewSearch }: { order: PublicOrder; onNewSearch?: () => void }) {
  const { timeline, tracking } = order;
  const cancelled = order.status === "cancelled";

  return (
    <div>
      <div className="flex items-center justify-between gap-4 mb-8">
        <div className="flex items-center gap-4 min-w-0">
          <img src={mediaUrl('/mascot/thumbs-up.png')} alt="" className="w-12 h-12 object-contain hidden md:block shrink-0" />
          <div className="min-w-0">
            <div className="font-mono text-[10px] tracking-widest text-[#FF4D00]">FOUND IT</div>
            <div className="font-display font-black text-[24px] tracking-tight mt-1 tabular truncate">
              {order.orderNumber}
              {order.summary ? <span className="text-[#F5F3EF]/60 font-bold"> • {order.summary}</span> : null}
            </div>
          </div>
        </div>
        {onNewSearch ? (
          <button
            type="button"
            onClick={onNewSearch}
            className="shrink-0 font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 hover:text-[#F5F3EF] transition-colors"
          >
            <ArrowIcon direction="left" className="mr-1.5" />NEW LOOKUP
          </button>
        ) : null}
      </div>

      {cancelled ? (
        <div className="mb-8 p-4 border border-[#FF4D00]/50 bg-[#FF4D00]/10">
          <div className="font-mono text-[10px] tracking-widest text-[#FF4D00]">ORDER CANCELLED</div>
          <div className="font-body text-[13px] text-[#F5F3EF]/70 mt-1">This order was cancelled. Anything paid has already gone back to your original payment method.</div>
        </div>
      ) : null}

      {order.paymentStatus === "refunded" || order.paymentStatus === "partially_refunded" ? (
        <div className="mb-8 p-4 border border-[#2A2A2A] bg-[#111]">
          <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/60">
            {order.paymentStatus === "refunded" ? "REFUNDED" : "PARTIALLY REFUNDED"}
          </div>
          <div className="font-body text-[13px] text-[#F5F3EF]/70 mt-1">Refund on its way back to your card. Banks usually take 5–10 business days to show it.</div>
        </div>
      ) : null}

      <div className="relative">
        <div className="absolute left-[15px] top-0 bottom-0 w-[1px] bg-[#1A1A1A]">
          <div
            className="absolute top-0 left-0 w-full bg-[#FF4D00] transition-all duration-1000"
            style={{ height: `${(Math.max(0, lastDoneIndex(timeline.steps)) / Math.max(1, timeline.steps.length - 1)) * 100}%` }}
          />
        </div>

        <div className="space-y-8">
          {timeline.steps.map((step, i) => (
            <TimelineRow key={step.key} step={step} index={i} last={i === timeline.steps.length - 1} />
          ))}
        </div>
      </div>

      {tracking ? (
        <div className="mt-8 p-4 bg-[#111] border border-[#1A1A1A] flex flex-wrap items-center justify-between gap-3">
          <div className="font-mono text-[11px] tabular">
            <span className="text-[#F5F3EF]/40">TRACKING:</span> <span className="text-[#F5F3EF] tracking-widest">{tracking.number}</span>
            <span className="text-[#F5F3EF]/40"> • {carrierLabel(tracking.carrier)}</span>
          </div>
          {tracking.url ? (
            <a
              href={tracking.url}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono text-[10px] tracking-widest text-[#FF4D00] hover:text-white transition-colors"
            >
              TRACK THE BOX<ArrowIcon direction="up-right" className="ml-1.5" />
              <span className="sr-only"> (opens in new tab)</span>
            </a>
          ) : null}
        </div>
      ) : null}

      {order.activity.length > 0 ? (
        <div className="mt-8">
          <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 mb-3">LATEST STOPS</div>
          <ul className="divide-y divide-[#1A1A1A] border border-[#1A1A1A] bg-[#0a0a0a]">
            {order.activity.map((a, i) => (
              <li key={`${a.at}-${i}`} className="flex items-start gap-4 px-4 py-3">
                <span className="font-mono text-[10px] text-[#F5F3EF]/40 tabular shrink-0 w-[92px]">{formatDateTime(a.at)}</span>
                <span className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase shrink-0 w-[130px]">{activityLabel(a.type)}</span>
                <span className="font-body text-[12px] text-[#F5F3EF]/70 min-w-0">{a.description ?? a.label ?? ""}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-8 pt-6 border-t border-[#1A1A1A] font-mono text-[10px] text-[#F5F3EF]/40">
        Something about this order?{" "}
        <a href={`mailto:${order.supportEmail}?subject=${encodeURIComponent(`Order ${order.orderNumber}`)}`} className="text-[#FF4D00] hover:text-white transition-colors">
          {order.supportEmail}
        </a>
      </div>
    </div>
  );
}

/** Index of the furthest completed milestone (drives the progress rail). */
function lastDoneIndex(steps: TimelineStep[]): number {
  let last = 0;
  steps.forEach((s, i) => {
    if (s.state === "done") last = i;
  });
  return last;
}

function TimelineRow({ step, index, last }: { step: TimelineStep; index: number; last: boolean }) {
  const done = step.state === "done";
  const current = step.state === "current";
  const when = done ? formatRelativeDay(step.at) : step.estimate ? `Est. ${formatWindow(step.estimate)}` : "—";
  return (
    <div className="relative flex gap-6">
      <div
        className={`shrink-0 w-8 h-8 rounded-full border grid place-items-center font-mono text-[10px] font-bold z-10 transition-colors ${
          done ? "bg-[#FF4D00] border-[#FF4D00] text-white" : current ? "bg-[#111] border-[#FF4D00] text-[#F5F3EF]" : step.state === "cancelled" ? "bg-[#111] border-[#2A2A2A] text-[#F5F3EF]/30" : "bg-[#111] border-[#2A2A2A] text-[#F5F3EF]/30"
        }`}
        aria-hidden="true"
      >
        {done ? "✓" : index + 1}
      </div>
      <div className={`flex-1 pb-8 ${last ? "" : "border-b"} ${last ? "" : "border-[#1A1A1A]"} ${done || current ? "" : "opacity-40"}`}>
        <div className="flex flex-wrap items-baseline gap-3">
          <span className={`font-bold text-[14px] tracking-wide uppercase ${current ? "text-[#F5F3EF]" : ""}`}>{step.label}</span>
          {current ? <span className="font-mono text-[9px] px-1.5 py-0.5 bg-[#FF4D00] text-white animate-pulse">CURRENT</span> : null}
          {step.state === "cancelled" ? <span className="font-mono text-[9px] px-1.5 py-0.5 bg-[#2A2A2A] text-[#F5F3EF]/60">CANCELLED</span> : null}
          <span className="font-mono text-[10px] text-[#F5F3EF]/30 ml-auto tabular">{when}</span>
        </div>
        <div className="font-body text-[13px] text-[#F5F3EF]/60 mt-1">{step.description}</div>
      </div>
    </div>
  );
}
