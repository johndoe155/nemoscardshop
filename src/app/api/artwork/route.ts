import { z } from "zod";
import { assertRateLimit } from "@/lib/rateLimit";
import { storeNftArtwork, storeUploadedArtwork } from "@/lib/artwork";
import { ApiError, badRequest, created, getClientIp, parse, readJson, route, serviceUnavailable } from "@/lib/api/http";
import { NFT_CHAIN_IDS } from "@/lib/nft/chains";
import { PENDING_UPLOAD_PATH_PATTERN } from "@/lib/artworkPolicy";
import { verifyTurnstile } from "@/lib/turnstile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/artwork — copies the chosen artwork into PRIVATE permanent storage and returns an
 * `artworkId` the checkout references. Two request shapes (JSON only):
 *
 *   • `{ kind: "upload", path, filename? }` — registers an image the browser already pushed to
 *     the private bucket through the signed-upload flow (/api/artwork/upload-url). The server
 *     re-verifies existence, re-sniffs the magic bytes and measures the pixel dimensions; the
 *     client is never the authority on what gets printed.
 *   • `{ kind: "nft", chain, contract, tokenId }` — the token metadata is re-read server-side
 *     (validation, EIP-55 checksum, chain allowlist) and the media is downloaded here; nothing
 *     the browser sent about the token is trusted.
 *
 * Turnstile: this endpoint is the one that copies customer/NFT media into private storage and
 * creates `artwork_assets` rows, and it used to be protected by an IP rate limit alone — a limit
 * that is skipped entirely off Vercel (F-17). Every other public write (upload-url, contact,
 * partnership, newsletter, waitlist, checkout, magic link) verifies a token; this one now does too.
 * The token is single-use, so it is a SECOND token: the first one was spent on /api/artwork/upload-url.
 *
 * Failures are loud: a 4xx with a human message and NO stored preview — never a placeholder.
 */
const bodySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("upload"),
    path: z.string().regex(PENDING_UPLOAD_PATH_PATTERN, "That upload reference looks off. Attach the file again."),
    filename: z.string().max(200).optional().nullable(),
    /** Cloudflare Turnstile token — required before anything is copied or registered. */
    turnstileToken: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("nft"),
    chain: z.enum(NFT_CHAIN_IDS),
    // Structural check only here; format + EIP-55 checksum happen in the lookup itself.
    contract: z.string().min(3).max(64),
    tokenId: z.string().min(1).max(80),
    turnstileToken: z.string().min(1).optional(),
  }),
]);

export const POST = route(async (req) => {
  const ip = getClientIp(req);
  await assertRateLimit("artwork", ip);

  const body = parse(bodySchema, await readJson(req));

  const turnstile = await verifyTurnstile(body.turnstileToken, ip);
  if (!turnstile.ok) {
    if (turnstile.reason === "not_configured") throw serviceUnavailable("Artwork uploads are not available right now");
    if (turnstile.reason === "unreachable") throw new ApiError(503, "Spam check is unavailable, please try again", "turnstile_unreachable");
    throw badRequest("Please complete the spam check before we save your artwork", { turnstile: "Complete the spam check" });
  }

  if (body.kind === "upload") {
    const stored = await storeUploadedArtwork({ path: body.path, filename: body.filename ?? null });
    return created({
      artworkId: stored.row.id,
      previewUrl: stored.previewUrl,
      sourceKind: "upload",
      name: stored.row.original_filename ?? "Custom artwork",
      collection: "Custom Upload",
      tokenId: "CUSTOM",
      contract: null,
      chain: null,
      sizeBytes: stored.row.size_bytes,
      width: stored.width,
      height: stored.height,
      lowResolution: stored.lowResolution,
    });
  }

  const stored = await storeNftArtwork({ chain: body.chain, contract: body.contract, tokenId: body.tokenId });
  return created({
    artworkId: stored.row.id,
    previewUrl: stored.previewUrl,
    sourceKind: "nft",
    name: stored.row.nft_name ?? `Token #${body.tokenId}`,
    collection: stored.row.nft_collection ?? "Unknown collection",
    tokenId: stored.row.nft_token_id,
    contract: stored.row.nft_contract,
    chain: stored.chain,
    lookedUpAt: stored.lookedUpAt,
    sizeBytes: stored.row.size_bytes,
    width: stored.width,
    height: stored.height,
    lowResolution: stored.lowResolution,
  });
});
