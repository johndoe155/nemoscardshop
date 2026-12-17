import { getClaimValues, getMediaOverrideUrls } from "@/lib/db/siteContent";
import { defaultClaimValues } from "@/lib/site/registry";
import { json, route } from "@/lib/api/http";
import { setSiteMediaMap } from "@/lib/site/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/site-content — public, unauthenticated read of the admin-editable claims and media
 * overrides (see /admin/content). Claims come back fully merged over the built-in defaults, so a
 * fresh install returns exactly today's copy. On any database failure we serve the defaults rather
 * than 500 — the site renders exactly what it renders today and the error is logged.
 */
export const GET = route(async () => {
  try {
    const [claims, media] = await Promise.all([getClaimValues(), getMediaOverrideUrls()]);
    // The admin upload flow runs server-side; when this handler serves a request the same process
    // can render with these values if it ever needs to.
    setSiteMediaMap(media);
    return json(
      { claims, media },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" } }
    );
  } catch (err) {
    console.error("[site-content] falling back to defaults:", err);
    return json({ claims: defaultClaimValues(), media: {} });
  }
});
