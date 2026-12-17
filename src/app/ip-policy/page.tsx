import type { Metadata } from "next";
import { LegalPage, Mail, li, p, ul } from "@/components/legal/LegalPage";
import { env } from "@/lib/env";

export const metadata: Metadata = {
  title: "Intellectual Property & Rights Policy | Nemo's Card Shop",
  description: "Our policy regarding NFT artwork rights, licensing, commercial reproductions, DMCA takedown procedures, and named copyright agent.",
  alternates: { canonical: "/ip-policy" },
};

export default function IpPolicyPage() {
  const support = env().SUPPORT_EMAIL;
  return (
    <LegalPage
      eyebrow="LEGAL / INTELLECTUAL PROPERTY"
      title="IP &amp; Rights"
      italic="policy &amp; takedowns"
      supportEmail={support}
      intro={
        <p className={p}>
          We take artists&apos; and creators&apos; rights seriously. We&apos;re a custom fabrication shop: we print physical collectibles when a customer asks us to. This page lays out what we need from you, how we handle copyright claims, and our formal DMCA process. Short, clear, no legalese maze.
        </p>
      }
      sections={[
        {
          id: "customer-representation",
          heading: "Customer representations & licensing",
          body: (
            <>
              <p className={p}>
                When you order from us, you&apos;re telling us (and confirming) that at least one of these is true:
              </p>
              <ul className={ul}>
                <li className={li}>You are the current on-chain owner of the specified non-fungible token (NFT) at the time the order is submitted; or</li>
                <li className={li}>The underlying smart contract or project license explicitly grants token holders commercial or personal physical reproduction rights (e.g., CC0, Can’t Be Evil, or custom commercial rights grants); or</li>
                <li className={li}>You are the original creator of the artwork or have obtained written permission from the copyright owner to produce a physical specimen.</li>
              </ul>
              <p className={p}>
                We act purely as a technical service provider making physical goods to your instruction. We don&apos;t acquire, sell, transfer or license any rights in the artwork customers send us.
              </p>
            </>
          ),
        },
        {
          id: "verification-refusal",
          heading: "Verification & right of refusal",
          body: (
            <p className={p}>
              Before a slab is printed, our team manually reviews the submitted token against public on-chain data. We read ownership from the ledger, we never connect to or touch your wallet, and no signature is ever requested. Automatic wallet sign-in is on the roadmap; until it ships, treat this as a person checking, not an algorithm. We reserve the right to decline, pause or cancel any order where we believe the artwork was submitted without the necessary rights, infringes someone&apos;s trademark or copyright, or breaks our acceptable-use standards. If that happens, the unfulfilled order is cancelled and refunded in full. No argument, no drama.
            </p>
          ),
        },
        {
          id: "dmca-agent",
          heading: "Designated DMCA agent & takedown requests",
          body: (
            <>
              <p className={p}>
                If you believe your copyrighted work is being reproduced or shown on nemoscardshop.us without permission, send a written DMCA takedown notice to our designated copyright agent:
              </p>
              <div className="p-6 bg-[#111] border border-[#2A2A2A] rounded-none my-4 font-mono text-[12px] space-y-1 text-[#F5F3EF]/80">
                <div className="text-[#FF4D00] font-bold">Nemo&apos;s Card Shop, Copyright Agent</div>
                <div>Attn: Legal &amp; DMCA Department</div>
                <div>Email: <Mail email={support} subject="DMCA Takedown Notice" /></div>
                <div>Website: https://nemoscardshop.us</div>
              </div>
              <p className={p}>
                For the notice to count under 17 U.S.C. § 512(c)(3), it needs to include:
              </p>
              <ul className={ul}>
                <li className={li}>A physical or electronic signature of a person authorized to act on behalf of the copyright owner.</li>
                <li className={li}>Identification of the copyrighted work claimed to have been infringed.</li>
                <li className={li}>Identification of the material claimed to be infringing (including URLs, contract addresses, or order tokens).</li>
                <li className={li}>Information reasonably sufficient to permit us to contact you (name, address, telephone number, and email address).</li>
                <li className={li}>A statement that you have a good-faith belief that use of the material is not authorized by the copyright owner, its agent, or the law.</li>
                <li className={li}>A statement, made under penalty of perjury, that the information in the notification is accurate and that you are authorized to act on behalf of the owner.</li>
              </ul>
            </>
          ),
        },
        {
          id: "counter-notice",
          heading: "Counter-notifications",
          body: (
            <p className={p}>
              If something you submitted was taken down after a DMCA notice and you believe that was a mistake or a misidentification, you can send a counter-notification to our designated agent, meeting the requirements of 17 U.S.C. § 512(g)(3). If it&apos;s valid, we pass it straight to the party who complained.
            </p>
          ),
        },
        {
          id: "repeat-infringers",
          heading: "Repeat infringer policy",
          body: (
            <p className={p}>
              As the DMCA and other laws require, we will terminate or ban access for anyone who qualifies as a repeat infringer.
            </p>
          ),
        },
      ]}
    />
  );
}
