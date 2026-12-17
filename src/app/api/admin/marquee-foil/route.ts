import { revalidatePath } from "next/cache";
import { clearMarqueeFoils, setMarqueeFoils } from "@/lib/db/marqueeFoil";
import { writeAudit } from "@/lib/db/audit";
import { isMarqueeCardId, launchFoilOf } from "@/lib/gallery/marquee";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { badRequest, ok, parse, readJson } from "@/lib/api/http";
import { marqueeFoilSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PATCH /api/admin/marquee-foil — set the foil type tag of one or many marquee images.
 *
 * The marquee shows the launch cards from `src/data/gallery.ts`. An edit is stored only when it
 * differs from the launch foil: choosing a card's own launch foil (or `finish: null`) removes its
 * override, so the table never holds redundant rows and "Reset" is just "pick the original".
 */
export const PATCH = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const body = parse(marqueeFoilSchema, await readJson(req));
  const ids = [...new Set(body.ids)];
  const unknown = ids.filter((id) => !isMarqueeCardId(id));
  if (unknown.length > 0) {
    throw badRequest("Some of those images aren't in the marquee. Reload the page", { ids: `Unknown: ${unknown.slice(0, 5).join(", ")}` });
  }

  const toSet = body.finish ? ids.filter((id) => launchFoilOf(id) !== body.finish) : [];
  const toClear = ids.filter((id) => !toSet.includes(id));
  if (body.finish && toSet.length > 0) await setMarqueeFoils(toSet, body.finish, authed.admin.id);
  if (toClear.length > 0) await clearMarqueeFoils(toClear);

  await writeAudit({
    actor: authed.admin,
    action: body.finish ? "marquee.foil_set" : "marquee.foil_reset",
    entityType: "marquee_card",
    entityId: ids.length === 1 ? ids[0] : "bulk",
    entityLabel: `${ids.length} marquee image${ids.length === 1 ? "" : "s"}`,
    after: { finish: body.finish, ids: ids.slice(0, 50) },
    ipHash,
  });
  // The marquee is part of the ISR home page: show the change immediately.
  revalidatePath("/");

  return ok({
    ok: true,
    cards: ids.map((id) => {
      const launch = launchFoilOf(id)!;
      const finish = body.finish ?? launch;
      return { id, finish, overridden: finish !== launch };
    }),
  });
});
