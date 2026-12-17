import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { getClaimValues, listMediaOverrideRows, type MediaOverrideRow } from "@/lib/db/siteContent";
import { defaultClaimValues } from "@/lib/site/registry";
import { ContentManager } from "./ContentManager";

export const dynamic = "force-dynamic";

export default async function AdminContentPage() {
  await requireAdminPage();

  let claims = defaultClaimValues();
  let overrides: MediaOverrideRow[] = [];
  let dbError: string | null = null;
  try {
    [claims, overrides] = await Promise.all([getClaimValues(), listMediaOverrideRows()]);
  } catch (err) {
    console.error("[admin-content] DB error:", err);
    dbError = "Couldn’t reach the database. The form below shows the built-in launch values. Changes will fail until the connection is back.";
  }

  return (
    <div className="space-y-8 max-w-[1100px]">
      <div>
        <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">
          SITE CONTENT
        </div>
        <h1 className="font-display font-black text-[28px] uppercase tracking-tight">
          Images &amp; Claims
        </h1>
        <p className="mt-2 max-w-[640px] font-body text-[13px] leading-relaxed text-[#F5F3EF]/60">
          Everything the public site renders, editable here. Nothing changes until you save or upload;
          the built-in images and numbers stay live until then, and “Revert” / “Reset” puts them back any time.
        </p>
      </div>

      {dbError ? (
        <div className="p-4 border border-[#FF4D00]/50 bg-[#FF4D00]/10 font-mono text-[11px] text-[#FF4D00]">
          {dbError}
        </div>
      ) : null}

      <ContentManager initialClaims={claims} initialOverrides={overrides} />
    </div>
  );
}
