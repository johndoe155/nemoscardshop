import type { InventoryItemRow } from "@/lib/db/database.types";
import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { listInventory } from "@/lib/db/inventory";
import { InventoryManager } from "./InventoryManager";

export default async function AdminInventoryPage() {
  const { admin } = await requireAdminPage();

  let items: InventoryItemRow[] = [];
  let dbError: string | null = null;
  try {
    items = await listInventory();
  } catch (err) {
    dbError = (err as Error).message;
    console.error("[admin-inventory] DB error:", err);
  }

  return (
    <div className="space-y-8">
      <div>
        <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] uppercase mb-1">
          MATERIALS &amp; BLANKS
        </div>
        <h1 className="font-display font-black text-[28px] uppercase tracking-tight">
          Physical Inventory &amp; Stock
        </h1>
      </div>

      {dbError ? (
        <div className="p-4 border border-[#FF4D00]/40 bg-[#FF4D00]/5 font-mono text-[11px] text-[#FF4D00]">
          Couldn’t load inventory: {dbError}
        </div>
      ) : (
        <InventoryManager initialItems={items} canManage={admin.role === "owner"} />
      )}
    </div>
  );
}
