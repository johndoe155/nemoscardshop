import type { Metadata } from "next";
import { LegalLink, LegalPage, Mail, li, p, strong, ul } from "@/components/legal/LegalPage";
import { env } from "@/lib/env";

export const metadata: Metadata = {
  title: "Privacy Policy | Nemo's Card Shop",
  description: "What Nemo's Card Shop collects, why, who processes it, how long we keep it and how to request deletion.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  const support = env().SUPPORT_EMAIL;
  return (
    <LegalPage
      eyebrow="LEGAL / PRIVACY"
      title="Privacy"
      italic="policy"
      supportEmail={support}
      intro={
        <p className={p}>
          We collect exactly what we need to make and ship your slab, keep the books and answer your emails. Nothing more. No ad trackers, no wallet connections, and your card number never reaches us. Below is precisely what we hold, who else sees it, and how to get rid of it.
        </p>
      }
      sections={[
        {
          id: "controller",
          heading: "Who is responsible",
          body: (
            <p className={p}>
              Nemo&apos;s Card Shop is the controller of the personal data described here. Contact: <Mail email={support} subject="Privacy request" />. We are based in the United States.
            </p>
          ),
        },
        {
          id: "what-we-collect",
          heading: "What we collect & why",
          body: (
            <ul className={ul}>
              <li className={li}>
                <strong className={strong}>Order data</strong>: name, email, phone, shipping address, the finish / slab / quantity you chose, order number, amounts, tax and the Stripe payment identifiers. <em>Why:</em> to take payment, produce, ship and support your order, and to meet tax and accounting obligations (contract, legal obligation).
              </li>
              <li className={li}>
                <strong className={strong}>Artwork</strong>: the image file you upload or the NFT media we copy on your behalf, plus the contract address, token id, collection name and token name you entered. <em>Why:</em> to print your slab and to be able to show we acted on your instruction if a rights question arises (contract, legitimate interest).
              </li>
              <li className={li}>
                <strong className={strong}>Consent record</strong>: the timestamp, policy version and a keyed hash of your IP address when you accepted the Terms, IP Policy and refund policy at checkout. <em>Why:</em> to evidence your agreement (legal obligation, legitimate interest). The hash cannot be reversed to an IP address.
              </li>
              <li className={li}>
                <strong className={strong}>Messages</strong>: partnership inquiries, contact-form messages and the emails we exchange. <em>Why:</em> to answer you (contract / legitimate interest).
              </li>
              <li className={li}>
                <strong className={strong}>Newsletter</strong>: your email, consent timestamp, consent source and a keyed IP hash, status (pending / confirmed / unsubscribed). <em>Why:</em> only with your consent, and only until you unsubscribe.
              </li>
              <li className={li}>
                <strong className={strong}>Technical data</strong>: for public forms and lookups we keep a keyed IP hash and your user-agent string alongside the record, and rate-limit by IP in memory. <em>Why:</em> spam and abuse prevention (legitimate interest).
              </li>
              <li className={li}>
                <strong className={strong}>What we do not collect</strong>: card numbers or bank details (Stripe handles those), wallet signatures, seed phrases, advertising identifiers or cross-site browsing data.
              </li>
            </ul>
          ),
        },
        {
          id: "processors",
          heading: "Who processes it",
          body: (
            <ul className={ul}>
              <li className={li}><strong className={strong}>Stripe</strong>: checkout, payment and refunds. Receives your email, name, phone number, shipping address and order amounts.</li>
              <li className={li}><strong className={strong}>Shipping providers</strong> (Shippo and the carrier that carries your parcel): name, address, phone, parcel weight and order reference.</li>
              <li className={li}><strong className={strong}>Transactional email</strong> (Resend): your email address and the content of order updates.</li>
              <li className={li}><strong className={strong}>Hosting &amp; data</strong>: Vercel (application) and Supabase (database and private file storage for your artwork). Both in the United States.</li>
              <li className={li}><strong className={strong}>Spam protection</strong>: Cloudflare Turnstile on public forms; receives a token and your IP address for verification.</li>
              <li className={li}><strong className={strong}>NFT metadata</strong>: when you enter a contract and token id, our server reads the public metadata from Alchemy and downloads the image into private storage for your order. Alchemy sees the request, not your identity, and we never see your name, wallet or keys.</li>
              <li className={li}><strong className={strong}>Marketing email</strong>: if configured, confirmed newsletter subscribers are synced to Klaviyo or Mailchimp. The provider in use is listed in the confirmation email footer.</li>
            </ul>
          ),
        },
        {
          id: "cookies",
          heading: "Cookies & consent",
          body: (
            <p className={p}>
              No tracking cookies, no advertising cookies, no analytics scripts on the public site. The one cookie we set is the boring, strictly necessary kind: an httpOnly session cookie for admins signing into the dashboard. If we ever add non-essential analytics or marketing tags, you&apos;ll get a consent banner first, and we&apos;ll respect your answer.
            </p>
          ),
        },
        {
          id: "retention",
          heading: "How long we keep it",
          body: (
            <ul className={ul}>
              <li className={li}>Orders, invoices and consent records: 7 years (tax and accounting).</li>
              <li className={li}>Artwork files: until 90 days after delivery, then deleted from storage (we keep the order line and a text description of the art).</li>
              <li className={li}>Partnership inquiries and contact messages: 24 months.</li>
              <li className={li}>Newsletter: until you unsubscribe, plus a suppression entry so we do not re-add you. A signup that was never confirmed is deleted after 30 days.</li>
              <li className={li}>Copies of the emails we send you: 180 days, then the message body is deleted (we keep only what was sent and when).</li>
              <li className={li}>Login tokens and rate-limit counters: minutes to hours.</li>
            </ul>
          ),
        },
        {
          id: "transfers",
          heading: "International transfers",
          body: (
            <p className={p}>
              Our processors are based in the US. If you&apos;re in the EU, UK or anywhere else with transfer restrictions, your data moves under the processor&apos;s standard contractual clauses or an equally lawful mechanism. Want the specifics? Ask and we&apos;ll send them over.
            </p>
          ),
        },
        {
          id: "your-rights",
          heading: "Your rights",
          body: (
            <>
              <p className={p}>
                Depending on where you live (including under the GDPR and the CCPA/CPRA), you may have the right to access, correct, delete or port your personal data, to object to or restrict certain processing, and not to be discriminated against for exercising those rights. To exercise any of them email <Mail email={support} subject="Privacy request" /> with the order number or email address concerned. We verify the request against the contact details we hold and respond within 30 days.
              </p>
              <p className={p}>
                Fair warning: deleting your data can mean we&apos;re no longer able to support or reprint an order. If that&apos;s the case, we&apos;ll say so before anything is deleted.
              </p>
            </>
          ),
        },
        {
          id: "security",
          heading: "Security",
          body: (
            <p className={p}>
              Artwork lives in a private bucket you can only reach through short-lived signed URLs. The database answers only to server code holding the service key. Admin access needs an allowlisted email, a single-use magic link and, when enabled, a TOTP second factor. Everything travels encrypted. See also our <LegalLink href="/terms">Terms</LegalLink>.
            </p>
          ),
        },
        {
          id: "children",
          heading: "Children",
          body: <p className={p}>This shop isn&apos;t aimed at under-16s, and we don&apos;t knowingly collect their data.</p>,
        },
        {
          id: "changes",
          heading: "Changes",
          body: (
            <p className={p}>
              This page changes when our processors or our practices do. The date at the top always tells you which version you&apos;re reading. Anything material gets announced to customers with open orders and to newsletter subscribers.
            </p>
          ),
        },
      ]}
    />
  );
}
