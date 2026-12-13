/** Shared contract for the live and demo adapters. */
import type { FeeSettings } from "../lib/fee";
import type { GrantAsset } from "../lib/vesting";
import type { ConnectedWallet } from "../wallet/cip30";

export interface TokenInput {
  /** Policy id, 56 hex chars. */
  policyId: string;
  /** Asset name, hex. */
  assetName: string;
  quantity: bigint;
}

/** One grant the employer wants to create. Times are POSIX ms. */
export interface GrantInput {
  beneficiaryAddress: string;
  adaLovelace: bigint;
  token: TokenInput | null;
  startMs: number;
  endMs: number;
  recoveryMs: number;
}

/**
 * A grant on chain: one UTxO at the (shared) vesting address that holds exactly
 * one token of the Ochre receipt policy. The receipt unit is the grant's id.
 */
export interface Grant {
  /** Receipt NFT unit (policy id + asset name): the grant id. */
  receiptUnit: string;
  /** Current vesting UTxO (moves after each partial claim). */
  utxo: { txHash: string; outputIndex: number };
  beneficiaryKeyHash: string;
  /** Known only when this app created the grant (mock); on chain only the key hash is stored. */
  beneficiaryAddress?: string;
  lockerKeyHash: string;
  /** Scheduled assets and any unscheduled ADA, excluding the receipt NFT. */
  assets: GrantAsset[];
  startMs: number;
  endMs: number;
  recoveryMs: number;
}

export interface BatchCost {
  lockedLovelace: bigint;
  feeLovelace: bigint;
  networkFee: bigint;
}

export interface GrantBatch extends BatchCost {
  count: number;
  settingsRef: string;
}

export interface CreateGrantsResult extends BatchCost {
  txHash: string;
  receiptUnits: string[];
  recovery?: {
    seed: { txHash: string; outputIndex: number };
    address: string;
    invalidHereafter: number;
  };
}

export interface BatchApproval {
  preview: GrantBatch;
  confirmedReceipts: string[];
  /** A failed checkpoint must stop submission, even after the wallet signs. */
  beforeSubmit: (result: CreateGrantsResult) => void;
}

export interface OchreApi {
  readonly mode: "mock" | "live";
  readFeeSettings(): Promise<FeeSettings>;
  /** Earliest recovery time the chain accepts for a grant ending at `endMs`, created now. */
  minRecoveryTime(endMs: number, nowMs: number): number;
  readonly maxGrantsPerTx: number;
  planGrants(wallet: ConnectedWallet, grants: GrantInput[]): Promise<GrantBatch[]>;
  grantStatus(result: CreateGrantsResult): Promise<"pending" | "confirmed" | "failed">;
  /** One tx: a vesting output per grant + protocol fee + one receipt NFT per grant. */
  createGrants(wallet: ConnectedWallet, grants: GrantInput[], approval: BatchApproval): Promise<CreateGrantsResult>;
  // Security rule: list ONLY receipt-backed grants (matching an Ochre
  // grant_receipt), never every UTxO at the shared vesting address.
  /** Receipt-backed grants whose datum locker is the wallet's key (employer view). */
  listGrantsByReceipt(wallet: ConnectedWallet): Promise<Grant[]>;
  /** Receipt-backed grants whose datum beneficiary is the wallet's key. */
  listGrantsForBeneficiary(wallet: ConnectedWallet): Promise<Grant[]>;
  /** Claim everything vested so far (partial claim leaves the rest locked). */
  claim(wallet: ConnectedWallet, grant: Grant): Promise<{ txHash: string }>;
  /**
   * Resolve once a tx submitted through this API is in a block. Rejects with
   * TxNotConfirmedError on timeout (the tx may still land).
   */
  awaitConfirmation(txHash: string): Promise<void>;
}

/** How long the UI waits for a block before telling the user to refresh later. */
export const CONFIRM_TIMEOUT_MS = 180_000;

export class TxNotConfirmedError extends Error {
  constructor(readonly txHash: string) {
    super("Not in a block yet after 3 minutes. It may still land: refresh in a little while.");
    this.name = "TxNotConfirmedError";
  }
}

export class TxScriptFailedError extends Error {
  constructor() {
    super("The transaction landed but a script failed. The collateral was taken. Nothing else changed.");
    this.name = "TxScriptFailedError";
  }
}
