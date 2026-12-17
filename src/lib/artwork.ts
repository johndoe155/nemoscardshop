import "server-only";
import { createArtworkAsset, getArtworkAsset, reserveArtworkForSession, type CreateArtworkInput } from "@/lib/db/artwork";
import type { ArtworkRow, ArtworkSnapshot } from "@/lib/db/database.types";
import { ARTWORK_BUCKET, createSignedUrl, objectPath, putObject, downloadObject, objectExists, removeObjectQuietly } from "@/lib/storage";
import { MAX_ARTWORK_BYTES, contentTypeForExt, detectImageType, fetchImageBytes, UnsafeImageError, type FetchedImage } from "@/lib/safeFetch";
import { lookupNft, resolveMediaUri, NftLookupError, type NftLookup } from "@/lib/nft/alchemy";
import { imageDimensions } from "@/lib/imageDimensions";
import { markSignedUploadRegistered } from "@/lib/db/signedUploads";
import {
  MAX_UPLOAD_BYTES,
  MAX_IMAGE_DIMENSION,
  PENDING_UPLOAD_PATH_PATTERN,
  meetsHardPrintFloor,
  belowSoftPrintTarget,
  printFloorMessage,
  ALLOWED_IMAGE_EXTENSIONS,
  type ImageDimensions,
} from "@/lib/artworkPolicy";
import { ApiError, badRequest } from "@/lib/api/http";
import { holdMinutes } from "@/lib/checkoutWindow";

/**
 * Customer artwork lifecycle:
 *   1. `POST /api/artwork/upload-url` mints a signed upload URL; the browser pushes the file
 *      straight into the PRIVATE `customer-artwork` bucket (nothing user-sized streams through
 *      the serverless function).
 *   2. `POST /api/artwork` — kind `upload` verifies + registers the object that landed in the
 *      bucket (bytes re-sniffed, pixel dimensions measured, print floor enforced); kind `nft`
 *      re-reads the token metadata server-side and downloads the media itself. Either way,
 *      what checkout prints is what we stored — never a third-party URL.
 *   3. Checkout references the asset by id; the server resolves it (never trusts a client path).
 *   4. The paid-order RPC attaches the asset to the order (`status = attached`) so nothing
 *      customer-specific ever depends on a third-party URL staying alive.
 */

export interface StoredArtwork {
  row: ArtworkRow;
  previewUrl: string;
  width: number | null;
  height: number | null;
  /** True when the art prints but is below the comfort target — surface a soft warning. */
  lowResolution: boolean;
}

export interface NftStoredArtwork extends StoredArtwork {
  chain: string;
  lookedUpAt: string;
}

async function persist(
  bytes: Uint8Array,
  image: FetchedImage,
  input: Omit<CreateArtworkInput, "storageBucket" | "storagePath" | "sizeBytes" | "contentType">,
  dimensions: ImageDimensions | null
): Promise<ArtworkRow> {
  const bucket = ARTWORK_BUCKET();
  const path = objectPath("artwork", image.ext);
  await putObject(bucket, path, bytes, image.contentType);
  return createArtworkAsset({
    ...input,
    storageBucket: bucket,
    storagePath: path,
    contentType: image.contentType,
    sizeBytes: bytes.byteLength,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
  });
}

/**
 * Measures the image AND enforces the dimension ceiling.
 *
 * `MAX_IMAGE_DIMENSION` was declared but never applied, so a 20,000 px wide PNG (a decompression
 * bomb, or just a file no print pipeline can handle) was accepted. Dimensions above the ceiling are
 * a hard rejection; non-positive / unparseable dimensions return null and the caller rejects.
 */
function measure(bytes: Uint8Array, ext: "png" | "jpg" | "webp" | "gif" | "avif"): ImageDimensions | null {
  const dims = imageDimensions(bytes, ext);
  if (!dims) return null;
  if (dims.width <= 0 || dims.height <= 0) return null;
  if (dims.width > MAX_IMAGE_DIMENSION || dims.height > MAX_IMAGE_DIMENSION) {
    throw badRequest(
      `That image is ${dims.width}×${dims.height}px, which is past our ${MAX_IMAGE_DIMENSION}px per-side limit. Export it at a sane print size and try again.`
    );
  }
  return dims;
}

/** nft → ApiError with the lookup's own status/message (404 not-found stays a 404). */
function asApiError(err: unknown): never {
  if (err instanceof NftLookupError) throw new ApiError(err.status, err.message, err.code);
  throw err;
}

function extFromPath(path: string): "png" | "jpg" | "webp" | "gif" | "avif" | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return (ALLOWED_IMAGE_EXTENSIONS as Set<string>).has(ext) ? (ext as "png" | "jpg" | "webp" | "gif" | "avif") : null;
}

/** Resolve the token's media bytes server-side: Alchemy CDN first, then the published URI (gateway for ipfs://), then inline data: URIs. */
async function resolveNftImageBytes(lookup: NftLookup): Promise<FetchedImage> {
  const candidates: string[] = [];
  if (lookup.cachedImageUrl && /^https:\/\//i.test(lookup.cachedImageUrl)) candidates.push(lookup.cachedImageUrl);
  const viaGateway = resolveMediaUri(lookup.originalImageUrl);
  if (viaGateway && /^https:\/\//i.test(viaGateway) && !candidates.includes(viaGateway)) candidates.push(viaGateway);

  let lastError: Error | null = null;
  for (const url of candidates) {
    try {
      return await fetchImageBytes(url);
    } catch (err) {
      lastError = err as Error;
      console.warn(`[artwork] NFT media fetch failed for ${url.slice(0, 120)}:`, (err as Error).message);
    }
  }

  if (lookup.originalImageUrl?.startsWith("data:")) {
    const inline = decodeDataUri(lookup.originalImageUrl);
    if (inline) return inline;
  }

  const detail = lastError instanceof UnsafeImageError ? ` ${lastError.message}.` : "";
  throw badRequest(`We couldn’t read that token’s artwork.${detail} Try a different token, or save the image and upload it directly.`);
}

/** data:image/<type>;base64,<payload> — fully-on-chain art. Size-capped, sniffed, type-checked. */
function decodeDataUri(uri: string): FetchedImage | null {
  const match = uri.match(/^data:(image\/(?:png|jpe?g|webp|gif|avif));base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (!match) return null;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(Buffer.from(match[2], "base64"));
  } catch {
    return null;
  }
  if (bytes.byteLength === 0) throw badRequest("That token’s embedded artwork decodes to an empty file.");
  if (bytes.byteLength > MAX_ARTWORK_BYTES) throw badRequest("That token’s embedded artwork is larger than 10 MB.");
  const declared = match[1].toLowerCase().replace("image/jpg", "image/jpeg");
  const ext = detectImageType(bytes, declared);
  return { bytes, contentType: contentTypeForExt(ext), ext };
}

/**
 * Register an image that already landed in the private bucket through the signed-upload flow.
 * The server re-verifies existence, bytes and measured print resolution — the client is never
 * the authority on what gets printed. Failures delete the orphaned object.
 */
export async function storeUploadedArtwork(input: { path: string; filename: string | null }): Promise<StoredArtwork> {
  if (!PENDING_UPLOAD_PATH_PATTERN.test(input.path)) {
    throw badRequest("That upload reference looks off. Attach the file again.");
  }
  const bucket = ARTWORK_BUCKET();
  const pathExt = extFromPath(input.path);
  if (!pathExt) throw badRequest("That upload reference looks off. Attach the file again.");

  const exists = await objectExists(bucket, input.path).catch(() => false);
  if (!exists) {
    throw badRequest("That upload never made it to the vault. Attach the file again; it goes straight to storage.");
  }

  let bytes: Uint8Array;
  try {
    bytes = await downloadObject(bucket, input.path);
  } catch (err) {
    console.error("[artwork] download failed", err);
    throw badRequest("We couldn’t read the uploaded file from the vault. Try attaching it again.");
  }
  if (bytes.byteLength === 0) {
    await removeObjectQuietly(bucket, input.path);
    throw badRequest("The uploaded file is empty.");
  }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    await removeObjectQuietly(bucket, input.path);
    throw badRequest("Image is larger than 10 MB. Shrink it a little and try again.");
  }

  let ext: "png" | "jpg" | "webp" | "gif" | "avif";
  try {
    ext = detectImageType(bytes, contentTypeForExt(pathExt));
  } catch (err) {
    await removeObjectQuietly(bucket, input.path);
    if (err instanceof UnsafeImageError) throw badRequest(err.message);
    throw err;
  }

  const dimensions = measure(bytes, ext);
  if (!dimensions) {
    await removeObjectQuietly(bucket, input.path);
    throw badRequest("We couldn’t read the pixel dimensions of that image. It may be corrupt or an unsupported encode. Re-export it and try again.");
  }
  if (!meetsHardPrintFloor(dimensions)) {
    await removeObjectQuietly(bucket, input.path);
    throw badRequest(printFloorMessage(dimensions));
  }

  const contentType = contentTypeForExt(ext);
  const row = await createArtworkAsset({
    storageBucket: bucket,
    storagePath: input.path,
    originalFilename: input.filename?.slice(0, 200) || null,
    contentType,
    sizeBytes: bytes.byteLength,
    width: dimensions.width,
    height: dimensions.height,
    sourceKind: "upload",
    sourceUrl: null,
    nft: null,
  });
  // Best effort: the orphan sweep re-checks `artwork_assets` before deleting anything, so a ledger
  // write that fails here must not fail a customer's upload after the asset row is already saved.
  await markSignedUploadRegistered(bucket, input.path).catch((err: unknown) => {
    console.warn(`[artwork] could not mark signed upload ${bucket}/${input.path} as registered`, err);
  });
  return { row, previewUrl: await artworkPreviewUrl(row), width: dimensions.width, height: dimensions.height, lowResolution: belowSoftPrintTarget(dimensions) };
}

/**
 * Server-side copy of an NFT's media. The lookup is re-done here (fresh metadata, our key, our
 * validation) rather than trusting anything the browser passed along — the bytes we store are
 * the bytes checkout prints.
 */
export async function storeNftArtwork(input: { chain: string; contract: string; tokenId: string }): Promise<NftStoredArtwork> {
  const lookup = await lookupNft({ chain: input.chain, contract: input.contract, tokenId: input.tokenId }).catch(asApiError);

  const image = await resolveNftImageBytes(lookup);
  const dimensions = measure(image.bytes, image.ext);
  // Uploads require a measurable image (the print floor depends on it). The NFT path used to accept
  // an unmeasurable file — a token whose media is an animated WEBP, an APNG, a sprite sheet or a
  // format we cannot parse — which then reached production with no resolution check at all. Same
  // rule for both paths now: unmeasurable means we cannot promise the print, so we say so.
  if (!dimensions) {
    throw badRequest(
      "We couldn’t read the pixel dimensions of that token’s artwork (it may be animated or unusually encoded). Save the still image and upload it directly, and we’ll check it in seconds."
    );
  }
  if (!meetsHardPrintFloor(dimensions)) {
    throw badRequest(printFloorMessage(dimensions));
  }

  const row = await persist(image.bytes, image, {
    sourceKind: "nft",
    originalFilename: null,
    sourceUrl: lookup.originalImageUrl?.slice(0, 1000) ?? null,
    nft: {
      chain: lookup.chain,
      contract: lookup.contract,
      tokenId: lookup.tokenId,
      collection: lookup.collection,
      name: lookup.name,
      metadata: lookup.metadata,
      lookupAt: lookup.lookedUpAt,
    },
  }, dimensions);
  return {
    row,
    previewUrl: await artworkPreviewUrl(row),
    width: dimensions.width,
    height: dimensions.height,
    lowResolution: belowSoftPrintTarget(dimensions),
    chain: lookup.chain,
    lookedUpAt: lookup.lookedUpAt,
  };
}

/**
 * Resolve an artwork id from the checkout payload → full-resolution asset + snapshot, and CLAIM it
 * for this checkout session so it cannot feed two orders.
 *
 * `sessionKey` is the checkout attempt's idempotency key (stable across a retry of the same
 * attempt, different for a new attempt), which makes the claim safe to repeat.
 *
 * The claim itself is the single conditional UPDATE in `reserve_artwork_for_session`; it decides
 * "free / held elsewhere / attached" and applies the hold's expiry atomically, so there is no
 * read-then-decide race left in JavaScript. The hold is sized to outlive the Stripe session by the
 * usual buffer (`holdMinutes()`), which is what lets a customer pay in the last minute of their
 * session without the artwork having gone back into the pool.
 */
export async function resolveArtworkForCheckout(
  artworkId: string,
  options: { sessionKey?: string; holdMinutes?: number } = {}
): Promise<{ row: ArtworkRow; snapshot: ArtworkSnapshot }> {
  if (options.sessionKey) {
    const claim = await reserveArtworkForSession(artworkId, options.sessionKey, options.holdMinutes ?? holdMinutes());
    if (!claim.ok) {
      throw badRequest(
        claim.reason === "missing"
          ? "That artwork reference has expired. Please go back to step 1 and re-select it"
          : "That artwork is already part of another checkout. Pick a different one in step 1, or finish the order you already started."
      );
    }
  }

  const row = await getArtworkAsset(artworkId);
  if (!row) throw badRequest("That artwork reference has expired. Please go back to step 1 and re-select it");
  // Without a session key nothing was claimed, so an asset already used by an order is refused here.
  if (!options.sessionKey && row.status === "attached" && row.order_id) {
    throw badRequest("That artwork is already part of another checkout. Pick a different one in step 1, or finish the order you already started.");
  }

  return { row, snapshot: toSnapshot(row) };
}

export function toSnapshot(row: ArtworkRow): ArtworkSnapshot {
  return {
    id: row.id,
    name: row.nft_name ?? row.original_filename ?? "Custom artwork",
    collection: row.nft_collection ?? (row.source_kind === "upload" ? "Custom Upload" : null),
    tokenId: row.nft_token_id,
    contract: row.nft_contract,
    chain: row.nft_chain ?? null,
    lookedUpAt: row.nft_lookup_at ?? null,
    width: row.width ?? null,
    height: row.height ?? null,
    storageBucket: row.storage_bucket,
    storagePath: row.storage_path,
    sourceKind: row.source_kind,
  };
}

/** Short-lived signed URL so the browser can preview a private object. */
export async function artworkPreviewUrl(row: Pick<ArtworkRow, "storage_bucket" | "storage_path">, ttlSeconds = 600): Promise<string> {
  return createSignedUrl(row.storage_bucket, row.storage_path, ttlSeconds);
}

export function artworkTitle(row: ArtworkRow): string {
  if (row.source_kind === "nft") {
    const token = row.nft_token_id ? ` #${row.nft_token_id}` : "";
    return `${row.nft_collection ?? "NFT"}${token}`.trim();
  }
  return row.original_filename ? row.original_filename.replace(/\.[a-z0-9]+$/i, "") : "Custom artwork";
}

/** The print floor, measured on the server. Exported for routes that report it back to the UI. */
export { meetsHardPrintFloor, belowSoftPrintTarget };
