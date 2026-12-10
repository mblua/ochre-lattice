// AUDIT (cdx-security-auditor-v1), finding M-3: recycled receipts.
// See room-shared/audit/02-code-review-m1.md.
//
// A receipt leaves its grant when the beneficiary claims after `end_time` (or
// the locker cancels). The library does not check locks, so the holder can
// lock that receipt again at the shared vesting address with ANY datum (no
// mint, so `grant_receipt` never runs). `listGrants` accepts any vesting UTxO
// holding one receipt listed in its datum, so the fake shows as a
// receipt-backed ("verified") Ochre grant to the beneficiary or employer it
// names, with made-up totals and schedule and no fee paid.
//
// Expected fix: a vesting UTxO is a grant only if its inline datum and full
// address equal those of the output that received the receipt in the
// receipt's MINT transaction (vesting continuations copy both verbatim, so
// real grants keep matching after every claim). The mock below serves the two
// lookups this needs: the receipt's initial mint tx (Blockfrost-style
// `GET /assets/{unit}` → `initial_mint_tx_hash`) and that tx's outputs
// (`fetchUTxOs`). Adapt the mock if the fix uses another lookup, but keep both
// scenarios.

import { serializeData, type UTxO } from "@meshsdk/core";
import { vestingDatumToData, type VestingDatum } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { grantReceiptScript, hasBundledBlueprint, OchreClient, vestingScriptHash } from "./contract.js";
import type { OchreDeployment } from "./deployment.js";
import { receiptName } from "./data.js";

const bundled = hasBundledBlueprint();

const VICTIM = "b1".repeat(28); // beneficiary shown the fake grant
const EMPLOYER = "e1".repeat(28);
const VESTING_ADDR = "addr_test1wqfake-vesting-address-for-mock";

function deployment(): OchreDeployment {
  const params = {
    vestingHash: vestingScriptHash(),
    settingsPolicyId: "aa".repeat(28),
    settingsTokenName: "73657474696e6773",
    lovelaceCap: 5_000_000,
    minRecoveryGapMs: 2_592_000_000,
  };
  return {
    network: "preprod",
    networkId: 0,
    library: { aiken: "v0.2.0", meshjs: "0.2.0" },
    vesting: { scriptHash: params.vestingHash, address: VESTING_ADDR },
    settings: {
      policyId: params.settingsPolicyId,
      tokenName: params.settingsTokenName,
      address: "addr_test1wqfake-settings",
      seed: { txHash: "00".repeat(32), outputIndex: 0 },
      adminKeyHash: "ad".repeat(28),
      applyDelayMs: 86_400_000,
    },
    receipt: {
      policyId: grantReceiptScript(params).policyId,
      lovelaceCap: params.lovelaceCap,
      minRecoveryGapMs: params.minRecoveryGapMs,
    },
  };
}

function datum(receiptPid: string, receiptHex: string, adaTotal: bigint, t0: number): VestingDatum {
  return {
    beneficiary: { kind: "key", hash: VICTIM },
    locker: { kind: "key", hash: EMPLOYER },
    vesting: [
      { policyId: "", assetName: "", total: adaTotal },
      { policyId: receiptPid, assetName: receiptHex, total: 1n },
    ],
    startTime: t0,
    endTime: t0 + 1_000_000,
    recoveryTime: t0 + 1_000_000 + 2_592_000_000,
  };
}

function utxo(txHash: string, d: VestingDatum, lovelace: bigint, receiptUnit: string): UTxO {
  return {
    input: { txHash, outputIndex: 0 },
    output: {
      address: VESTING_ADDR,
      amount: [
        { unit: "lovelace", quantity: lovelace.toString() },
        { unit: receiptUnit, quantity: "1" },
      ],
      plutusData: serializeData(vestingDatumToData(d)),
    },
  };
}

describe.runIf(bundled)("AUDIT M-3: listGrants and recycled receipts", () => {
  const dep = deployment();
  const pid = dep.receipt.policyId;
  const NOW = 1_800_000_000_000;

  // Genuine grant A: minted in tx a1, then partially claimed; the live UTxO
  // is the continuation in tx a2 (same address + datum, less ada).
  const nameA = receiptName({ txHash: "5a".repeat(32), outputIndex: 0 }, 0);
  const unitA = pid + nameA;
  const datumA = datum(pid, nameA, 100_000_000n, NOW - 500_000);
  const mintOutA = utxo("a1".repeat(32), datumA, 100_000_000n, unitA);
  const liveA = utxo("a2".repeat(32), datumA, 60_000_000n, unitA);

  // Finished grant B: minted in tx b1 with a small, already ended schedule.
  // Its receipt was claimed out, then re-locked by its holder in tx b9 with a
  // fake datum: 1,000,000 ADA "grant" to VICTIM, holding 2 ADA.
  const nameB = receiptName({ txHash: "5b".repeat(32), outputIndex: 0 }, 0);
  const unitB = pid + nameB;
  const mintOutB = utxo("b1".repeat(32), datum(pid, nameB, 1_000_000n, NOW - 9_000_000_000), 3_000_000n, unitB);
  const fakeB = utxo("b9".repeat(32), datum(pid, nameB, 1_000_000_000_000n, NOW - 1_000), 2_000_000n, unitB);

  const mintTx: Record<string, string> = { [unitA]: "a1".repeat(32), [unitB]: "b1".repeat(32) };
  const txOutputs: Record<string, UTxO[]> = {
    ["a1".repeat(32)]: [mintOutA],
    ["a2".repeat(32)]: [liveA],
    ["b1".repeat(32)]: [mintOutB],
    ["b9".repeat(32)]: [fakeB],
  };

  const unsupported = (name: string) => () => {
    throw new Error(`mock provider: ${name} not mocked`);
  };
  const provider = {
    fetchAddressUTxOs: async (address: string) => (address === VESTING_ADDR ? [liveA, fakeB] : []),
    fetchUTxOs: async (hash: string, index?: number) =>
      (txOutputs[hash] ?? []).filter((u) => index === undefined || u.input.outputIndex === index),
    get: async (url: string) => {
      const m = /assets\/([0-9a-f]+)$/.exec(url);
      if (m && mintTx[m[1]]) return { asset: m[1], initial_mint_tx_hash: mintTx[m[1]], quantity: "1" };
      throw new Error(`mock provider: GET ${url} not mocked`);
    },
    fetchAccountInfo: unsupported("fetchAccountInfo"),
    fetchAddressTxs: unsupported("fetchAddressTxs"),
    fetchAssetAddresses: unsupported("fetchAssetAddresses"),
    fetchAssetMetadata: unsupported("fetchAssetMetadata"),
    fetchBlockInfo: unsupported("fetchBlockInfo"),
    fetchCollectionAssets: unsupported("fetchCollectionAssets"),
    fetchProtocolParameters: unsupported("fetchProtocolParameters"),
    fetchTxInfo: unsupported("fetchTxInfo"),
    fetchGovernanceProposal: unsupported("fetchGovernanceProposal"),
    submitTx: unsupported("submitTx"),
  };

  const client = () =>
    new OchreClient({ provider: provider as never, network: "preprod", deployment: dep });

  it("does not list a re-locked (recycled) receipt as a grant", async () => {
    const units = (await client().listGrants({ beneficiary: VICTIM }, NOW)).map((g) => g.receiptUnit);
    expect(units).not.toContain(unitB);
  });

  it("still lists a genuine grant after a partial claim (continuation)", async () => {
    const units = (await client().listGrants({ beneficiary: VICTIM }, NOW)).map((g) => g.receiptUnit);
    expect(units).toContain(unitA);
  });
});
