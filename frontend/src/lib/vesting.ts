import { vestedQuantity } from "@contracts-library/meshjs";
import { GRANT_MIN_LOVELACE } from "./fee";

/** One asset of a grant: original total and what is still locked now. */
export interface GrantAsset {
  /** Policy id (hex), "" for ADA. */
  policyId: string;
  /** Asset name (hex), "" for ADA. */
  assetName: string;
  /** Original scheduled total, zero for unscheduled ADA on a token-only grant. */
  total: bigint;
  /** Current output balance, including any minimum ADA top-up. */
  locked: bigint;
}

// OchreClient.claim sets the transaction lower bound one minute in the past.
export const CLAIM_DELAY_MS = 60_000;

const positive = (value: bigint) => value > 0n ? value : 0n;

/** Preview claimParts, before fees. The receipt keeps a continuation open until
 * the lower bound reaches the end, even on a token-only grant. The app leaves
 * at least GRANT_MIN_LOVELACE there, beyond what the validator may require. */
export function claimAmounts(a: GrantAsset, startMs: number, endMs: number, nowMs: number) {
  const validFrom = nowMs - CLAIM_DELAY_MS;
  const unvested = a.total - vestedQuantity(a.total, startMs, endMs, validFrom);
  const floor = !a.policyId && validFrom < endMs ? GRANT_MIN_LOVELACE : 0n;
  const remaining = unvested > floor ? unvested : floor;
  const extra = positive(a.locked - a.total);
  const released = positive(a.locked - remaining);
  const releasedExtra = released < extra ? released : extra;
  return {
    claimed: positive(a.total - a.locked),
    claimable: released - releasedExtra,
    extra,
    releasedExtra,
    remaining,
  };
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
