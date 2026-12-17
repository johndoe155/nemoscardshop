import { z } from "zod";
import { assertRateLimit } from "@/lib/rateLimit";
import { lookupNft, NftLookupError } from "@/lib/nft/alchemy";
import { ApiError, getClientIp, ok, parse, readJson, route } from "@/lib/api/http";
import { NFT_CHAIN_IDS } from "@/lib/nft/chains";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const schema = z.object({
  chain: z.enum(NFT_CHAIN_IDS),
  contract: z.string().min(3).max(64),
  tokenId: z.string().min(1).max(80),
});

/**
 * POST /api/nft/lookup — read-only token metadata for the Forge preview.
 *
 * Returns name, collection and the best displayable media URL. This proves NOTHING about
 * ownership (no wallet is connected); ownership is verified by hand during order production.
 * Any failure — bad address, unknown token, rate limit, outage — is a 4xx/5xx with a clear
 * message and NO fallback image. The Forge shows the error and no preview.
 */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  await assertRateLimit("artwork", ip);

  const body = parse(schema, await readJson(req));
  try {
    const lookup = await lookupNft(body);
    return ok({
      chain: lookup.chain,
      chainLabel: lookup.chainLabel,
      contract: lookup.contract,
      contractChecksum: lookup.contractChecksum,
      tokenId: lookup.tokenId,
      name: lookup.name,
      collection: lookup.collection,
      description: lookup.description,
      imageUrl: lookup.imageUrl,
      originalImageUrl: lookup.originalImageUrl,
      lookedUpAt: lookup.lookedUpAt,
    });
  } catch (err) {
    if (err instanceof NftLookupError) throw new ApiError(err.status, err.message, err.code);
    throw err;
  }
});
