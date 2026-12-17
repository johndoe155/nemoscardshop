import { getSettingsForCopy } from "@/lib/db/settings";
import { json, route } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public shop settings: production-time ranges, support address, partnership response promise. */
export const GET = route(async () => {
  const s = await getSettingsForCopy();
  return json({
    productionDaysMin: s.productionDaysMin,
    productionDaysMax: s.productionDaysMax,
    partnershipResponseHours: s.partnershipResponseHours,
    supportEmail: s.supportEmail,
  });
});
