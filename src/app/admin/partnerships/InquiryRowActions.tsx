"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function InquiryRowActions({ inquiryId, currentStatus }: { inquiryId: string; currentStatus: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const handleUpdate = async (status: string) => {
    setBusy(true);
    try {
      await fetch(`/api/admin/inquiries/${inquiryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex justify-end gap-1">
      {currentStatus !== "in_review" && (
        <button
          onClick={() => handleUpdate("in_review")}
          disabled={busy}
          className="px-2 py-1 bg-[#141414] border border-[#2A2A2A] text-[10px] uppercase text-[#F5F3EF]/70 hover:text-white"
        >
          Review
        </button>
      )}
      {currentStatus !== "accepted" && (
        <button
          onClick={() => handleUpdate("accepted")}
          disabled={busy}
          className="px-2 py-1 bg-[#00E5FF]/20 border border-[#00E5FF]/40 text-[10px] uppercase text-[#00E5FF] hover:bg-[#00E5FF]/30 font-bold"
        >
          Accept
        </button>
      )}
      {currentStatus !== "declined" && (
        <button
          onClick={() => handleUpdate("declined")}
          disabled={busy}
          className="px-2 py-1 bg-[#FF4D00]/10 border border-[#FF4D00]/30 text-[10px] uppercase text-[#FF4D00] hover:bg-[#FF4D00]/20"
        >
          Decline
        </button>
      )}
    </div>
  );
}
