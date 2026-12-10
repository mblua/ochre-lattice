import { checkBeneficiaryAddress } from "../wallet/address";
import type { GrantInput } from "./types";

const HEX56 = /^[0-9a-f]{56}$/;
const HEX = /^([0-9a-f]{2}){0,32}$/;

/** Security rule: the employer can recover funds only 30+ days after vesting ends. */
export const MIN_RECOVERY_GAP_MS = 30 * 24 * 3_600_000;

/**
 * Validity window of the create tx (off-chain GRANT_TX_TTL_MS). The live API
 * uses the client's own `minRecoveryTime`; this copy serves the mock.
 */
export const TX_WINDOW_MS = 10 * 60_000;

/**
 * Earliest allowed recovery time. On chain:
 * recovery_time >= max(end_time, tx_upper_bound) + 30 days.
 */
export function minRecoveryTime(endMs: number, nowMs: number): number {
  return Math.max(endMs, nowMs + TX_WINDOW_MS) + MIN_RECOVERY_GAP_MS;
}

/** Problems with one grant, as user-facing messages. Empty when valid. */
export function grantProblems(
  g: GrantInput,
  nowMs: number = Date.now(),
  minRecovery: (endMs: number, nowMs: number) => number = minRecoveryTime,
): string[] {
  const p: string[] = [];
  const addr = checkBeneficiaryAddress(g.beneficiaryAddress);
  if (addr) p.push(addr);
  if (g.adaLovelace < 0n) p.push("ADA amount cannot be negative");
  if (g.token) {
    if (!HEX56.test(g.token.policyId)) p.push("Token policy id must be 56 hex characters");
    if (!HEX.test(g.token.assetName)) p.push("Token asset name must be hex, at most 32 bytes");
    if (g.token.quantity <= 0n) p.push("Token quantity must be more than 0");
  }
  if (g.adaLovelace === 0n && !g.token) p.push("Add some ADA or a token to the grant");
  if (!(g.startMs < g.endMs)) p.push("Vesting end must be after the start");
  if (g.recoveryMs < minRecovery(g.endMs, nowMs)) {
    p.push("Recovery time must be at least 30 days after the vesting end (and after the transaction window)");
  }
  return p;
}
