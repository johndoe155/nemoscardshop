import { ArrowIcon } from "@/components/ui/ArrowIcon";
import { Suspense } from "react";
import { TrackLookup } from "@/components/track/TrackLookup";
import Link from "next/link";

interface TrackPageProps {
  params: Promise<{ orderNumber: string }>;
  searchParams: Promise<{ k?: string }>;
}

export default async function TrackPage({ params, searchParams }: TrackPageProps) {
  const { orderNumber } = await params;
  const { k } = await searchParams;

  return (
    <main className="relative z-10 min-h-screen bg-[#080808] px-6 md:px-12 xl:px-24 pt-32 pb-24">
      <div className="max-w-[1000px] mx-auto">
        <div className="mb-8">
          <Link
            href="/#status"
            className="inline-flex items-center gap-2 font-mono text-[11px] tracking-widest uppercase text-[#F5F3EF]/50 hover:text-[#FF4D00] transition-colors"
          >
            <ArrowIcon direction="left" />Back to the lookup
          </Link>
        </div>

        <Suspense
          fallback={
            <div className="p-12 text-center font-mono text-[12px] text-[#F5F3EF]/40 tracking-widest uppercase">
              Opening your order…
            </div>
          }
        >
          <TrackLookup orderNumber={orderNumber.toUpperCase()} token={k ?? null} />
        </Suspense>
      </div>
    </main>
  );
}
