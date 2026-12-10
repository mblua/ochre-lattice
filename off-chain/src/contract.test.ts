import { resolveScriptHash, serializeData } from "@meshsdk/core";
import { settingsTypedScript, vestingDatumToData, type VestingDatum } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  assertSafeReceiptParams,
  bundledBlueprint,
  computeFee,
  type FeeConfig,
  feeSettingsFromCbor,
  feeSettingsToData,
  findValidator,
  grantBundle,
  grantReceiptScript,
  hasBundledBlueprint,
  minRecoveryTime,
  receiptName,
  vestingDatumFromCbor,
  vestingScriptHash,
} from "./contract.js";

// Pure tests: no wallet, no network. The blueprint is bundled before tests
// run (npm "pretest"), so blueprint tests run only once on-chain is built.
const bundled = hasBundledBlueprint();

const SEED = { txHash: "11".repeat(32), outputIndex: 0 };
const TREASURY =
  "addr_test1qzy77nzzce0t6ygeyn0e2xe0g30qajhhllua7m73e8c024qa98y34td8m2vu6xmjwvscrgpfmfn7lv4c72tzwysve8ssa72js8";
const CONFIG: FeeConfig = { feeBps: 20, flatFeeLovelace: 5_000_000n, treasury: TREASURY };

describe("receipt names", () => {
  it("match the on-chain receipt_name test vectors", () => {
    // Same vectors as on-chain/validators/grant_receipt.test.ak.
    expect(receiptName(SEED, 0)).toBe("dbd5df42b3d4120a9e8f6d3b2eedcdc21ad27cf76e95978564f66f44e0240184");
    expect(receiptName(SEED, 1)).toBe("4a6e3512acbb38a3d6bcf53d5452e11f6b34c30d0405139e3328fd7a63e2d612");
  });
  it("differ per index and per seed", () => {
    expect(receiptName(SEED, 0)).not.toBe(receiptName({ ...SEED, outputIndex: 1 }, 0));
    expect(() => receiptName(SEED, 65_536)).toThrow();
  });
});

describe("fee", () => {
  it("is flat * n + floor(sum ada * bps / 10000)", () => {
    expect(computeFee(CONFIG, [1_000_000_000n])).toBe(5_000_000n + 2_000_000n);
    expect(computeFee(CONFIG, [0n])).toBe(5_000_000n);
    // floor over the batch total, not per grant
    expect(computeFee(CONFIG, [4_999n, 4_999n])).toBe(10_000_000n + 19n);
    expect(computeFee(CONFIG, [])).toBe(0n);
  });
});

describe("recovery time", () => {
  it("is max(end, until) + gap", () => {
    expect(minRecoveryTime(1_000, 500, 10)).toBe(1_010);
    expect(minRecoveryTime(100, 500, 10)).toBe(510);
  });
});

describe("receipt params guard", () => {
  it("refuses unsafe preprod params", () => {
    expect(() => assertSafeReceiptParams({ lovelaceCap: 5_000_000, minRecoveryGapMs: 2_592_000_000 })).not.toThrow();
    expect(() => assertSafeReceiptParams({ lovelaceCap: 5_000_000, minRecoveryGapMs: 1_000 })).toThrow();
    expect(() => assertSafeReceiptParams({ lovelaceCap: 50_000_000, minRecoveryGapMs: 2_592_000_000 })).toThrow();
  });
});

describe("grant bundle", () => {
  const pid = "cc".repeat(28);
  it("sorts ada first, then by policy/name, and adds the receipt", () => {
    const b = grantBundle(
      [
        { unit: "dd".repeat(28) + "544f4b", quantity: 5n },
        { unit: "lovelace", quantity: 7_000_000n },
      ],
      pid,
      "ab",
    );
    expect(b.map((a) => a.policyId)).toEqual(["", pid, "dd".repeat(28)]);
    expect(b[1]).toEqual({ policyId: pid, assetName: "ab", total: 1n });
  });
  it("rejects zero amounts, duplicates and more than 9 assets", () => {
    expect(() => grantBundle([{ unit: "lovelace", quantity: 0n }], pid, "ab")).toThrow();
    expect(() =>
      grantBundle(
        [
          { unit: "lovelace", quantity: 1n },
          { unit: "lovelace", quantity: 1n },
        ],
        pid,
        "ab",
      ),
    ).toThrow();
    const ten = Array.from({ length: 10 }, (_, i) => ({ unit: "dd".repeat(28) + i.toString(16).padStart(2, "0"), quantity: 1n }));
    expect(() => grantBundle(ten, pid, "ab")).toThrow();
  });
});

describe("datum codecs", () => {
  it("round-trip a vesting datum", () => {
    const d: VestingDatum = {
      beneficiary: { kind: "key", hash: "b1".repeat(28) },
      locker: { kind: "script", hash: "e1".repeat(28) },
      vesting: [
        { policyId: "", assetName: "", total: 10_000_000n },
        { policyId: "cc".repeat(28), assetName: "ab", total: 1n },
      ],
      startTime: 1,
      endTime: 2,
      recoveryTime: 3,
    };
    expect(vestingDatumFromCbor(serializeData(vestingDatumToData(d)))).toEqual(d);
  });
  it("round-trip fee settings (current + pending)", () => {
    const next = { ...CONFIG, feeBps: 30 };
    const cbor = serializeData({
      alternative: 0,
      fields: [feeSettingsToData(CONFIG), { alternative: 0, fields: [feeSettingsToData(next)] }, { alternative: 0, fields: [123n] }],
    });
    expect(feeSettingsFromCbor(cbor, 0)).toEqual({ current: CONFIG, next, nextApplyMs: 123 });
  });
});

describe("scripts", () => {
  it("vesting is the library script (hash pinned by @contracts-library/meshjs@0.2.0)", () => {
    expect(vestingScriptHash()).toBe("22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1");
  });
  it.runIf(bundled)("our blueprint's library wrappers compile to the library hashes", () => {
    // The blueprint's own `hash` field (computed by `aiken build`).
    const hash = (suffix: string) => bundledBlueprint!.validators.find((v) => v.title.endsWith(`.${suffix}`))!.hash;
    expect(findValidator(bundledBlueprint!, "grant_receipt.mint").length).toBeGreaterThan(0);
    expect(hash("linear_vesting.spend")).toBe(vestingScriptHash());
    // settings_typed is parameterised; compare the unapplied code hashes.
    expect(hash("settings_typed.spend")).toBe("b3df377092d30f58a764c91a73068dd1b05473daab9449a693a11d0c");
  });
  it.runIf(bundled)("grant_receipt policy id is deterministic in its params", () => {
    const p = {
      vestingHash: vestingScriptHash(),
      settingsPolicyId: "aa".repeat(28),
      settingsTokenName: "73657474696e6773",
      lovelaceCap: 5_000_000,
      minRecoveryGapMs: 2_592_000_000,
    };
    const a = grantReceiptScript(p);
    expect(a.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(grantReceiptScript(p).policyId).toBe(a.policyId);
    expect(grantReceiptScript({ ...p, minRecoveryGapMs: 1 }).policyId).not.toBe(a.policyId);
  });
  it("library settingsTypedScript applies params (sanity)", () => {
    const s = settingsTypedScript({
      seedUtxo: SEED,
      proposeAuth: { kind: "key", hash: "aa".repeat(28) },
      applyAuth: { kind: "key", hash: "aa".repeat(28) },
      applyDelay: 1000,
      settingsTokenName: "73657474696e6773",
    });
    expect(resolveScriptHash(s.code, s.version)).toMatch(/^[0-9a-f]{56}$/);
  });
});
