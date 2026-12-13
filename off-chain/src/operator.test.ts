import { customNetwork, type TxWallet } from "@meshsdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type Grant, hasBundledBlueprint, keyHashOf, OchreClient } from "./contract.js";
import deployment from "../../deployments/preprod.json" with { type: "json" };

// Offline only. Use a local clock with non-default slots and no live provider.
const network = customNetwork({ name: "devnet", systemStart: 1_000, slotLengthMs: 2_000, epochLength: 432_000 });
const locker = "addr_test1qzy77nzzce0t6ygeyn0e2xe0g30qajhhllua7m73e8c024qa98y34td8m2vu6xmjwvscrgpfmfn7lv4c72tzwysve8ssa72js8";
const wallet = {} as TxWallet;

function fixture(recoveryTime = 5_000) {
  const client = new OchreClient({
    network,
    provider: {} as never,
    deployment: { ...deployment, network: "devnet", networkId: 0 },
  });
  const receiptUnit = client.receipt.policyId + "01".repeat(32);
  const token = "ab".repeat(28) + "ff";
  const amount = [
    { unit: "lovelace", quantity: "3000000" },
    { unit: token, quantity: "9007199254740993" },
    { unit: receiptUnit, quantity: "1" },
  ];
  const grant = {
    receiptUnit,
    utxo: {
      input: { txHash: "11".repeat(32), outputIndex: 0 },
      output: { address: client.vestingAddress, amount, plutusData: "d87980" },
    },
    datum: {
      startTime: 1_000, endTime: 2_000, recoveryTime,
      locker: { kind: "key", hash: keyHashOf(locker) },
    },
  } as Grant;
  vi.spyOn(client, "findGrant").mockResolvedValue(grant);
  vi.spyOn(client.builder, "readPayer").mockResolvedValue({ changeAddress: locker, utxos: [] });
  const build = vi.spyOn(client.builder, "build").mockResolvedValue({} as never);
  return { client, build, receiptUnit, token };
}

afterEach(() => vi.restoreAllMocks());

describe.runIf(hasBundledBlueprint())("operator safeguards", () => {
  it.each([4_999, 5_000, 5_001, 6_999])("cannot recover at %i ms before the first legal slot", async (now) => {
    const { client, build, receiptUnit } = fixture();
    vi.spyOn(Date, "now").mockReturnValue(now);
    await expect(client.recover(wallet, receiptUnit)).rejects.toThrow(/Cannot recover/);
    expect(build).not.toHaveBeenCalled();
  });

  it.each([5_000, 5_500])("uses the first slot strictly after %i and previews the entire live UTxO", async (deadline) => {
    const { client, build, receiptUnit, token } = fixture(deadline);
    vi.spyOn(Date, "now").mockReturnValue(7_000);
    const result = await client.recover(wallet, receiptUnit);
    expect(build.mock.calls[0][0]).toContainEqual({ kind: "validity", from: 7_000 });
    expect(result.destination).toBe(locker);
    expect(result.assets).toEqual([
      { unit: "lovelace", quantity: 3_000_000n },
      { unit: token, quantity: 9_007_199_254_740_993n },
      { unit: receiptUnit, quantity: 1n },
    ]);
  });

  it.each(["", "yes", "ff".repeat(28)])("requires the exact Settings policy ID (%s)", async (answer) => {
    const { client, build } = fixture();
    await expect(client.closeSettings(wallet, answer)).rejects.toThrow(/exact Settings policy ID/);
    expect(client.builder.readPayer).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });
});
