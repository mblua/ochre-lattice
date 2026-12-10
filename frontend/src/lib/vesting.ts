import { vestedQuantity } from "@contracts-library/meshjs";

/** One asset of a grant: original total and what is still locked now. */
export interface GrantAsset {
  /** Policy id (hex), "" for ADA. */
  policyId: string;
  /** Asset name (hex), "" for ADA. */
  assetName: string;
  /** Original total from the datum. */
  total: bigint;
  /** Quantity still locked at the script (total minus what was claimed). */
  locked: bigint;
}

/**
 * What the beneficiary can claim right now for one asset:
 * vested(now) - alreadyClaimed, where alreadyClaimed = total - locked.
 * Uses the library's `vestedQuantity`, which mirrors the on-chain math.
 */
export function claimableNow(a: GrantAsset, startMs: number, endMs: number, nowMs: number): bigint {
  const vested = vestedQuantity(a.total, startMs, endMs, nowMs);
  const claimed = a.total - a.locked;
  const c = vested - claimed;
  return c > 0n ? c : 0n;
}

export function vestedNow(a: GrantAsset, startMs: number, endMs: number, nowMs: number): bigint {
  return vestedQuantity(a.total, startMs, endMs, nowMs);
}

/** Progress of the schedule in [0, 1]. */
export function scheduleProgress(startMs: number, endMs: number, nowMs: number): number {
  if (nowMs <= startMs) return 0;
  if (nowMs >= endMs) return 1;
  return (nowMs - startMs) / (endMs - startMs);
}

export type GrantStatus = "not-started" | "vesting" | "fully-vested" | "recoverable" | "closed";

export function grantStatus(g: { startMs: number; endMs: number; recoveryMs: number; assets: GrantAsset[] }, nowMs: number): GrantStatus {
  if (g.assets.every((a) => a.locked === 0n)) return "closed";
  if (nowMs >= g.recoveryMs) return "recoverable";
  if (nowMs >= g.endMs) return "fully-vested";
  if (nowMs >= g.startMs) return "vesting";
  return "not-started";
}

export const STATUS_LABEL: Record<GrantStatus, string> = {
  "not-started": "Not started",
  vesting: "Vesting",
  "fully-vested": "Fully vested",
  recoverable: "Recoverable by employer",
  closed: "Closed",
};
