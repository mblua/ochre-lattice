import { vestingScript } from "@contracts-library/meshjs";
import { TxBuildError, type TxWallet } from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";
import { checkGrantBudget } from "./budget.js";
import { MAX_GRANTS_PER_TX, OchreClient, type GrantInput } from "./contract.js";

const limits = { maxTxSize: 1000, maxTxExMem: "1000", maxTxExSteps: "1000", coinsPerUtxoSize: 4310 };
const signedSize900 = {
  tx: "00".repeat(790),
  signers: { keyHashes: ["11".repeat(28)], byronAddresses: [], nativeScripts: [], keys: [] },
  exUnits: { mem: 900n, steps: 900n },
};

describe("budget before signing", () => {
  it("allows exactly 90% including witnesses, rejects one more byte or another key", () => {
    checkGrantBudget(signedSize900, limits);
    expect(() => checkGrantBudget({ ...signedSize900, tx: signedSize900.tx + "00" }, limits)).toThrow(/bytes/);
    const signers = { ...signedSize900.signers, keyHashes: ["11".repeat(28), "22".repeat(28)] };
    expect(() => checkGrantBudget({ ...signedSize900, signers }, limits)).toThrow(/bytes/);
  });

  it("checks both dimensions of execution and fails closed on missing limits", () => {
    const check = (mem: bigint, steps: bigint) => checkGrantBudget({ ...signedSize900, exUnits: { mem, steps } }, limits);
    expect(() => check(901n, 1n)).toThrow(/memory/);
    expect(() => check(1n, 901n)).toThrow(/CPU steps/);
    expect(() => check(0n, 1n)).toThrow(/Cannot verify/);
    expect(() => checkGrantBudget(signedSize900, { ...limits, maxTxExSteps: "" })).toThrow(/Cannot verify/);
  });
});

const address = "addr_test1qzy77nzzce0t6ygeyn0e2xe0g30qajhhllua7m73e8c024qa98y34td8m2vu6xmjwvscrgpfmfn7lv4c72tzwysve8ssa72js8";
const wallet = {} as TxWallet;
const grant: GrantInput = {
  beneficiary: address,
  assets: [{ unit: "lovelace", quantity: 10_000_499n }],
  startTime: 1_900_000_000_000, endTime: 1_910_000_000_000,
};

// Real output, mint and fee construction, deterministic wallet, provider and balancer.
function fixture() {
  const input = { address, txHash: "11".repeat(32), outputIndex: 0, value: { lovelace: 500_000_000n } };
  const change = { ...input, txHash: "22".repeat(32) };
  const tx = { ...signedSize900, inputs: [input], change: [change], fee: 200_000n, sign: vi.fn() };
  const build = vi.fn(async () => tx);
  const settings = {
    current: { feeBps: 20, flatFeeLovelace: 5_000_000n, treasury: address },
    utxo: { ...input, txHash: "33".repeat(32) },
  };
  const readFeeSettings = vi.fn(async () => settings);
  const client: OchreClient = Object.assign(Object.create(OchreClient.prototype), {
    deployment: { receipt: { lovelaceCap: 5_000_000, minRecoveryGapMs: 2_592_000_000 }, vesting: { address } },
    receipt: { policyId: "44".repeat(28), ...vestingScript() },
    txTtlMs: 60_000,
    builder: { readPayer: async () => ({ changeAddress: address, utxos: [input] }), build },
    provider: { fetchProtocolParameters: async () => limits },
    readFeeSettings,
  });
  return { client, build, tx, settings, readFeeSettings };
}

describe("grant batches", () => {
  it("splits at the cap, reads active settings and rounds per transaction", async () => {
    const { client, tx, readFeeSettings, settings } = fixture();
    const grants = Array(MAX_GRANTS_PER_TX + 1).fill(grant);
    await expect(client.createGrants(wallet, grants)).rejects.toThrow(/planGrants/);
    readFeeSettings.mockResolvedValueOnce(settings).mockResolvedValueOnce({
      ...settings, current: { ...settings.current, feeBps: 30 },
    });
    const plan = await client.planGrants(wallet, grants);
    expect(plan.map(b => b.receiptUnits.length)).toEqual([3, 1]);
    expect(new Set(plan.flatMap(b => b.receiptUnits)).size).toBe(4);
    expect(plan.map(b => b.fee)).toEqual([15_060_002n, 5_030_001n]);
    expect(plan.map(b => b.lockedLovelace)).toEqual([30_001_497n, 10_000_499n]);
    expect(tx.sign).not.toHaveBeenCalled();
  });

  it("shrinks a prefix after Mesh or safety margin refusals and preserves the tail", async () => {
    const { client, build, tx } = fixture();
    build.mockRejectedValueOnce(new TxBuildError("TX_TOO_LARGE", "too large", {
      details: { cause: "parts", size: 1100, maxTxSize: 1000 },
    })).mockResolvedValueOnce({ ...tx, exUnits: { mem: 901n, steps: 1n } });
    const plan = await client.planGrants(wallet, [grant, grant, grant]);
    expect(plan.map(b => b.receiptUnits.length)).toEqual([1, 2]);
    expect(plan.map(b => b.fee)).toEqual([5_020_000n, 10_040_001n]);
    expect(tx.sign).not.toHaveBeenCalled();
  });

  it("identifies an oversized individual grant and propagates unrelated failures unchanged", async () => {
    const { client, build, tx } = fixture();
    build.mockResolvedValueOnce(tx).mockResolvedValueOnce({ ...tx, tx: "00".repeat(1000) });
    await expect(client.planGrants(wallet, Array(4).fill(grant))).rejects.toThrow(/Grant 4 cannot fit.*bytes/);
    const offline = new Error("Provider offline");
    build.mockRejectedValueOnce(offline);
    await expect(client.planGrants(wallet, [grant, grant])).rejects.toBe(offline);
    expect(build).toHaveBeenCalledTimes(3);
    expect(tx.sign).not.toHaveBeenCalled();
  });
});

describe("interrupted grant submissions", () => {
  const hash = "ab".repeat(32);

  it("requires inclusion and validity, or all expected outputs on Yaci", async () => {
    const { client } = fixture();
    const { receiptUnits } = await client.createGrants(wallet, [grant, grant]);
    const fetchTxInfo = vi.fn().mockResolvedValue({ hash, blockHeight: 5 });
    const fetchUTxOs = vi.fn().mockResolvedValue(receiptUnits.map(unit => ({
      input: { txHash: hash }, output: { address, amount: [{ unit, quantity: "1" }] },
    })));
    Object.assign(client.provider, { fetchTxInfo, fetchUTxOs });
    client.deployment.network = "preprod";
    expect(await client.grantStatus(hash, receiptUnits)).toBe("pending");
    expect(fetchUTxOs).not.toHaveBeenCalled();
    client.deployment.network = "devnet";
    fetchUTxOs.mockResolvedValueOnce([]);
    expect(await client.grantStatus(hash, receiptUnits)).toBe("pending");
    expect(await client.grantStatus(hash, receiptUnits)).toBe("confirmed");
    expect(await client.grantStatus(hash, [...receiptUnits, "missing"])).toBe("pending");
    fetchTxInfo.mockResolvedValueOnce({ hash, block: "block", validContract: false });
    expect(await client.grantStatus(hash, receiptUnits)).toBe("failed");
    fetchTxInfo.mockResolvedValueOnce({ hash, block: "block", validContract: true });
    expect(await client.grantStatus(hash, receiptUnits)).toBe("confirmed");
  });

  it("only releases a missing submission after expiry with the same unspent seed", async () => {
    const { client } = fixture();
    const { receiptUnits, seed } = await client.createGrants(wallet, [grant]);
    const recovery = { seed, address, invalidHereafter: 100 };
    const fetchTxInfo = vi.fn().mockRejectedValue('{"status":404}');
    const fetchLatestBlock = vi.fn().mockResolvedValueOnce({ slot: "219" }).mockResolvedValue({ slot: "220" });
    const fetchAddressUTxOs = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ input: seed }]);
    Object.assign(client.provider, { fetchTxInfo, fetchLatestBlock, fetchAddressUTxOs });
    const check = () => client.grantStatus(hash, receiptUnits, recovery);
    expect(await check()).toBe("pending");
    expect(fetchAddressUTxOs).not.toHaveBeenCalled();
    expect(await check()).toBe("pending");
    expect(await check()).toBe("failed");
    expect(await client.grantStatus(hash, ["other"], recovery)).toBe("pending");
    fetchTxInfo.mockRejectedValueOnce(new Error("Offline"));
    await expect(check()).rejects.toThrow(/Offline/);
  });
});
