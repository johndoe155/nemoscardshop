"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function MessageRowActions({ messageId, currentStatus }: { messageId: string; currentStatus: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const handleUpdate = async (status: string) => {
    setBusy(true);
    try {
      await fetch(`/api/admin/messages/${messageId}`, {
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
      {currentStatus !== "replied" && (
        <button
          onClick={() => handleUpdate("replied")}
          disabled={busy}
          className="px-2 py-1 bg-[#00E5FF]/20 border border-[#00E5FF]/40 text-[10px] uppercase text-[#00E5FF] hover:bg-[#00E5FF]/30 font-bold"
        >
          Mark Replied
        </button>
      )}
      {currentStatus !== "closed" && (
        <button
          onClick={() => handleUpdate("closed")}
          disabled={busy}
          className="px-2 py-1 bg-[#141414] border border-[#2A2A2A] text-[10px] uppercase text-[#F5F3EF]/60 hover:text-white"
        >
          Close
        </button>
      )}
    </div>
  );
}
