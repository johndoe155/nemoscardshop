import { listClaimRows, listMediaOverrideRows, getClaimValues } from "@/lib/db/siteContent";
import { SITE_CLAIMS, SITE_MEDIA_GROUPS, SITE_MEDIA_SLOTS } from "@/lib/site/registry";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { ok } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/site-content — everything the /admin/content screen needs in one round trip:
 * the merged claim values (defaults included), the raw claim rows (for "last changed by/when"),
 * the active media overrides and the ordered slot registry. Registries are client-safe and are
 * also imported directly by the page; returning them here keeps the API self-describing.
 */
export const GET = adminRoute(async () => {
  await requireOwnerApi();
  const [claims, claimRows, mediaOverrides] = await Promise.all([getClaimValues(), listClaimRows(), listMediaOverrideRows()]);
  return ok({
    claims,
    claimRows,
    mediaOverrides,
    registry: {
      claims: SITE_CLAIMS,
      mediaSlots: SITE_MEDIA_SLOTS,
      mediaGroups: SITE_MEDIA_GROUPS,
    },
  });
});
