import "server-only";
import { keccak256Hex } from "./keccak";

/**
 * EIP-55 checksummed EVM address helpers.
 *
 * Policy (enforced for every contract address we accept):
 *   • `0x` + exactly 40 hex chars — anything else is rejected outright;
 *   • all-lowercase or all-uppercase hex is accepted as-is (no checksum to verify) and
 *     normalised to lowercase for storage/comparison;
 *   • MIXED-CASE input is treated as claiming EIP-55, and is rejected unless the checksum
 *     verifies — a typo'd address therefore fails loudly instead of slabbing the wrong contract.
 */

export class AddressValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AddressValidationError";
  }
}

const HEX_40 = /^0x[0-9a-fA-F]{40}$/;

export function isAddressShape(value: string): boolean {
  return HEX_40.test(value);
}

/** EIP-55 checksum encoding of an address (input may be any case; must be 40 hex chars). */
export function toChecksumAddress(address: string): string {
  if (!isAddressShape(address)) throw new AddressValidationError("Address must be 0x followed by 40 hex characters");
  const lower = address.slice(2).toLowerCase();
  const hash = keccak256Hex(Buffer.from(lower, "utf8"));
  let out = "0x";
  for (let i = 0; i < 40; i += 1) {
    const ch = lower[i];
    out += /[a-f]/.test(ch) && parseInt(hash[i], 16) >= 8 ? ch.toUpperCase() : ch;
  }
  return out;
}

export interface ValidatedAddress {
  /** Lowercase form — stable key for storage and comparisons. */
  normalized: string;
  /** EIP-55 checksum form — for display. */
  checksum: string;
}

/** Validates shape + (for mixed-case input) the EIP-55 checksum. Throws AddressValidationError. */
export function validateContractAddress(raw: string): ValidatedAddress {
  const value = raw.trim();
  if (!isAddressShape(value)) {
    if (/^0x[0-9a-fA-F]*$/.test(value)) {
      throw new AddressValidationError(`That contract address has ${value.length - 2} hex characters, but it needs exactly 40. Check the address and try again.`);
    }
    throw new AddressValidationError("A contract address is 0x followed by exactly 40 hex characters (0-9, a-f).");
  }
  const body = value.slice(2);
  const isAllLower = body === body.toLowerCase();
  const isAllUpper = body === body.toUpperCase();
  if (!isAllLower && !isAllUpper) {
    const expected = toChecksumAddress(value);
    if (value !== expected) {
      throw new AddressValidationError("That address looks checksummed but the checksum doesn’t verify. Copy it exactly as your wallet shows it, or paste it in all-lowercase.");
    }
  }
  const lower = `0x${body.toLowerCase()}`;
  return { normalized: lower, checksum: toChecksumAddress(lower) };
}

/** Token IDs are uint256: decimal digits only, 1–78 digits (uint256 max is 78 digits). */
export const TOKEN_ID_PATTERN = /^\d{1,78}$/;

export function validateTokenId(raw: string): string {
  const value = raw.trim();
  if (!TOKEN_ID_PATTERN.test(value)) {
    throw new AddressValidationError("A token ID is the decimal number after the contract: digits only, e.g. 1, 42, 7834.");
  }
  // Canonicalise: strip leading zeros ("0007" → "7") so storage keys are stable.
  return value.replace(/^0+(?=\d)/, "");
}
