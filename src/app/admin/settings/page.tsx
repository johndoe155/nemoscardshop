import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { totpEncryptionReady } from "@/lib/auth/totp";
import { getSettings, type ShopSettings } from "@/lib/db/settings";
import { SettingsForm } from "./SettingsForm";
import { TwoFactorPanel } from "./TwoFactorPanel";
import { AdminsPanel } from "./AdminsPanel";
import { DataRequestsPanel } from "./DataRequestsPanel";

export default async function AdminSettingsPage() {
  const { admin } = await requireAdminPage();
  const isOwner = admin.role === "owner";

  let settings: ShopSettings | undefined;
  let loadError: string | null = null;
  try {
    settings = await getSettings();
  } catch (err) {
    loadError = (err as Error).message;
    console.error("[admin-settings] DB error:", err);
  }

  return (
    <div className="space-y-8 max-w-[800px]">
      <div>
        <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">
          CONFIGURATION
        </div>
        <h1 className="font-display font-black text-[28px] uppercase tracking-tight">
          System &amp; Store Settings
        </h1>
      </div>

      <SettingsForm initialSettings={settings} loadError={loadError} />
      <TwoFactorPanel enabled={admin.totp_enabled} encryptionReady={totpEncryptionReady()} />
      <AdminsPanel viewerId={admin.id} />
      {isOwner ? <DataRequestsPanel /> : null}
    </div>
  );
}
