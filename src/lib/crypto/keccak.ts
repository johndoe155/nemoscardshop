/**
 * Keccak-256 (the Ethereum variant — pad suffix 0x01, NOT the FIPS-202 SHA-3 0x06), implemented
 * with BigInt lanes so it is exact and dependency-free. Used for EIP-55 address checksums.
 */

const MASK64 = (1n << 64n) - 1n;

// Rotation offsets r[x][y], flat lane index = x + 5y.
const ROTATION: readonly bigint[] = [
  0n, 1n, 62n, 28n, 27n,
  36n, 44n, 6n, 55n, 20n,
  3n, 10n, 43n, 25n, 39n,
  41n, 45n, 15n, 21n, 8n,
  18n, 2n, 61n, 56n, 14n,
];

const ROUND_CONSTANTS: readonly bigint[] = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

const rotl64 = (x: bigint, n: bigint): bigint =>
  n === 0n ? x : ((x << n) | (x >> (64n - n))) & MASK64;

function keccakF1600(state: bigint[]): void {
  for (let round = 0; round < 24; round += 1) {
    // θ (theta)
    const c: bigint[] = new Array(5);
    for (let x = 0; x < 5; x += 1) {
      c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }
    const d: bigint[] = new Array(5);
    for (let x = 0; x < 5; x += 1) {
      d[x] = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1n);
    }
    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        state[x + 5 * y] ^= d[x];
      }
    }

    // ρ (rho) + π (pi): B[y][2x+3y] = rot(A[x][y], r[x][y])
    const b: bigint[] = new Array(25).fill(0n);
    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        const index = x + 5 * y;
        const targetX = y;
        const targetY = (2 * x + 3 * y) % 5;
        b[targetX + 5 * targetY] = rotl64(state[index], ROTATION[index]);
      }
    }

    // χ (chi)
    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        state[x + 5 * y] = b[x + 5 * y] ^ ((~b[((x + 1) % 5) + 5 * y] & MASK64) & b[((x + 2) % 5) + 5 * y]);
      }
    }

    // ι (iota)
    state[0] ^= ROUND_CONSTANTS[round];
  }
}

/** Keccak-256 digest of `message`, returned as a lowercase hex string. */
export function keccak256Hex(message: Uint8Array): string {
  const rate = 136; // 1088-bit rate for Keccak-256
  const padded = new Uint8Array(Math.ceil((message.length + 1) / rate) * rate);
  padded.set(message);
  padded[message.length] = 0x01; // Keccak delimiter (SHA-3 uses 0x06)
  padded[padded.length - 1] |= 0x80;

  const state: bigint[] = new Array(25).fill(0n);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let lane = 0; lane < rate / 8; lane += 1) {
      let value = 0n;
      const base = offset + lane * 8;
      for (let byte = 7; byte >= 0; byte -= 1) {
        value = (value << 8n) | BigInt(padded[base + byte]);
      }
      state[lane] ^= value;
    }
    keccakF1600(state);
  }

  const out = new Uint8Array(32);
  for (let lane = 0; lane < 4; lane += 1) {
    let value = state[lane];
    for (let byte = 0; byte < 8; byte += 1) {
      out[lane * 8 + byte] = Number(value & 0xffn);
      value >>= 8n;
    }
  }
  return Buffer.from(out).toString("hex");
}

export function keccak256(message: Uint8Array): Uint8Array {
  return Buffer.from(keccak256Hex(message), "hex");
}
