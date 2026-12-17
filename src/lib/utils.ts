export function cn(...classes: (string | boolean | undefined)[]) {
  return classes.filter(Boolean).join(' ');
}

export function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

export function clamp(n: number, min: number, max: number) {
  return Math.min(Math.max(n, min), max);
}

// Demo tokens for the Forge's "OR GRAB A DEMO" shortcuts (Ethereum mainnet).
// Looked up through the same server-side, read-only /api/nft/lookup as everything else —
// these are conveniences, not a special code path. Addresses are EIP-55 checksummed.
export const DEMO_NFTS = [
  { contract: '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D', tokenId: '1', label: 'BAYC #1', chain: 'ethereum' },
  { contract: '0x60E4d786628Fea6478F785A6d7e704777c86a7c6', tokenId: '1', label: 'MAYC #1', chain: 'ethereum' },
  { contract: '0x23581767a106ae21c074b2276d25e5c3e136a68b', tokenId: '1', label: 'Moonbird #1', chain: 'ethereum' },
  { contract: '0x49cF6f5d44E70224e2E23fDcdd2C053F30aDA28B', tokenId: '1', label: 'CloneX #1', chain: 'ethereum' },
] as const;
