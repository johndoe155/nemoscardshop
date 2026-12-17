import type { Metadata } from "next";
import { LegalLink, LegalPage, Mail, li, p, strong, ul } from "@/components/legal/LegalPage";
import { env } from "@/lib/env";

export const metadata: Metadata = {
  title: "Terms of Service | Nemo's Card Shop",
  description: "The terms that apply when you commission a slab from Nemo's Card Shop: your rights to the artwork, orders and payment, production and shipping, refunds, liability and governing law.",
  alternates: { canonical: "/terms" },
};

export default function TermsPage() {
  const support = env().SUPPORT_EMAIL;
  return (
    <LegalPage
      eyebrow="LEGAL / TERMS"
      title="Terms"
      italic="of service"
      supportEmail={support}
      intro={
        <p className={p}>
          These terms govern every order placed on nemoscardshop.us. By paying for a slab you agree to them. Please also read the{" "}
          <LegalLink href="/ip-policy">IP / Rights Policy</LegalLink> (the one page that is truly non-optional for what we make) and{" "}
          <LegalLink href="/shipping-returns">Shipping &amp; Returns</LegalLink>.{" "}
          <strong className={strong}>The short version:</strong> you send art you have the right to reproduce, we turn it into a physical slab, it takes as long as it takes, and once production starts it&apos;s yours.
        </p>
      }
      sections={[
        {
          id: "agreement",
          heading: "Agreement & who we are",
          body: (
            <>
              <p className={p}>
                Nemo&apos;s Card Shop (&quot;Nemo&apos;s&quot;, &quot;we&quot;, &quot;us&quot;) makes museum-grade physical slabs (printed cards sealed in acrylic cases with foil finishes) of artwork you supply, on a made-to-order basis. These terms are a contract between you and Nemo&apos;s. You must be at least 18 years old (or the age of majority where you live) and legally able to enter into a contract to place an order.
              </p>
              <p className={p}>
                If you are ordering on behalf of a club, DAO, project or company, you confirm you are authorised to bind that organisation.
              </p>
            </>
          ),
        },
        {
          id: "your-rights",
          heading: "Your rights to the artwork",
          body: (
            <>
              <p className={p}>
                <strong className={strong}>You confirm, at checkout, that you own the NFT or otherwise hold the right (under the collection&apos;s license or with the creator&apos;s permission) to reproduce the artwork in physical form for your own use or for the use you describe.</strong> We do not grant you any rights in the artwork. At production time our team manually reviews ownership against public on-chain data before the slab is printed; automatic wallet sign-in is on the roadmap. We never ask for your seed phrase, never request a signature and never take custody of a wallet.
              </p>
              <p className={p}>
                If we reasonably believe an order infringes someone else&apos;s rights, we may refuse or cancel it. If we cancel for that reason after payment, we refund in full. See the <LegalLink href="/ip-policy">IP / Rights Policy</LegalLink> for how complaints are handled.
              </p>
            </>
          ),
        },
        {
          id: "orders-pricing",
          heading: "Orders, pricing & payment",
          body: (
            <>
              <ul className={ul}>
                <li className={li}>Prices are in US dollars and worked out on our server from the live price table the moment you check out: the per-card finish rate (bulk tiers kick in at 10 / 25 / 50 / 100+) plus any slab upgrade, per card.</li>
                <li className={li}>Shipping is free inside the United States and a flat $15 per order everywhere else. No sales tax or VAT is added at checkout: the cards-plus-shipping figure you see before paying is the total we charge. Import duties or taxes charged by your own customs authority are separate and are on the recipient.</li>
                <li className={li}>Stripe handles payment on their own hosted checkout, so card details never touch our servers. We keep the order record, the amount and the Stripe payment IDs, enough to do the books and issue refunds.</li>
                <li className={li}>If a pricing blunder slips through, we&apos;ll correct it and get in touch before producing anything. Then it&apos;s your call: take the corrected price or cancel for a full refund.</li>
                <li className={li}>The cap is 500 cards per order. Bigger runs are partnerships, so hit the inquiry form and let&apos;s talk.</li>
              </ul>
            </>
          ),
        },
        {
          id: "production-shipping",
          heading: "Production, shipping & delivery",
          body: (
            <>
              <p className={p}>
                Every slab is made to order. Production usually takes 7–12 days from payment to dispatch (the exact range is published on the site and in your confirmation). <strong className={strong}>Those ranges are estimates, not promises</strong>, because bulk orders, new finishes and holiday rush can stretch them. You&apos;ll get an email as your order moves into design, production and shipping, and the tracking page always shows where things stand.
              </p>
              <p className={p}>
                International orders may attract customs duties and taxes; those are on the recipient. Full details live in <LegalLink href="/shipping-returns">Shipping &amp; Returns</LegalLink>.
              </p>
            </>
          ),
        },
        {
          id: "cancellations-refunds",
          heading: "Cancellations, refunds & defects",
          body: (
            <>
              <ul className={ul}>
                <li className={li}>
                  <strong className={strong}>Made to order means non-refundable once production starts.</strong> Before then, cancel any time for a full refund.
                </li>
                <li className={li}>If a slab arrives defective (print flaws, seal failure, a damaged case, the wrong artwork), we reprint it free. Just send photos within 30 days of delivery.</li>
                <li className={li}>If we can&apos;t fulfil an order (unreadable artwork, a rights concern, materials we can&apos;t get), we cancel it and refund you in full.</li>
                <li className={li}>Refunds land back on the original payment method, though banks usually take 5–10 business days to show them.</li>
              </ul>
            </>
          ),
        },
        {
          id: "acceptable-use",
          heading: "Acceptable use",
          body: (
            <p className={p}>
              Please don&apos;t use us to reproduce anything unlawful, anything sexualising minors, harassment or hate speech, anything that infringes another&apos;s rights, or content impersonating a person or project. We&apos;ll refuse, cancel and refund those orders, and report them where the law demands. No scraping, no hammering the site, no poking at our APIs. That&apos;s not the vibe.
            </p>
          ),
        },
        {
          id: "our-ip",
          heading: "Our intellectual property",
          body: (
            <p className={p}>
              The Nemo&apos;s Card Shop name, logo, mascot, photography, finishes, shaders and site design belong to us. The slab you buy is yours to keep, gift or resell. We may photograph finished slabs for the gallery unless you ask us not to at checkout or by email, and we never claim any right in your artwork.
            </p>
          ),
        },
        {
          id: "liability",
          heading: "Disclaimers & limitation of liability",
          body: (
            <>
              <p className={p}>
                The site is provided &quot;as is&quot;. To the fullest extent the law allows, we&apos;re not liable for indirect, incidental or consequential damages, lost profits, or any change in the underlying NFT&apos;s value. Our total liability for an order is capped at what you paid for it. Nothing here limits liability that legally can&apos;t be limited.
              </p>
              <p className={p}>
                You agree to indemnify Nemo&apos;s against third-party claims arising from artwork you supplied without the right to reproduce it, or from your breach of these terms.
              </p>
            </>
          ),
        },
        {
          id: "governing-law",
          heading: "Governing law & disputes",
          body: (
            <p className={p}>
              These terms are governed by the laws of the State of Ohio, USA, without regard to conflict-of-law rules. Before any formal proceeding, both sides agree to try in good faith to resolve the dispute by emailing <Mail email={support} subject="Dispute" /> and waiting 30 days for a reply. Either party may bring an individual claim in small-claims court; all other claims are brought in the state or federal courts located in Franklin County, Ohio. If you are a consumer in the EU or UK, you keep any mandatory protections of your home law.
            </p>
          ),
        },
        {
          id: "changes",
          heading: "Changes to these terms",
          body: (
            <p className={p}>
              We may update these terms; the &quot;last updated&quot; date at the top always reflects the version in force. Your order is governed by the version you accepted at checkout, which we timestamp and keep. Big changes get announced by email to anyone with an open order.
            </p>
          ),
        },
      ]}
    />
  );
}
