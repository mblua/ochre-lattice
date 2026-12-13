/**
 * Mock API: demo data kept in the browser. No chain calls, nothing signed.
 * Lets the screens be built and tested before the on-chain API exists.
 * Like the real API, it only ever returns receipt-backed grants.
 */
import { computeFee, GRANT_MIN_LOVELACE, type FeeSettings } from "../lib/fee";
import { claimAmounts, type GrantAsset } from "../lib/vesting";
import { addressFromKeyHash } from "../wallet/address";
import type { ConnectedWallet } from "../wallet/cip30";
import { paymentKeyHash } from "../wallet/address";
import { MIN_RECOVERY_GAP_MS, minRecoveryTime } from "./validate";
import type { GrantBatch, Grant, GrantInput, OchreApi } from "./types";
import { validateGrants, verifyBatch } from "./batches";
import { encode, decode } from "./storage";

const MAX_GRANTS_PER_TX = 3;
const DEMO_KEY = "salaria:mock:grants:v1";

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
  storage?: Storage;
}

export function createMockApi(opts: MockOptions = {}): OchreApi {
  const now = opts.now ?? (() => Date.now());
  const latency = opts.latencyMs ?? 600;
  type MockGrant = Grant & { creationHash: string };
  const stored = (): MockGrant[] => decode(opts.storage?.getItem(DEMO_KEY) ?? "[]");
  const grants = stored();
  const persist = () => opts.storage?.setItem(DEMO_KEY, encode(grants));
  const seededFor = new Set(grants.filter((g) => g.lockerKeyHash === DEMO_EMPLOYER_KEY).map((g) => g.beneficiaryKeyHash));
  const t0 = now();

  const settings: FeeSettings = {
    current: { feeBps: 20, flatFeeLovelace: 5_000_000n, treasury: MOCK_TREASURY },
    next: { feeBps: 25, flatFeeLovelace: 5_000_000n, treasury: MOCK_TREASURY },
    nextApplyMs: t0 + 24 * 3_600_000, // preprod apply_delay = 1 day
  };

  function makeGrant(input: GrantInput, lockerKeyHash: string, txHash: string, index: number): MockGrant {
    const assets: GrantAsset[] = [];
    const locked = input.adaLovelace < GRANT_MIN_LOVELACE ? GRANT_MIN_LOVELACE : input.adaLovelace;
    assets.push({ policyId: "", assetName: "", total: input.adaLovelace, locked });
    if (input.token) {
      const { policyId, assetName, quantity } = input.token;
      assets.push({ policyId, assetName, total: quantity, locked: quantity });
    }
    return {
      creationHash: txHash,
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
  }

  /** Give a fresh wallet one grant that is already vesting, so the beneficiary screen has data. */
  function seedBeneficiary(w: ConnectedWallet) {
    if (seededFor.has(w.keyHash)) return;
    seededFor.add(w.keyHash);
    const t = now();
    grants.push(makeGrant(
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
    ));
  }

  function quote(inputs: GrantInput[]): GrantBatch {
    const fee = computeFee(inputs.map((g) => g.adaLovelace), settings.current);
    return {
      count: inputs.length,
      settingsRef: "demo",
      feeLovelace: fee.total,
      networkFee: 200_000n, // Simulated network fee per transaction.
      lockedLovelace: inputs.reduce((sum, g) => sum + (g.adaLovelace < GRANT_MIN_LOVELACE ? GRANT_MIN_LOVELACE : g.adaLovelace), 0n),
    };
  }

  return {
    mode: "mock",

    minRecoveryTime,

    async readFeeSettings() {
      await sleep(latency / 3);
      return structuredClone(settings);
    },

    maxGrantsPerTx: MAX_GRANTS_PER_TX,

    async planGrants(_wallet, inputs) {
      validateGrants(inputs, now(), minRecoveryTime);
      const batches = [];
      for (let i = 0; i < inputs.length; i += MAX_GRANTS_PER_TX) {
        batches.push(quote(inputs.slice(i, i + MAX_GRANTS_PER_TX)));
      }
      return batches;
    },

    async createGrants(wallet, inputs, approval) {
      if (inputs.length > MAX_GRANTS_PER_TX) throw new Error(`At most ${MAX_GRANTS_PER_TX} grants per transaction`);
      validateGrants(inputs, now(), minRecoveryTime);
      await sleep(latency);
      const txHash = randomHex(32);
      const created = inputs.map((g, i) => makeGrant(g, wallet.keyHash, txHash, i));
      const receiptUnits = created.map((g) => g.receiptUnit);
      const fresh = quote(inputs);
      verifyBatch(approval, fresh, receiptUnits);
      const { feeLovelace, networkFee, lockedLovelace } = fresh;
      const result = { txHash, receiptUnits, feeLovelace, networkFee, lockedLovelace };
      approval.beforeSubmit(result);
      opts.storage?.setItem(DEMO_KEY, encode([...grants, ...created]));
      grants.push(...created);
      return result;
    },

    async grantStatus({ txHash, receiptUnits }) {
      // The mock ledger is written atomically. Only a missing durable write proves failure.
      const ledger = opts.storage ? stored() : grants;
      const units = ledger.filter((g) => g.creationHash === txHash).map((g) => g.receiptUnit);
      if (!units.length) return opts.storage ? "failed" : "pending";
      return receiptUnits.every((unit) => units.includes(unit)) ? "confirmed" : "pending";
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
      persist();
      return { txHash };
    },
  };
}
