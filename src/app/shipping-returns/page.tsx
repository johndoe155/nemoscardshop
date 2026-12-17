import type { Metadata } from "next";
import { LegalLink, LegalPage, Mail, li, p, strong, ul } from "@/components/legal/LegalPage";
import { env } from "@/lib/env";

export const metadata: Metadata = {
  title: "Shipping & Returns | Nemo's Card Shop",
  description: "Production times, shipping rates, international duties, tracking, refunds for defective slabs and why made-to-order items are non-refundable once production starts.",
  alternates: { canonical: "/shipping-returns" },
};

export default function ShippingReturnsPage() {
  const support = env().SUPPORT_EMAIL;
  return (
    <LegalPage
      eyebrow="LEGAL / SHIPPING & RETURNS"
      title="Shipping"
      italic="&amp; returns"
      supportEmail={support}
      intro={
        <p className={p}>
          Every slab is printed, finished and sealed one at a time, for you, with your artwork, which is why we can&apos;t just pop it back on a shelf. Here&apos;s how long production takes, how we ship, and exactly what we do if something turns up damaged.
        </p>
      }
      sections={[
        {
          id: "production-time",
          heading: "Production times",
          body: (
            <>
              <p className={p}>
                The clock starts when your payment clears and stops when we hand the parcel to the carrier.
              </p>
              <ul className={ul}>
                <li className={li}><strong className={strong}>Standard orders (1–9 slabs):</strong> typically 7 to 12 business days.</li>
                <li className={li}><strong className={strong}>Bulk orders (10–500 slabs):</strong> 14 to 21 business days, depending on finish complexity.</li>
                <li className={li}><strong className={strong}>Custom partnerships (500+ slabs):</strong> schedule agreed on acceptance.</li>
              </ul>
              <p className={p}>
                These are honest estimates, not guarantees. Holiday rushes, custom foil tooling and the occasional snowstorm can add a few days. If your order slips, we email you before you have to ask.
              </p>
            </>
          ),
        },
        {
          id: "shipping-rates",
          heading: "Shipping rates & destinations",
          body: (
            <ul className={ul}>
              <li className={li}><strong className={strong}>United States:</strong> Free standard shipping on all orders via USPS Ground Advantage or UPS Ground (3–5 business days in transit).</li>
              <li className={li}><strong className={strong}>International:</strong> Flat $15 per order worldwide via DHL Express, USPS Priority Mail International, or regional equivalents (5–14 business days in transit).</li>
              <li className={li}><strong className={strong}>Destinations we cannot ship to:</strong> countries and regions subject to US export sanctions (Cuba, Iran, North Korea, Syria, and occupied regions of Ukraine).</li>
            </ul>
          ),
        },
        {
          id: "customs-duties",
          heading: "Customs, duties & import VAT",
          body: (
            <p className={p}>
              Heads up for international orders: your parcel may be subject to customs clearance, import duty and local VAT set by your country&apos;s customs authority. Those charges are yours to cover and are collected by the carrier before or on delivery, and we can&apos;t predict or absorb them.
            </p>
          ),
        },
        {
          id: "tracking",
          heading: "Tracking your order",
          body: (
            <p className={p}>
              The moment your label is generated we email you a tracking link and your own private lookup token. You can also check live status any time on the <LegalLink href="/#track">Order Status</LegalLink> page using your order number (e.g. <span className="font-mono text-[#FF4D00]">NMO-XXXXXX</span>) and the email address used at checkout.
            </p>
          ),
        },
        {
          // `refunds` is the anchor every link uses (checkout consent copy, /contact): it named a
          // section id that did not exist, so the "see the refund policy" link scrolled to the top of
          // the page. The heading keeps the cancellation promise, the id matches the links.
          id: "refunds",
          heading: "Cancellations & refunds",
          body: (
            <>
              <p className={p}>
                Changed your mind? Cancel for a <strong className={strong}>100% full refund</strong> any time before production kicks off. That&apos;s while your status still reads &quot;Received&quot; or &quot;In Design&quot;.
              </p>
              <p className={p}>
                Once your order hits &quot;In Production&quot;, we&apos;ve started cutting acrylic, laying foil and sealing cases. Each slab carries artwork printed just for you and can&apos;t be reused, so <strong className={strong}>orders in production can&apos;t be cancelled or refunded</strong>.
              </p>
            </>
          ),
        },
        {
          id: "damages-defects",
          heading: "Damaged, defective or incorrect items",
          body: (
            <>
              <p className={p}>
                We stand behind the physical quality of every slab that leaves the shop. If yours shows up with any of this, it&apos;s on us:
              </p>
              <ul className={ul}>
                <li className={li}>Cracked, scratched or foggy acrylic case</li>
                <li className={li}>Defective sonic weld or case separation</li>
                <li className={li}>Print misalignment, color banding or major foil delamination</li>
                <li className={li}>Incorrect artwork, finish or slab tier relative to what you ordered</li>
              </ul>
              <p className={p}>
                Email <Mail email={support} subject="Damaged order" /> within <strong className={strong}>30 days of delivery</strong> with your order number and a couple of clear photos. We reprint and reship at our cost on expedited shipping, or refund you in full if a reprint isn&apos;t possible.
              </p>
            </>
          ),
        },
        {
          id: "lost-parcels",
          heading: "Lost or stolen packages",
          body: (
            <p className={p}>
              If tracking has gone quiet for 14 business days (domestic) or 21 (international), or if the carrier swears it was delivered and you can&apos;t find it, email <Mail email={support} subject="Lost package inquiry" />. We open a tracer with the carrier and, if it&apos;s still unresolved after 5 days, we remake and reship your order.
            </p>
          ),
        },
      ]}
    />
  );
}
