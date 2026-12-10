// The record of one Ochre Grants deployment (devnet or preprod). On preprod it
// is committed as deployments/preprod.json. Browser-safe.

import type { OutRef } from "./data.js";

export type OchreDeployment = {
  /** "preprod", "preview" or "devnet". */
  network: string;
  networkId: 0 | 1;
  /** Library versions the scripts come from. */
  library: { aiken: string; aikenCommit?: string; meshjs: string };
  /** The library linear vesting script (unparameterised). */
  vesting: { scriptHash: string; address: string };
  /** The library `settings_typed` instance holding the fee config. */
  settings: {
    policyId: string;
    /** Hex asset name of the Settings NFT. */
    tokenName: string;
    address: string;
    /** UTxO spent by the launch (makes the NFT unique). */
    seed: OutRef;
    /** Key hash of the propose/apply admin. */
    adminKeyHash: string;
    applyDelayMs: number;
    launchTxHash?: string;
  };
  /** Our `grant_receipt` minting policy. */
  receipt: {
    policyId: string;
    /** Max lovelace a grant may hold above its scheduled ada. */
    lovelaceCap: number;
    /** ms between max(end_time, tx upper bound) and recovery_time. */
    minRecoveryGapMs: number;
  };
};

/** Preprod safety limits (auditor condition for applying the parameters). */
export const PREPROD_MIN_RECOVERY_GAP_MS = 2_592_000_000; // 30 days
export const MAX_LOVELACE_CAP = 5_000_000;

/** Throw unless the receipt parameters are within the agreed safe range. */
export function assertSafeReceiptParams(p: { lovelaceCap: number; minRecoveryGapMs: number }): void {
  if (!(p.minRecoveryGapMs >= PREPROD_MIN_RECOVERY_GAP_MS))
    throw new Error(`minRecoveryGapMs must be >= ${PREPROD_MIN_RECOVERY_GAP_MS} (30 days)`);
  if (!(p.lovelaceCap >= 2_000_000 && p.lovelaceCap <= MAX_LOVELACE_CAP))
    throw new Error(`lovelaceCap must be in 2_000_000..=${MAX_LOVELACE_CAP}`);
}
