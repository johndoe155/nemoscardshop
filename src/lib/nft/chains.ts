/**
 * Chains supported for NFT lookup AT LAUNCH. Shared between the Forge (chain picker) and the
 * server (Alchemy host mapping + FAQ copy), so this module must stay secret-free.
 *
 * Decision (launch scope): Ethereum, Base, Polygon, Arbitrum and Optimism — the five chains
 * Alchemy's NFT API serves from one key with the same `nft/v3` surface. Other chains are offered
 * "soon"; anything not listed here is rejected by /api/nft/lookup and /api/artwork.
 */
export const NFT_CHAINS = [
  { id: "ethereum", label: "Ethereum", short: "ETH", alchemyHost: "eth-mainnet", chainId: 1, namespace: "eip155:1" },
  { id: "base", label: "Base", short: "BASE", alchemyHost: "base-mainnet", chainId: 8453, namespace: "eip155:8453" },
  { id: "polygon", label: "Polygon", short: "POL", alchemyHost: "polygon-mainnet", chainId: 137, namespace: "eip155:137" },
  { id: "arbitrum", label: "Arbitrum", short: "ARB", alchemyHost: "arb-mainnet", chainId: 42161, namespace: "eip155:42161" },
  { id: "optimism", label: "Optimism", short: "OP", alchemyHost: "opt-mainnet", chainId: 10, namespace: "eip155:10" },
] as const;

export type NftChainId = (typeof NFT_CHAINS)[number]["id"];

export const NFT_CHAIN_IDS = NFT_CHAINS.map((c) => c.id) as [NftChainId, ...NftChainId[]];

export function nftChainById(id: string | null | undefined): (typeof NFT_CHAINS)[number] | null {
  return NFT_CHAINS.find((c) => c.id === id) ?? null;
}

/** Short list for copy: "Ethereum, Base, Polygon, Arbitrum and Optimism". */
export const NFT_CHAINS_COPY = NFT_CHAINS.map((c) => c.label).join(", ");
