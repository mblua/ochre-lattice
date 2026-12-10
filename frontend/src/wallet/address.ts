import { deserializeAddress, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { addressToBech32, deserializeAddress as cstAddress } from "@meshsdk/core-cst";

/** Testnet network id (preprod/preview). */
export const TESTNET_ID = 0;

/** Hex (CIP-30) or bech32 address -> bech32. */
export function toBech32(address: string): string {
  return addressToBech32(cstAddress(address));
}

/** Payment key hash of a bech32 address, or null for script / malformed addresses. */
export function paymentKeyHash(bech32: string): string | null {
  try {
    const d = deserializeAddress(bech32);
    return d.pubKeyHash ? d.pubKeyHash : null;
  } catch {
    return null;
  }
}

/**
 * Check a beneficiary address typed by the employer: must be a testnet
 * (addr_test1…) address with a key payment credential. Returns an error
 * message, or null when valid.
 */
export function checkBeneficiaryAddress(input: string): string | null {
  const s = input.trim();
  if (!s) return "Enter the beneficiary's address";
  if (s.startsWith("addr1")) return "That is a mainnet address. Use a preprod address (addr_test1…)";
  if (!s.startsWith("addr_test1")) return "Use a preprod address (addr_test1…)";
  const pkh = paymentKeyHash(s);
  if (!pkh) return "Not a valid wallet address (script addresses are not supported yet)";
  return null;
}

/** Build a testnet enterprise/base address from key hashes (used by demo data). */
export function addressFromKeyHash(pkh: string, stakeHash?: string): string {
  return serializeAddressObj(pubKeyAddress(pkh, stakeHash), TESTNET_ID);
}
