/**
 * Mock API: demo data kept in browser memory. No chain calls, nothing signed.
 * Lets the screens be built and tested before the on-chain API exists.
 * Like the real API, it only ever returns receipt-backed grants.
 */
import { computeFee, GRANT_MIN_LOVELACE, type FeeSettings } from "../lib/fee";
import { claimAmounts, type GrantAsset } from "../lib/vesting";
import { addressFromKeyHash } from "../wallet/address";
import type { ConnectedWallet } from "../wallet/cip30";
import { paymentKeyHash } from "../wallet/address";
import { grantProblems, MIN_RECOVERY_GAP_MS, minRecoveryTime } from "./validate";
import type { CreateGrantsResult, Grant, GrantInput, OchreApi } from "./types";
import { MAX_GRANTS_PER_TX } from "./types";

/** Fake receipt policy id used only by the mock. */
export const MOCK_RECEIPT_POLICY = "0c4e" + "00".repeat(26);
const MOCK_TREASURY = addressFromKeyHash("7ea5" + "33".repeat(26));
const DEMO_EMPLOYER_KEY = "e3b1" + "22".repeat(26);

const randomHex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface MockOptions {
  /** Clock, injectable for tests. */
  now?: () => number;
  /** Simulated latency in ms. */
  latencyMs?: number;
}

export function createMockApi(opts: MockOptions = {}): OchreApi {
  const now = opts.now ?? (() => Date.now());
  const latency = opts.latencyMs ?? 600;
  const grants: Grant[] = [];
  const seededFor = new Set<string>();
  const t0 = now();

  const settings: FeeSettings = {
    current: { feeBps: 20, flatFeeLovelace: 5_000_000n, treasury: MOCK_TREASURY },
    next: { feeBps: 25, flatFeeLovelace: 5_000_000n, treasury: MOCK_TREASURY },
    nextApplyMs: t0 + 24 * 3_600_000, // preprod apply_delay = 1 day
  };

  function addGrant(input: GrantInput, lockerKeyHash: string, txHash: string, index: number): Grant {
    const assets: GrantAsset[] = [];
    const locked = input.adaLovelace < GRANT_MIN_LOVELACE ? GRANT_MIN_LOVELACE : input.adaLovelace;
    assets.push({ policyId: "", assetName: "", total: input.adaLovelace, locked });
    if (input.token) {
      const { policyId, assetName, quantity } = input.token;
      assets.push({ policyId, assetName, total: quantity, locked: quantity });
    }
    const g: Grant = {
      receiptUnit: MOCK_RECEIPT_POLICY + randomHex(28),
      utxo: { txHash, outputIndex: index },
      beneficiaryKeyHash: paymentKeyHash(input.beneficiaryAddress) ?? "",
      beneficiaryAddress: input.beneficiaryAddress,
      lockerKeyHash,
      assets,
      startMs: input.startMs,
      endMs: input.endMs,
      recoveryMs: input.recoveryMs,
    };
    grants.push(g);
    return g;
  }

  /** Give a fresh wallet one grant that is already vesting, so the beneficiary screen has data. */
  function seedBeneficiary(w: ConnectedWallet) {
    if (seededFor.has(w.keyHash)) return;
    seededFor.add(w.keyHash);
    const t = now();
    addGrant(
      {
        beneficiaryAddress: w.address,
        adaLovelace: 120_000_000n,
        token: null,
        startMs: t - 10 * 60_000,
        endMs: t + 50 * 60_000,
        recoveryMs: t + 50 * 60_000 + MIN_RECOVERY_GAP_MS,
      },
      DEMO_EMPLOYER_KEY,
      randomHex(32),
      0,
    );
  }

  return {
    mode: "mock",

    minRecoveryTime,

    async readFeeSettings() {
      await sleep(latency / 3);
      return structuredClone(settings);
    },

    async createGrants(wallet, inputs): Promise<CreateGrantsResult> {
      if (inputs.length === 0) throw new Error("Add at least one grant");
      if (inputs.length > MAX_GRANTS_PER_TX) throw new Error(`At most ${MAX_GRANTS_PER_TX} grants per transaction`);
      inputs.forEach((g, i) => {
        const p = grantProblems(g, now());
        if (p.length) throw new Error(`Grant ${i + 1}: ${p.join("; ")}`);
      });
      await sleep(latency);
      const txHash = randomHex(32);
      const created = inputs.map((g, i) => addGrant(g, wallet.keyHash, txHash, i));
      return {
        txHash,
        receiptUnits: created.map((g) => g.receiptUnit),
        feeLovelace: computeFee(inputs.map((g) => g.adaLovelace), settings.current).total,
      };
    },

    async listGrantsByReceipt(wallet) {
      await sleep(latency / 3);
      return structuredClone(grants.filter((g) => wallet.keyHashes.includes(g.lockerKeyHash)));
    },

    async listGrantsForBeneficiary(wallet) {
      seedBeneficiary(wallet);
      await sleep(latency / 3);
      return structuredClone(grants.filter((g) => wallet.keyHashes.includes(g.beneficiaryKeyHash)));
    },

    async awaitConfirmation() {
      await sleep(latency * 2);
    },

    async claim(wallet, grant) {
      const g = grants.find((x) => x.receiptUnit === grant.receiptUnit);
      if (!g) throw new Error("Grant not found");
      if (!wallet.keyHashes.includes(g.beneficiaryKeyHash)) throw new Error("Only the beneficiary can claim this grant");
      const t = now();
      const amounts = g.assets.map((a) => claimAmounts(a, g.startMs, g.endMs, t));
      if (amounts.every((x) => x.claimable === 0n)) throw new Error("Nothing to claim yet");
      await sleep(latency);
      const txHash = randomHex(32);
      g.assets.forEach((a, i) => (a.locked = amounts[i].remaining));
      g.utxo = { txHash, outputIndex: 0 };
      return { txHash };
    },
  };
}
