"use client";

import { ArrowIcon } from "@/components/ui/ArrowIcon";
import { useEffect, useState, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { FormNotice } from "@/components/forms/Field";

function VerifyContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get("token");

  const [loading, setLoading] = useState(!token ? false : true);
  const [error, setError] = useState<string | null>(!token ? "This sign-in link is missing its code." : null);

  useEffect(() => {
    if (!token) {
      return;
    }

    let isMounted = true;

    fetch(`/api/auth/verify?token=${encodeURIComponent(token)}`)
      .then((res) => res.json())
      .then((json) => {
        if (!isMounted) return;
        if (json.ok) {
          if (json.mfaRequired) {
            router.replace("/admin/login/mfa");
          } else {
            router.replace("/admin");
          }
        } else {
          setError(json.error?.message || "That sign-in link has expired — request a new one.");
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!isMounted) return;
        setError((err as Error).message);
        setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [token, router]);

  return (
    <main className="min-h-screen bg-[#080808] flex items-center justify-center px-6">
      <div className="w-full max-w-[440px] p-8 md:p-10 bg-[#0F0F0F] border border-[#2A2A2A] space-y-6 text-center">
        {loading && (
          <div className="space-y-4">
            <div className="font-display font-bold text-[20px] uppercase tracking-tight">
              Verifying credentials...
            </div>
            <div className="w-6 h-6 border-2 border-[#FF4D00] border-t-transparent rounded-full animate-spin mx-auto mt-4" />
          </div>
        )}

        {!loading && error && (
          <div className="space-y-6 text-left">
            <FormNotice tone="error" title="That didn’t work">{error}</FormNotice>
            <a
              href="/admin/login"
              className="block text-center font-mono text-[11px] tracking-widest uppercase text-[#FF4D00] hover:underline"
            >
              <ArrowIcon direction="left" className="mr-2" />Back to admin sign-in
            </a>
          </div>
        )}
      </div>
    </main>
  );
}

export default function VerifyPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#080808] flex items-center justify-center font-mono text-[12px] text-[#F5F3EF]/40 tracking-widest uppercase">
          Verifying...
        </div>
      }
    >
      <VerifyContent />
    </Suspense>
  );
}
