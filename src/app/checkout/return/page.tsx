"use client";

import { ArrowIcon } from "@/components/ui/ArrowIcon";
import { useEffect, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { FormNotice } from "@/components/forms/Field";

/**
 * Mirrors `/api/checkout/status`. The endpoint reports `status: "paid"` ONLY once the order exists
 * in our database — that is the signal this page waits for.
 */
interface CheckoutStatusResponse {
  ok?: boolean;
  status: "paid" | "pending" | "open" | "expired" | "failed";
  orderNumber?: string;
  lookupToken?: string;
  customerEmail?: string;
  recovered?: boolean;
  /** False when the deployment has no email provider configured. */
  emailDelivery?: boolean;
  /** False when this browser could not prove it started the checkout. */
  authorised?: boolean;
}

function CheckoutReturnContent() {
  const searchParams = useSearchParams();
  const sessionId = searchParams.get("session_id");

  const [loading, setLoading] = useState(!sessionId ? false : true);
  const [error, setError] = useState<string | null>(!sessionId ? "This link is missing its checkout reference" : null);
  const [data, setData] = useState<CheckoutStatusResponse | null>(null);

  useEffect(() => {
    if (!sessionId) {
      return;
    }

    let isMounted = true;
    let attempts = 0;
    const maxAttempts = 12; // Poll up to 24s while Stripe webhook completes

    const poll = async () => {
      try {
        const res = await fetch(`/api/checkout/status?session_id=${encodeURIComponent(sessionId)}`);
        const json = await res.json();

        if (!isMounted) return;

        if (json.ok && json.status === "paid") {
          setData(json);
          setLoading(false);
          return;
        }

        attempts++;
        if (attempts < maxAttempts) {
          setTimeout(poll, 2000);
        } else {
          setData(json.ok ? json : { status: "pending" });
          setLoading(false);
        }
      } catch (err) {
        if (!isMounted) return;
        setError((err as Error).message);
        setLoading(false);
      }
    };

    poll();

    return () => {
      isMounted = false;
    };
  }, [sessionId]);

  return (
    <main className="relative z-10 min-h-screen bg-[#080808] px-6 md:px-12 xl:px-24 pt-32 pb-24">
      <div className="max-w-[700px] mx-auto">
        <div className="flex items-center gap-3 mb-6">
          <span className="font-mono text-[10px] tracking-[0.3em] text-[#FF4D00]">CHECKOUT</span>
          <div className="w-12 h-[1px] bg-[#FF4D00]" />
          <span className="font-mono text-[10px] text-[#F5F3EF]/30">CONFIRMING YOUR ORDER</span>
        </div>

        {loading && (
          <div className="p-10 border border-[#2A2A2A] bg-[#111] text-center space-y-4">
            <div className="font-display font-bold text-[24px] uppercase tracking-tight">
              Confirming your payment…
            </div>
            <p className="font-body text-[14px] text-[#F5F3EF]/60">
              Stripe is giving us the nod and we&apos;re opening your job ticket. This takes just a moment, so hang tight.
            </p>
            <div className="w-8 h-8 border-2 border-[#FF4D00] border-t-transparent rounded-full animate-spin mx-auto mt-6" />
          </div>
        )}

        {!loading && error && (
          <div className="space-y-6">
            <FormNotice tone="error" title="We couldn’t verify that link">
              Something went wrong on our side: {error}. Nothing was charged twice, promise.
            </FormNotice>
            <Link
              href="/#forge"
              className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#F5F3EF] text-[#080808] hover:text-white transition-colors"
            >
              Back to the Forge
            </Link>
          </div>
        )}

        {!loading && !error && data && data.status === "paid" && (
          <div className="p-8 md:p-12 border border-[#2A2A2A] bg-[#0F0F0F] space-y-6">
            <div className="inline-block px-3 py-1 bg-[#00E5FF]/10 border border-[#00E5FF]/40 text-[#00E5FF] font-mono text-[11px] tracking-widest uppercase">
              Paid. You&apos;re in.
            </div>

            <h1 className="font-display font-black text-[32px] md:text-[44px] uppercase tracking-tight leading-tight">
              Your Slab Is In The Queue
            </h1>

            <div className="p-6 bg-[#141414] border border-[#222] space-y-3 font-mono text-[12px]">
              <div className="flex justify-between items-center text-[#F5F3EF]/60">
                <span>ORDER NUMBER</span>
                <span className="text-[#FF4D00] font-bold text-[15px]">{data.orderNumber}</span>
              </div>
              {data.customerEmail && (
                <div className="flex justify-between items-center text-[#F5F3EF]/60">
                  <span>{data.emailDelivery === false ? "EMAIL ON FILE" : "CONFIRMATION SENT TO"}</span>
                  <span className="text-[#F5F3EF]">{data.customerEmail}</span>
                </div>
              )}
            </div>

            {data.emailDelivery === false ? (
              /*
               * No email provider on this deployment: there is no receipt coming, so this page is
               * the only place the customer will ever see their order number and tracking link.
               * Say so, and tell them to keep them.
               */
              <FormNotice tone="info" title="Save your order number">
                Email isn&apos;t available on the shop right now, so no receipt is coming. Copy your order number above and bookmark the tracking link below. That link is how you check on the build.
              </FormNotice>
            ) : (
              <p className="font-body text-[14px] leading-relaxed text-[#F5F3EF]/70">
                Legend. We&apos;ve got your artwork and your specs. A receipt is on its way to your inbox, and you can watch the whole build (and the shipping) from your private tracking page:
              </p>
            )}

            <div className="flex flex-wrap gap-4 pt-4">
              {data.orderNumber && data.lookupToken ? (
                <Link
                  href={`/track/${data.orderNumber}?k=${data.lookupToken}`}
                  className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#FF4D00] text-white hover:bg-[#FF4D00]/80 transition-colors"
                >
                  Watch It Get Made<ArrowIcon direction="right" className="ml-2" />
                </Link>
              ) : (
                <Link
                  href="/#status"
                  className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#FF4D00] text-white hover:bg-[#FF4D00]/80 transition-colors"
                >
                  Open Order Status<ArrowIcon direction="right" className="ml-2" />
                </Link>
              )}
              <Link
                href="/#forge"
                className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#1A1A1A] text-[#F5F3EF] border border-[#2A2A2A] hover:border-[#FF4D00]/50 transition-colors"
              >
                Forge Another
              </Link>
            </div>
          </div>
        )}

        {!loading && !error && data && data.status !== "paid" && (
          <div className="p-8 md:p-12 border border-[#2A2A2A] bg-[#0F0F0F] space-y-6">
            {/*
              Every non-paid state gets its own words. "Your payment is still clearing" was shown
              for all of them, including a checkout that was never completed and one that was
              declined — which is how customers end up believing they have paid for something they
              have not.
            */}
            {data.status === "pending" && data.authorised === false ? (
              <>
                <div className="inline-block px-3 py-1 bg-[#FFE600]/10 border border-[#FFE600]/40 text-[#FFE600] font-mono text-[11px] tracking-widest uppercase">
                  Can&apos;t Confirm From This Browser
                </div>
                <h1 className="font-display font-black text-[28px] md:text-[36px] uppercase tracking-tight leading-tight">
                  Check Your Email For The Receipt
                </h1>
                <p className="font-body text-[14px] leading-relaxed text-[#F5F3EF]/70">
                  This page can only confirm an order in the browser that started the checkout. If you finished paying, your order is in the queue, and the confirmation email has your order number and your private tracking link. Nothing else to do on your end.
                </p>
              </>
            ) : data.status === "pending" ? (
              <>
                <div className="inline-block px-3 py-1 bg-[#FFE600]/10 border border-[#FFE600]/40 text-[#FFE600] font-mono text-[11px] tracking-widest uppercase">
                  Still Clearing
                </div>
                <h1 className="font-display font-black text-[28px] md:text-[36px] uppercase tracking-tight leading-tight">
                  Wrapping Up Your Order
                </h1>
                <p className="font-body text-[14px] leading-relaxed text-[#F5F3EF]/70">
                  {data.emailDelivery === false
                    ? "Your payment is still clearing. Email isn't available on the shop right now, so if you finished up on Stripe and this page hasn't confirmed within a minute, send us the email address you used and we'll confirm your order by hand."
                    : "Your payment is still clearing. If you finished up on Stripe, a confirmation email lands within a few minutes. Nothing else to do on your end."}
                </p>
              </>
            ) : (
              <>
                <div className="inline-block px-3 py-1 bg-[#FF4D00]/10 border border-[#FF4D00]/40 text-[#FF4D00] font-mono text-[11px] tracking-widest uppercase">
                  {data.status === "failed" ? "Payment Declined" : data.status === "expired" ? "Checkout Timed Out" : "Checkout Not Completed"}
                </div>
                <h1 className="font-display font-black text-[28px] md:text-[36px] uppercase tracking-tight leading-tight">
                  {data.status === "failed" ? "That Payment Didn't Go Through" : "You Haven't Been Charged"}
                </h1>
                <p className="font-body text-[14px] leading-relaxed text-[#F5F3EF]/70">
                  {data.status === "failed"
                    ? "Your bank or card provider declined the payment, so nothing was charged and no order was created. Try again with another card, or ask your bank to approve the payment."
                    : data.status === "expired"
                      ? "That checkout session timed out before payment, so nothing was charged. Your artwork and choices are still in the Forge. Start a fresh checkout whenever you're ready."
                      : "You came back before finishing on Stripe, so nothing was charged and no order was created. Your artwork and choices are still in the Forge."}
                </p>
              </>
            )}

            <div className="pt-4 flex gap-4">
              {data.status === "pending" ? (
                <Link
                  href="/#status"
                  className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#F5F3EF] text-[#080808] hover:text-white transition-colors"
                >
                  Check the Status
                </Link>
              ) : null}
              <Link
                href={data.status === "pending" ? "/" : "/#forge"}
                className="inline-flex items-center justify-center h-12 px-8 font-bold tracking-widest uppercase text-[12px] bg-[#1A1A1A] text-[#F5F3EF] border border-[#2A2A2A]"
              >
                {data.status === "pending" ? "Back to the Shop" : "Back to the Forge"}
              </Link>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

export default function CheckoutReturnPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#080808] flex items-center justify-center font-mono text-[12px] text-[#F5F3EF]/40 tracking-widest uppercase">
          One sec, checking that payment…
        </div>
      }
    >
      <CheckoutReturnContent />
    </Suspense>
  );
}
