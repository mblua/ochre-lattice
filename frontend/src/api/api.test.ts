import { describe, expect, it } from "vitest";
import { addressFromKeyHash, checkBeneficiaryAddress, paymentKeyHash, toBech32 } from "../wallet/address";
import { demoWallet, walletRewardAddress } from "../wallet/cip30";
import { createMockApi } from "./mock";
import type { GrantInput } from "./types";
import { grantProblems, MIN_RECOVERY_GAP_MS, minRecoveryTime, TX_WINDOW_MS } from "./validate";

const BEN_KEY = "ab".repeat(28);
const BEN = addressFromKeyHash(BEN_KEY);
const T = 1_800_000_000_000;

const grant = (over: Partial<GrantInput> = {}): GrantInput => ({
  beneficiaryAddress: BEN,
  adaLovelace: 100_000_000n,
  token: null,
  startMs: T + 3_600_000,
  endMs: T + 7_200_000,
  recoveryMs: T + 7_200_000 + MIN_RECOVERY_GAP_MS,
  ...over,
});

describe("addresses", () => {
  it("builds, parses and checks preprod addresses", () => {
    expect(BEN.startsWith("addr_test1")).toBe(true);
    expect(paymentKeyHash(BEN)).toBe(BEN_KEY);
    expect(toBech32(BEN)).toBe(BEN);
    expect(checkBeneficiaryAddress(BEN)).toBeNull();
    expect(checkBeneficiaryAddress("")).not.toBeNull();
    expect(checkBeneficiaryAddress("addr1qxyz")).toMatch(/mainnet/);
    expect(checkBeneficiaryAddress("addr_test1garbage")).not.toBeNull();
  });
});

describe("grantProblems", () => {
  it("accepts a valid grant", () => {
    expect(grantProblems(grant(), T)).toEqual([]);
  });
  it("enforces start < end and the 30-day recovery gap", () => {
    expect(grantProblems(grant({ endMs: T + 3_600_000 }), T).join()).toMatch(/end must be after/);
    expect(grantProblems(grant({ recoveryMs: T + 7_200_000 + MIN_RECOVERY_GAP_MS - 1 }), T).join()).toMatch(/30 days/);
  });
  it("measures the gap from the tx window when the end is in the past", () => {
    expect(minRecoveryTime(T - 1000, T)).toBe(T + TX_WINDOW_MS + MIN_RECOVERY_GAP_MS);
    const past = grant({ startMs: T - 7_200_000, endMs: T - 3_600_000, recoveryMs: T - 3_600_000 + MIN_RECOVERY_GAP_MS });
    expect(grantProblems(past, T).join()).toMatch(/30 days/);
  });
  it("needs some value and a well-formed token", () => {
    expect(grantProblems(grant({ adaLovelace: 0n }), T).join()).toMatch(/Add some ADA/);
    const bad = grant({ token: { policyId: "zz", assetName: "0", quantity: 0n } });
    expect(grantProblems(bad, T)).toHaveLength(3);
  });
});

describe("mock api", () => {
  it("creates grants, lists them for employer and beneficiary, and claims partially", async () => {
    let now = T;
    const api = createMockApi({ now: () => now, latencyMs: 0 });
    const employer = demoWallet();
    const inputs = [grant(), grant({ adaLovelace: 50_000_000n })];
    const [preview] = await api.planGrants(employer, inputs);
    const res = await api.createGrants(employer, inputs, { preview, confirmedReceipts: [], beforeSubmit() {} });
    expect(res.receiptUnits).toHaveLength(2);
    expect(res.feeLovelace).toBe(10_000_000n + 300_000n);

    expect(await api.listGrantsByReceipt(employer)).toHaveLength(2);

    const ben = { ...employer, id: "b", address: BEN, keyHash: BEN_KEY, keyHashes: [BEN_KEY] };
    const mine = (await api.listGrantsForBeneficiary(ben)).filter((g) => g.lockerKeyHash === employer.keyHash);
    expect(mine).toHaveLength(2);

    await expect(api.claim(ben, mine[0])).rejects.toThrow(/Nothing to claim/);
    now = T + 5_460_000; // claim lower bound halfway through the schedule
    await api.claim(ben, mine[0]);
    const after = (await api.listGrantsByReceipt(employer)).find((g) => g.receiptUnit === mine[0].receiptUnit)!;
    expect(after.assets[0].locked).toBe(50_000_000n);
    await expect(api.claim(employer, after)).rejects.toThrow(/Only the beneficiary/);
  });
  it("keeps a small ADA top-up through a partial token claim and releases it on close", async () => {
    let now = T;
    const api = createMockApi({ now: () => now, latencyMs: 0 });
    const wallet = demoWallet();
    const input = grant({
      beneficiaryAddress: wallet.address,
      adaLovelace: 2_000_000n,
      token: { policyId: "cd".repeat(28), assetName: "01", quantity: 10n },
    });
    const [preview] = await api.planGrants(wallet, [input]);
    await api.createGrants(wallet, [input], { preview, confirmedReceipts: [], beforeSubmit() {} });
    const current = async () => (await api.listGrantsByReceipt(wallet))[0];
    expect((await current()).assets[0]).toMatchObject({ total: 2_000_000n, locked: 3_000_000n });
    now = T + 5_460_000;
    await api.claim(wallet, await current());
    expect((await current()).assets.map((a) => a.locked)).toEqual([3_000_000n, 5n]);
    await expect(api.claim(wallet, await current())).rejects.toThrow(/Nothing to claim/);
    now = input.endMs + 60_000;
    await api.claim(wallet, await current());
    expect((await current()).assets.map((a) => a.locked)).toEqual([0n, 0n]);
  });
  it("floors fees per transaction and rejects oversized direct submissions", async () => {
    const api = createMockApi({ now: () => T, latencyMs: 0 });
    const inputs = Array.from({ length: 4 }, () => grant({ adaLovelace: 3_000_499n }));
    const first = await api.planGrants(demoWallet(), inputs.slice(0, 3));
    const plan = await api.planGrants(demoWallet(), inputs);
    expect(first).toHaveLength(1);
    expect(plan.map((b) => b.count)).toEqual([3, 1]);
    expect(plan.map((b) => b.feeLovelace)).toEqual([15_018_002n, 5_006_000n]);
    expect(plan[0]).toEqual(first[0]);
    await expect(api.createGrants(demoWallet(), inputs, {
      preview: plan[0], confirmedReceipts: [], beforeSubmit() {},
    })).rejects.toThrow(/At most 3/);
  });
});

describe("walletKeyHashes", () => {
  it("puts the change key first, adds used-address keys, skips junk and duplicates", async () => {
    const { walletKeyHashes } = await import("../wallet/cip30");
    const A = "ab".repeat(28);
    const B = "cd".repeat(28);
    const api = { getUsedAddresses: async () => [addressFromKeyHash(A), addressFromKeyHash(B), "zz-not-an-address"] };
    expect(await walletKeyHashes(api, A)).toEqual([A, B]);
    expect(await walletKeyHashes({}, A)).toEqual([A]);
    expect(await walletKeyHashes({ getUsedAddresses: async () => Promise.reject(new Error("no")) }, A)).toEqual([A]);
  });
});

it("uses a testnet reward address when available and tolerates wallet refusal", async () => {
  const reward = "e0" + "ab".repeat(28);
  expect(await walletRewardAddress({ getRewardAddresses: async () => ["bad", reward] })).toBe(reward);
  expect(await walletRewardAddress({ getRewardAddresses: async () => { throw new Error("denied"); } })).toBeUndefined();
  expect(await walletRewardAddress({})).toBeUndefined();
});
