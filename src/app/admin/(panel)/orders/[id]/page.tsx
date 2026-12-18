import { ArrowIcon } from "@/components/ui/ArrowIcon";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { getOrderRow, listOrderItems, listOrderEvents, refundableRemaining } from "@/lib/db/orders";
import { isShippoConfigured } from "@/lib/shipping/shippo";
import { listArtworkForOrder } from "@/lib/db/artwork";
import { formatCents } from "@/lib/pricing/catalog";
import type { ShipAddress } from "@/lib/db/database.types";
import { OrderDetailActions } from "./OrderDetailActions";

interface OrderDetailProps {
  params: Promise<{ id: string }>;
}

export default async function AdminOrderDetailPage({ params }: OrderDetailProps) {
  const authed = await requireAdminPage();
  const { id } = await params;

  let order;
  let items = [];
  let events = [];
  let artworks = [];

  try {
    order = await getOrderRow(id);
    if (!order) notFound();
    items = await listOrderItems(order.id);
    events = await listOrderEvents(order.id);
    artworks = await listArtworkForOrder(order.id);
  } catch (err) {
    console.error("[admin-order-detail] Error:", err);
    notFound();
  }

  const addr = (order.ship_to as unknown as ShipAddress) || {
    name: order.customer_name,
    line1: "",
    line2: null,
    city: "",
    state: null,
    postal: "",
    country: order.country,
    phone: order.phone,
  };

  return (
    <div className="space-y-8">
      <div>
        <Link
          href="/admin/orders"
          className="inline-flex items-center gap-2 font-mono text-[11px] tracking-widest uppercase text-[#F5F3EF]/50 hover:text-[#FF4D00] mb-4 transition-colors"
        >
          <ArrowIcon direction="left" />Back to Orders
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">
              SLAB FULFILLMENT JOB
            </div>
            <h1 className="font-display font-black text-[32px] uppercase tracking-tight">
              Order {order.order_number}
            </h1>
          </div>

          <div className="flex items-center gap-3">
            <span className="px-3 py-1 bg-[#1A1A1A] border border-[#2A2A2A] font-mono text-[11px] uppercase tracking-wider">
              Status: {order.status.replace("_", " ")}
            </span>
            {order.review_required && (
              <span className="px-3 py-1 bg-[#FF4D00]/20 border border-[#FF4D00] text-[#FF4D00] font-mono text-[11px] uppercase tracking-wider">
                On hold — needs review
              </span>
            )}
            <span
              className={`px-3 py-1 font-mono text-[11px] uppercase tracking-wider ${
                order.payment_status === "paid"
                  ? "bg-[#00E5FF]/10 text-[#00E5FF] border border-[#00E5FF]/30"
                  : "bg-[#FFE600]/10 text-[#FFE600] border border-[#FFE600]/30"
              }`}
            >
              Payment: {order.payment_status.replace("_", " ")}
            </span>
            {/*
              A chargeback and a refund that never reached the customer are the two payment states
              that need an owner to act, and neither is visible in `payment_status`. Before these
              badges the only sign of either was an alert webhook.
            */}
            {order.dispute_status && (
              <span className="px-3 py-1 bg-[#FF4D00]/20 border border-[#FF4D00] text-[#FF4D00] font-mono text-[11px] uppercase tracking-wider">
                Disputed: {order.dispute_status.replace(/_/g, " ")}
              </span>
            )}
            {order.refund_failed_at && (
              <span className="px-3 py-1 bg-[#FF4D00]/20 border border-[#FF4D00] text-[#FF4D00] font-mono text-[11px] uppercase tracking-wider">
                Refund failed
              </span>
            )}
          </div>
        </div>
        {order.refund_failed_at && order.refund_failure_reason && (
          <p className="mt-3 font-mono text-[11px] text-[#FF4D00]">
            Stripe could not send the refund ({order.refund_failure_reason}). The customer has NOT been refunded. Retry from the Stripe dashboard.
          </p>
        )}
      </div>

      {/* Grid: 2 columns */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left Column (2 spans): Items, Artwork, Tracking, Events */}
        <div className="lg:col-span-2 space-y-8">
          {/* Items */}
          <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] space-y-4">
            <h2 className="font-display font-bold text-[18px] uppercase tracking-tight">
              Configured Slabs ({items.length})
            </h2>

            <div className="space-y-4">
              {items.map((item) => (
                <div key={item.id} className="p-4 bg-[#141414] border border-[#222] font-mono text-[12px] space-y-2">
                  <div className="flex justify-between items-start">
                    <div>
                      <div className="font-bold text-[14px] text-[#F5F3EF]">
                        {item.title || "Custom Artwork Slab"}
                      </div>
                      <div className="text-[11px] text-[#F5F3EF]/50">
                        Line #{item.line_no}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-bold text-[#FF4D00]">
                        {formatCents(item.total_cents)}
                      </div>
                      <div className="text-[10px] text-[#F5F3EF]/40">
                        {item.quantity} unit(s) @ {formatCents(item.unit_price_cents)}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 pt-2 border-t border-[#1F1F1F]">
                    <span className="px-2 py-0.5 bg-[#1F1F1F] text-[10px] uppercase">
                      Finish: {item.finish}
                    </span>
                    {item.sub_finish && (
                      <span className="px-2 py-0.5 bg-[#1F1F1F] text-[10px] uppercase">
                        Sub: {item.sub_finish}
                      </span>
                    )}
                    <span className="px-2 py-0.5 bg-[#1F1F1F] text-[10px] uppercase">
                      Slab: {item.slab}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Artwork Files */}
          <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] space-y-4">
            <h2 className="font-display font-bold text-[18px] uppercase tracking-tight">
              Vault Artwork Assets
            </h2>

            {artworks.length === 0 ? (
              <div className="font-mono text-[11px] text-[#F5F3EF]/40">
                No high-res assets attached here — check the item snapshot.
              </div>
            ) : (
              <div className="space-y-3 font-mono text-[12px]">
                {artworks.map((art) => (
                  <div key={art.id} className="p-4 bg-[#141414] border border-[#222] flex justify-between items-center">
                    <div>
                      <div className="font-bold text-[#F5F3EF]">
                        {art.nft_name || art.original_filename || art.nft_token_id || "Artwork"}
                      </div>
                      <div className="text-[10px] text-[#F5F3EF]/40">
                        {art.content_type || "image"} • {art.size_bytes ? `${Math.round(art.size_bytes / 1024)} KB` : "Stored"}
                        {art.width && art.height ? ` • ${art.width}×${art.height}px` : ""}
                        {art.nft_chain ? ` • ${art.nft_chain}` : ""}
                        {art.nft_lookup_at ? ` • metadata read ${new Date(art.nft_lookup_at).toISOString().slice(0, 10)}` : ""}
                      </div>
                    </div>
                    <a
                      href={`/api/admin/orders/${order.id}/artwork?asset=${art.id}`}
                      className="px-3 py-1.5 bg-[#FF4D00] text-white text-[11px] font-bold uppercase hover:bg-[#FF4D00]/80"
                    >
                      Download Hi-Res<ArrowIcon direction="right" className="ml-1.5" />
                    </a>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Events Log */}
          <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] space-y-4">
            <h2 className="font-display font-bold text-[18px] uppercase tracking-tight">
              Order Timeline &amp; Audit Log
            </h2>

            <div className="space-y-3 font-mono text-[12px]">
              {events.length === 0 ? (
                <div className="text-[#F5F3EF]/40 text-[11px]">No timeline events recorded.</div>
              ) : (
                events.map((ev) => (
                  <div key={ev.id} className="p-3 bg-[#141414] border-l-2 border-[#FF4D00] space-y-1">
                    <div className="flex justify-between text-[10px] text-[#F5F3EF]/40 uppercase">
                      <span>{ev.type}</span>
                      <span>{new Date(ev.occurred_at || ev.created_at).toLocaleString()}</span>
                    </div>
                    <div className="font-bold text-[#F5F3EF]">{ev.label || ev.description || ev.type}</div>
                    {ev.description && <div className="text-[11px] text-[#F5F3EF]/60">{ev.description}</div>}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Customer, Shipping, Financial, Interactive Actions */}
        <div className="space-y-8">
          {/* Customer & Shipping */}
          <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] space-y-4 font-mono text-[12px]">
            <h2 className="font-display font-bold text-[18px] uppercase tracking-tight font-sans">
              Customer &amp; Shipping
            </h2>

            <div className="space-y-2 text-[#F5F3EF]/80">
              <div>
                <span className="text-[#F5F3EF]/40 uppercase text-[10px] block">Contact</span>
                <span className="font-bold text-[#F5F3EF]">{order.customer_name}</span>
                <div className="text-[11px] text-[#FF4D00]">{order.email}</div>
              </div>

              <div className="pt-2 border-t border-[#1F1F1F]">
                <span className="text-[#F5F3EF]/40 uppercase text-[10px] block">Shipping Address</span>
                <div>{addr.line1}</div>
                {addr.line2 && <div>{addr.line2}</div>}
                <div>{addr.city}{addr.state ? `, ${addr.state}` : ""} {addr.postal}</div>
                <div>{addr.country}</div>
              </div>

              {order.tracking_number && (
                <div className="pt-2 border-t border-[#1F1F1F]">
                  <span className="text-[#F5F3EF]/40 uppercase text-[10px] block">Carrier Tracking</span>
                  <div className="font-bold text-[#00E5FF]">
                    {order.shipping_carrier || "Carrier"}: {order.tracking_number}
                  </div>
                  {order.tracking_url && (
                    <a
                      href={order.tracking_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-[#FF4D00] hover:underline"
                    >
                      Track Package<ArrowIcon direction="up-right" className="ml-1.5" />
                      <span className="sr-only"> (opens in new tab)</span>
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Pricing breakdown */}
          <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] space-y-3 font-mono text-[12px]">
            <h2 className="font-display font-bold text-[18px] uppercase tracking-tight font-sans">
              Payment Summary
            </h2>

            <div className="flex justify-between text-[#F5F3EF]/60">
              <span>Subtotal</span>
              <span>{formatCents(order.subtotal_cents)}</span>
            </div>
            <div className="flex justify-between text-[#F5F3EF]/60">
              <span>Shipping</span>
              <span>{formatCents(order.shipping_cents)}</span>
            </div>
            <div className="flex justify-between text-[#F5F3EF]/60">
              <span>Sales Tax</span>
              <span>{formatCents(order.tax_cents)}</span>
            </div>
            <div className="flex justify-between text-[#F5F3EF] font-bold text-[14px] pt-2 border-t border-[#1F1F1F]">
              <span>Total Paid</span>
              <span className="text-[#FFE600]">{formatCents(order.total_cents)}</span>
            </div>
          </div>

          {/* Interactive Actions (Status, Label, Tracking, Refund, Notes) */}
          <OrderDetailActions
            orderId={order.id}
            currentStatus={order.status}
            paymentStatus={order.payment_status}
            totalCents={order.total_cents}
            refundableCents={refundableRemaining(order)}
            reviewRequired={order.review_required}
            reviewReason={order.review_reason}
            labelUrl={order.label_url}
            trackingNumber={order.tracking_number}
            trackingCarrier={order.shipping_carrier}
            shippoConfigured={isShippoConfigured()}
            isOwner={authed.admin.role === "owner"}
          />
        </div>
      </div>
    </div>
  );
}
