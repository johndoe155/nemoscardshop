import "server-only";
import { env, requireKeys } from "@/lib/env";
import { nftChainById, type NftChainId } from "./chains";
import { validateContractAddress, validateTokenId, AddressValidationError } from "@/lib/crypto/evmAddress";

/**
 * Server-side, READ-ONLY NFT metadata lookup (Alchemy NFT API v3).
 *
 * What this is: a fetch of public token metadata (contract, token, name, collection, media).
 * What this is NOT: an ownership check — there is no wallet connected and no signature involved,
 * so this proves nothing about who holds the token. Ownership is reviewed by hand during order
 * production (see /admin/orders); the site copy says exactly that.
 *
 * Hard rules:
 *   • The Alchemy key lives server-side only and every lookup is validated before the network call.
 *   • Failures surface as a typed NftLookupError with an HTTP status — NEVER a placeholder image.
 *   • The full raw metadata is returned so the order can store a permanent record of what was seen.
 */

export class NftLookupError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code = "nft_lookup_failed") {
    super(message);
    this.name = "NftLookupError";
    this.status = status;
    this.code = code;
  }
}

export interface NftLookupInput {
  chain: string;
  contract: string;
  tokenId: string;
}

export interface NftLookup {
  chain: NftChainId;
  chainLabel: string;
  chainNamespace: string;
  /** Lowercased, storage-safe contract address. */
  contract: string;
  /** EIP-55 display form. */
  contractChecksum: string;
  /** Canonical decimal token id (leading zeros stripped). */
  tokenId: string;
  name: string;
  collection: string;
  description: string | null;
  /** Best browser-displayable media URL (Alchemy CDN when available, gateway for ipfs://). */
  imageUrl: string | null;
  /** Raw media URI exactly as the token published it (may be ipfs://, ar://, https://, data:). */
  originalImageUrl: string | null;
  /** Alchemy's own cached copy, when present. */
  cachedImageUrl: string | null;
  /** Full raw Alchemy response — stored with the order as the permanent record. */
  metadata: Record<string, unknown>;
  /** When the metadata was read (ISO 8601). */
  lookedUpAt: string;
}

const TIMEOUT_MS = 12_000;

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** ipfs://<cid>[/path] → gateway URL. ar://<id> → arweave.net URL. Anything else passes through. */
export function resolveMediaUri(uri: string | null): string | null {
  if (!uri) return null;
  const value = uri.trim();
  const ipfs = value.match(/^ipfs:\/\/(?:ipfs\/)?(.+)$/i);
  if (ipfs) {
    const gateway = (env().IPFS_GATEWAY?.trim() || "https://dweb.link/ipfs").replace(/\/+$/, "");
    return `${gateway}/${ipfs[1]}`;
  }
  const ar = value.match(/^ar:\/\/(.+)$/i);
  if (ar) return `https://arweave.net/${ar[1]}`;
  return value;
}

function pickDisplayImage(cached: string | null, original: string | null): string | null {
  if (cached && /^https:\/\//i.test(cached)) return cached;
  const resolved = resolveMediaUri(original);
  if (resolved && /^(https:|data:)/i.test(resolved)) return resolved;
  return cached && /^https:\/\//i.test(cached) ? cached : null;
}

export async function lookupNft(input: NftLookupInput): Promise<NftLookup> {
  const chain = nftChainById(input.chain);
  if (!chain) {
    throw new NftLookupError(400, "That chain isn’t supported at launch. Pick Ethereum, Base, Polygon, Arbitrum or Optimism.", "unsupported_chain");
  }

  let contract: ReturnType<typeof validateContractAddress>;
  let tokenId: string;
  try {
    contract = validateContractAddress(input.contract ?? "");
    tokenId = validateTokenId(input.tokenId ?? "");
  } catch (err) {
    if (err instanceof AddressValidationError) throw new NftLookupError(400, err.message, "invalid_input");
    throw err;
  }

  const { ALCHEMY_API_KEY } = requireKeys("Alchemy NFT API", "ALCHEMY_API_KEY");

  const url = `https://${chain.alchemyHost}.g.alchemy.com/nft/v3/${encodeURIComponent(ALCHEMY_API_KEY)}/getNFTMetadata?contractAddress=${encodeURIComponent(contract.normalized)}&tokenId=${encodeURIComponent(tokenId)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "GET",
      signal: controller.signal,
      headers: { accept: "application/json", "user-agent": "nemoscardshop-nft-lookup/1.0" },
      cache: "no-store",
    });
  } catch (err) {
    const aborted = (err as Error)?.name === "AbortError";
    console.error("[nft] alchemy request failed", err);
    throw new NftLookupError(502, aborted ? "The chain took too long to answer. Give it another shot in a moment." : "We couldn’t reach the chain right now. Check your connection and try again.", "upstream_unreachable");
  } finally {
    clearTimeout(timer);
  }

  const bodyText = await res.text().catch(() => "");
  let data: Record<string, unknown> | null = null;
  try {
    data = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const parsedMessage = data && typeof data === "object"
      ? asString((data as { error?: { message?: unknown } }).error?.message) ?? asString((data as { message?: unknown }).message)
      : null;
    const upstreamMessage: string = parsedMessage ?? "";
    console.error(`[nft] alchemy ${res.status} for ${chain.id} ${contract.normalized} #${tokenId}:`, upstreamMessage || bodyText.slice(0, 300));
    if (res.status === 404) {
      throw new NftLookupError(404, `We couldn’t find that token on ${chain.label}. Double-check the contract and token ID, and make sure the collection lives on ${chain.label}.`, "token_not_found");
    }
    if (res.status === 400) {
      if (/not found|does not exist|no such|invalid|could not|doesn't exist/i.test(upstreamMessage)) {
        throw new NftLookupError(404, `We couldn’t find that token on ${chain.label}. Double-check the contract and token ID, and make sure the collection lives on ${chain.label}.`, "token_not_found");
      }
      throw new NftLookupError(400, "Alchemy rejected that lookup. Check the contract address (all-lowercase is safest) and the token ID.", "bad_request");
    }
    if (res.status === 401 || res.status === 403) {
      throw new NftLookupError(502, "The NFT lookup key was rejected. That’s our end. We’ve been notified.", "upstream_auth");
    }
    if (res.status === 429) {
      throw new NftLookupError(429, "The chain is rate-limiting lookups right now. Give it a minute and try again.", "rate_limited");
    }
    throw new NftLookupError(502, "The chain answered with an error. Try again in a moment, or upload the art directly.", "upstream_error");
  }

  const payload = (data ?? {}) as Record<string, unknown>;
  const image = (payload.image ?? {}) as Record<string, unknown>;
  const raw = (payload.raw ?? {}) as Record<string, unknown>;
  const rawMetadata = (raw.metadata ?? {}) as Record<string, unknown>;
  const contractMeta = (payload.contract ?? {}) as Record<string, unknown>;
  const openSea = (contractMeta.openSeaMetadata ?? {}) as Record<string, unknown>;

  const cachedImageUrl = asString(image.cachedUrl) ?? asString(image.pngUrl) ?? asString(image.thumbnailUrl);
  const originalImageUrl = asString(image.originalUrl) ?? asString(rawMetadata.image) ?? null;
  const imageUrl = pickDisplayImage(cachedImageUrl, originalImageUrl);
  const name = asString(payload.name) ?? asString(rawMetadata.name) ?? `Token #${tokenId}`;
  const collection =
    asString(openSea.collectionName) ??
    asString(contractMeta.name) ??
    asString((payload.collection as Record<string, unknown> | undefined)?.name) ??
    "Unknown collection";
  const description = asString(payload.description) ?? asString(rawMetadata.description);

  // A 200 with no resolvable image AND no name AND no raw metadata means Alchemy answered but
  // found nothing usable — treat it as "not found" rather than render an empty card.
  if (!imageUrl && !asString(payload.name) && !asString(rawMetadata.image) && Object.keys(rawMetadata).length === 0) {
    throw new NftLookupError(404, `We couldn’t find that token on ${chain.label}. Double-check the contract and token ID, and make sure the collection lives on ${chain.label}.`, "token_not_found");
  }

  return {
    chain: chain.id as NftChainId,
    chainLabel: chain.label,
    chainNamespace: chain.namespace,
    contract: contract.normalized,
    contractChecksum: contract.checksum,
    tokenId,
    name: name.slice(0, 200),
    collection: collection.slice(0, 120),
    description: description ? description.slice(0, 1000) : null,
    imageUrl,
    originalImageUrl,
    cachedImageUrl,
    metadata: payload,
    lookedUpAt: new Date().toISOString(),
  };
}
