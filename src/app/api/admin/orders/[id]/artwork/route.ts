import { NextResponse } from "next/server";
import { getArtworkAsset, listArtworkForOrder } from "@/lib/db/artwork";
import { getOrderWithRelations } from "@/lib/db/orders";
import { writeAudit } from "@/lib/db/audit";
import { artworkTitle } from "@/lib/artwork";
import { createSignedUrl } from "@/lib/storage";
import { adminRoute } from "@/lib/api/admin";
import { notFound } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string; assetId?: string }> };

/**
 * GET /api/admin/orders/:id/artwork[?asset=<uuid>]
 * Redirects to a short-lived signed URL of the ORIGINAL upload in the private bucket, forcing a
 * download with a friendly filename. Nothing here is publicly reachable.
 */
export const GET = adminRoute<Ctx>(async (req, ctx, authed, ipHash) => {
  const { id } = await ctx.params;
  const order = await getOrderWithRelations(id);
  if (!order) throw notFound("Order not found");

  // `?asset=` is a SELECTOR, not a lookup key: it must name artwork that belongs to THIS order.
  // It used to load the row by id alone, so an admin (or anyone who got hold of an admin session)
  // could pass another customer's asset id and download their print file through this order.
  const assetId = new URL(req.url).searchParams.get("asset");
  const owned = await listArtworkForOrder(order.id);
  const attached = order.items.map((i) => i.artwork_asset_id).filter((v): v is string => Boolean(v));
  const candidates = [...owned, ...(await Promise.all(attached.map((id) => getArtworkAsset(id)))).filter((row): row is NonNullable<typeof row> => Boolean(row))];
  const asset = assetId ? candidates.find((row) => row.id === assetId) ?? null : candidates[0] ?? null;
  if (assetId && !asset) throw notFound("That artwork is not attached to this order");
  if (!asset) throw notFound("This order has no artwork on file");

  const filename = `${order.order_number}-${artworkTitle(asset).replace(/[^\w.-]+/g, "_").slice(0, 60)}.${asset.storage_path.split(".").pop() ?? "bin"}`;
  const signed = await createSignedUrl(asset.storage_bucket, asset.storage_path);
  const url = new URL(signed);
  url.searchParams.set("download", filename);

  await writeAudit({ actor: authed.admin, action: "order.artwork.download", entityType: "order", entityId: order.id, entityLabel: order.order_number, after: { asset_id: asset.id }, ipHash });

  return NextResponse.redirect(url.toString(), { status: 302 });
});
