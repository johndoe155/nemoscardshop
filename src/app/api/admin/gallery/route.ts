import { createGalleryItem, galleryMediaUrl, galleryPosterUrl, listGalleryItems } from "@/lib/db/gallery";
import { writeAudit } from "@/lib/db/audit";
import { objectExists, GALLERY_BUCKET } from "@/lib/storage";
import { markSignedUploadRegistered } from "@/lib/db/signedUploads";
import { revalidatePath } from "next/cache";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { badRequest, created, ok, parse, readJson } from "@/lib/api/http";
import { galleryItemSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/admin/gallery — every item, published or not, with resolved media URLs. */
export const GET = adminRoute(async () => {
  const rows = await listGalleryItems(true);
  return ok({
    items: rows.map((r) => ({ ...r, media_url: galleryMediaUrl(r), poster_url: galleryPosterUrl(r) })),
  });
});

/**
 * POST /api/admin/gallery — publish a finished-card photo/video. `storagePath` must reference an
 * object that already exists in the public gallery bucket (uploaded via the signed-URL flow), so
 * a stray path can never be published.
 */
export const POST = adminRoute(async (req, _ctx, authed, ipHash) => {
  await requireOwnerApi();
  const body = parse(galleryItemSchema, await readJson(req));

  // The media object must exist in OUR bucket — otherwise a stray/typo path publishes an item whose
  // card is a broken image on the live site.
  const exists = await objectExists(GALLERY_BUCKET(), body.storagePath);
  if (!exists) throw badRequest("That file hasn't finished uploading yet. Try again in a moment", { storagePath: "File not found in storage" });

  // A video without a poster renders as a black rectangle until it plays, and on a slow connection
  // the gallery looks broken. Require the poster frame the uploader is meant to produce.
  if (body.mediaKind === "video") {
    if (!body.posterPath) throw badRequest("Add a poster frame for this video", { posterPath: "A still is required for video items" });
    const posterExists = await objectExists(GALLERY_BUCKET(), body.posterPath);
    if (!posterExists) throw badRequest("The poster frame hasn't finished uploading yet", { posterPath: "File not found in storage" });
  }

  const row = await createGalleryItem({
    title: body.title,
    collection: body.collection,
    finish: body.finish,
    subFinish: body.finish === "base" && body.subFinish ? body.subFinish : null,
    type: body.type,
    mediaKind: body.mediaKind,
    storagePath: body.storagePath,
    posterPath: body.posterPath || null,
    quote: body.quote || null,
    commissioner: body.commissioner || null,
    priceLabel: body.priceLabel || null,
    year: body.year,
    published: body.published,
    sortOrder: body.sortOrder,
  });
  await markSignedUploadRegistered(GALLERY_BUCKET(), body.storagePath).catch(() => undefined);
  if (body.posterPath) await markSignedUploadRegistered(GALLERY_BUCKET(), body.posterPath).catch(() => undefined);
  await writeAudit({ actor: authed.admin, action: "gallery.create", entityType: "gallery_item", entityId: row.id, entityLabel: row.title, after: { published: row.published, storage_path: row.storage_path, sort_order: row.sort_order }, ipHash });
  // The home page is ISR (revalidate = 60) but a freshly published item should appear immediately.
  revalidatePath("/");
  return created({ ok: true, item: { ...row, media_url: galleryMediaUrl(row), poster_url: galleryPosterUrl(row) } });
});
