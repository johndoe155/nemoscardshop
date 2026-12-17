import { revalidatePath } from "next/cache";
import { deleteGalleryItem, galleryMediaUrl, galleryPosterUrl, getGalleryItem, updateGalleryItem } from "@/lib/db/gallery";
import { writeAudit } from "@/lib/db/audit";
import { GALLERY_BUCKET, objectExists } from "@/lib/storage";
import { markSignedUploadRegistered } from "@/lib/db/signedUploads";
import { queueStorageDeletion } from "@/lib/db/maintenance";
import { badRequest } from "@/lib/api/http";
import { adminRoute } from "@/lib/api/admin";
import { requireOwnerApi } from "@/lib/auth/guard";
import { notFound, ok, parse, readJson } from "@/lib/api/http";
import { galleryItemSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/admin/gallery/:id — edit metadata or publish/unpublish. DELETE removes the entry. */
export const PATCH = adminRoute<Ctx>(async (req, ctx, authed, ipHash) => {
  await requireOwnerApi();
  const { id } = await ctx.params;
  const body = parse(galleryItemSchema.partial(), await readJson(req));
  const before = await getGalleryItem(id);
  if (!before) throw notFound("Gallery item not found");

  /**
   * A swapped media path must exist in OUR bucket.
   *
   * PATCH accepted any string as `storagePath` without verification, so a typo (or a hand-crafted
   * request) pointed the live gallery card at a path that does not exist — the item kept
   * "publishing" fine and rendered as a broken tile.
   */
  if (body.storagePath !== undefined && body.storagePath !== before.storage_path) {
    if (!(await objectExists(GALLERY_BUCKET(), body.storagePath))) {
      throw badRequest("That file isn't in storage yet. Upload it again", { storagePath: "File not found in storage" });
    }
  }
  if (body.posterPath !== undefined && body.posterPath && body.posterPath !== before.poster_path) {
    if (!(await objectExists(GALLERY_BUCKET(), body.posterPath))) {
      throw badRequest("That poster frame isn't in storage yet", { posterPath: "File not found in storage" });
    }
  }

  // Same rule as create: a video with no poster frame renders as a black tile until it plays.
  const nextMediaKind = body.mediaKind ?? before.media_kind;
  const nextPoster = body.posterPath !== undefined ? body.posterPath || null : before.poster_path;
  if (nextMediaKind === "video" && !nextPoster) {
    throw badRequest("Add a poster frame for this video", { posterPath: "A still is required for video items" });
  }

  const updated = await updateGalleryItem(id, {
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.collection !== undefined ? { collection: body.collection } : {}),
    ...(body.finish !== undefined ? { finish: body.finish } : {}),
    // A sub-finish (plain / silver / gold) only exists on Base: moving an item to another foil clears it.
    ...(body.subFinish !== undefined
      ? { subFinish: (body.finish ?? before.finish) === "base" && body.subFinish ? body.subFinish : null }
      : body.finish !== undefined && body.finish !== "base" && before.sub_finish !== null
        ? { subFinish: null }
        : {}),
    ...(body.type !== undefined ? { type: body.type } : {}),
    ...(body.mediaKind !== undefined ? { mediaKind: body.mediaKind } : {}),
    ...(body.storagePath !== undefined ? { storagePath: body.storagePath } : {}),
    ...(body.posterPath !== undefined ? { posterPath: body.posterPath || null } : {}),
    ...(body.quote !== undefined ? { quote: body.quote || null } : {}),
    ...(body.commissioner !== undefined ? { commissioner: body.commissioner || null } : {}),
    ...(body.priceLabel !== undefined ? { priceLabel: body.priceLabel || null } : {}),
    ...(body.year !== undefined ? { year: body.year } : {}),
    ...(body.published !== undefined ? { published: body.published } : {}),
    ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
  });
  // A swapped media file is a freshly signed upload; register it so the orphan sweep does not later
  // delete the object this item now points at.
  if (body.storagePath !== undefined && body.storagePath !== before.storage_path) {
    await markSignedUploadRegistered(GALLERY_BUCKET(), body.storagePath).catch(() => undefined);
  }
  if (body.posterPath !== undefined && body.posterPath && body.posterPath !== before.poster_path) {
    await markSignedUploadRegistered(GALLERY_BUCKET(), body.posterPath).catch(() => undefined);
  }
  await writeAudit({
    actor: authed.admin,
    action: body.published === false ? "gallery.unpublish" : body.published === true ? "gallery.publish" : "gallery.update",
    entityType: "gallery_item",
    entityId: id,
    entityLabel: updated.title,
    before: { published: before.published, title: before.title, sort_order: before.sort_order },
    after: { published: updated.published, title: updated.title, sort_order: updated.sort_order },
    ipHash,
  });
  revalidatePath("/");
  return ok({ ok: true, item: { ...updated, media_url: galleryMediaUrl(updated), poster_url: galleryPosterUrl(updated) } });
});

export const DELETE = adminRoute<Ctx>(async (_req, ctx, authed, ipHash) => {
  await requireOwnerApi();
  const { id } = await ctx.params;
  const before = await getGalleryItem(id);
  if (!before) throw notFound("Gallery item not found");

  /**
   * Deleting the ROW used to orphan the object: the media stayed in the public bucket for ever,
   * still served at its URL, still taking space, and impossible to find again. Deletion now queues
   * the object (and its poster) for the retryable storage-deletion job BEFORE removing the row, so
   * a Storage hiccup can't lose the reference.
   */
  const bucket = before.storage_bucket ?? GALLERY_BUCKET();
  if (before.storage_path) await queueStorageDeletion({ bucket, path: before.storage_path, reason: "gallery_delete" });
  if (before.poster_path) await queueStorageDeletion({ bucket, path: before.poster_path, reason: "gallery_delete" });

  await deleteGalleryItem(id);
  await writeAudit({
    actor: authed.admin,
    action: "gallery.delete",
    entityType: "gallery_item",
    entityId: id,
    entityLabel: before.title,
    before: { storage_path: before.storage_path, poster_path: before.poster_path },
    ipHash,
  });
  revalidatePath("/");
  return ok({ ok: true, storageQueued: Boolean(before.storage_path) });
});
