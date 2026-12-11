/**
 * Salaria Grants protocol fee, mirroring the `grant_receipt` policy rule:
 *
 *   required = flat_fee_lovelace * n_grants + floor(sum(ada_total) * fee_bps / 10_000)
 *
 * One flat fee per vesting output; the percentage floor applies to the tx total.
 */
/**
 * Lovelace floor of a grant output (off-chain GRANT_MIN_LOVELACE): scheduled ADA
 * below it is topped up; a token-only grant holds about this much too.
 */
export const GRANT_MIN_LOVELACE = 3_000_000n;

export interface FeeConfig {
  /** Percentage fee in basis points (20 = 0.2%). */
  feeBps: number;
  /** Flat fee per grant, in lovelace. */
  flatFeeLovelace: bigint;
  /** Bech32 address the fee is paid to. */
  treasury: string;
}

/** The Settings datum as the UI needs it: the fee in force and any pending change. */
export interface FeeSettings {
  current: FeeConfig;
  /** Proposed config, or null when nothing is pending. */
  next: FeeConfig | null;
  /** POSIX ms from which `next` can be applied, or null. */
  nextApplyMs: number | null;
}

export interface FeeBreakdown {
  grants: number;
  /** Sum of the ADA totals of all grants, in lovelace. */
  adaLocked: bigint;
  flatPart: bigint;
  percentPart: bigint;
  total: bigint;
}

export function computeFee(adaTotals: readonly bigint[], cfg: Pick<FeeConfig, "feeBps" | "flatFeeLovelace">): FeeBreakdown {
  if (!Number.isInteger(cfg.feeBps) || cfg.feeBps < 0) throw new Error("fee_bps must be a non-negative integer");
  for (const a of adaTotals) if (a < 0n) throw new Error("ADA totals must be non-negative");
  const adaLocked = adaTotals.reduce((s, a) => s + a, 0n);
  const flatPart = cfg.flatFeeLovelace * BigInt(adaTotals.length);
  const percentPart = (adaLocked * BigInt(cfg.feeBps)) / 10_000n;
  return { grants: adaTotals.length, adaLocked, flatPart, percentPart, total: flatPart + percentPart };
}

/** "0.2%" for 20 bps. */
export function formatBps(bps: number): string {
  return `${(bps / 100).toString()}%`;
}
