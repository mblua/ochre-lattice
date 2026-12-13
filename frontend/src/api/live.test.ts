/* eslint-disable @typescript-eslint/no-explicit-any */
import { TxPlanError } from "@meshsdk/core";
import { computeFee as clientComputeFee, type Grant as ClientGrant, type OchreDeployment } from "ochre-lattice-off-chain";
import { describe, expect, it, vi } from "vitest";
import { computeFee } from "../lib/fee";
import { addressFromKeyHash } from "../wallet/address";
import { demoWallet, type ConnectedWallet } from "../wallet/cip30";
import { createLiveApiFromClient, findDeployment, fromClientGrant, toClientInput, walletError, type ClientLike } from "./live";
import { CONFIRM_TIMEOUT_MS, TxNotConfirmedError, type GrantInput } from "./types";
import { MIN_RECOVERY_GAP_MS } from "./validate";

const BEN_KEY = "ab".repeat(28);
const EMP_KEY = "cd".repeat(28);
const POLICY = "ee".repeat(28);
const TOKEN = "11".repeat(28);
const RECEIPT = "77".repeat(28) + "99".repeat(32);

const input = (over: Partial<GrantInput> = {}): GrantInput => {
  const t = Date.now();
  return {
    beneficiaryAddress: addressFromKeyHash(BEN_KEY),
    adaLovelace: 100_000_000n,
    token: { policyId: TOKEN, assetName: "4f43", quantity: 500n },
    startMs: t + 3_600_000,
    endMs: t + 7_200_000,
    recoveryMs: t + 7_200_000 + MIN_RECOVERY_GAP_MS + 3_600_000,
    ...over,
  };
};

const rawGrant = (txHash = "aa".repeat(32)): ClientGrant =>
  ({
    utxo: { input: { txHash, outputIndex: 1 }, output: { address: "addr_test1x", amount: [] } },
    receiptUnit: RECEIPT,
    datum: {
      beneficiary: { kind: "key", hash: BEN_KEY },
      locker: { kind: "key", hash: EMP_KEY },
      vesting: [],
      startTime: 1000,
      endTime: 2000,
      recoveryTime: 3000,
    },
    assets: [
      { unit: "lovelace", total: 10n, locked: 6n, vested: 5n, claimable: 1n },
      { unit: POLICY + "4f43", total: 4n, locked: 4n, vested: 2n, claimable: 2n },
    ],
  }) as unknown as ClientGrant;

const settings = { txHash: "ab".repeat(32), outputIndex: 1 };
const preview = {
  settingsRef: `${settings.txHash}#1`, count: 1, feeLovelace: 5_200_000n,
  lockedLovelace: 100_000_000n, networkFee: 250_000n,
};
const approval = { preview, confirmedReceipts: [], beforeSubmit() {} };

function fakeClient(over: Partial<ClientLike> = {}) {
  const tx = {
    referenceInputs: [settings],
    inputs: [{ txHash: "00", outputIndex: 0, address: "payer" }],
    validity: { invalidHereafter: 1234 },
    sign: vi.fn(async () => {}),
    submit: vi.fn(async () => "x"),
    awaitInclusion: vi.fn(async (_o?: { timeoutMs?: number }) => ({ txHash: "f0".repeat(32) })),
    txHash: "f0".repeat(32),
  };
  const built = {
    tx, receiptUnits: [RECEIPT], fee: preview.feeLovelace, seed: { txHash: "00", outputIndex: 0 },
    lockedLovelace: preview.lockedLovelace, networkFee: preview.networkFee,
  };
  const client = {
    grantStatus: vi.fn(async () => "pending"),
    planGrants: vi.fn(async () => [built]),
    readFeeSettings: vi.fn(async () => ({
      utxo: { input: settings },
      current: { feeBps: 20, flatFeeLovelace: 5_000_000n, treasury: "addr_test1t" },
      next: null,
      nextApplyMs: null,
    })),
    minRecoveryTime: vi.fn((end: number, now: number = Date.now()) => Math.max(end, now + 600_000) + MIN_RECOVERY_GAP_MS),
    createGrants: vi.fn(async () => built),
    listGrants: vi.fn(async () => [rawGrant()]),
    findGrant: vi.fn(async () => rawGrant("bb".repeat(32))),
    claim: vi.fn(async () => tx),
    ...over,
  };
  type AnyMock = ReturnType<typeof vi.fn<(...args: any[]) => any>>;
  return { client: client as unknown as ClientLike, raw: client as unknown as Record<keyof ClientLike, AnyMock>, tx };
}

const wallet = (keyHash: string): ConnectedWallet => ({
  id: "eternl",
  name: "Eternl",
  api: { getNetworkId: async () => 0, getChangeAddress: async () => "", getUtxos: async () => [], signTx: async () => "" },
  address: addressFromKeyHash(keyHash),
  keyHash,
  keyHashes: [keyHash],
});

describe("mapping to/from the off-chain client", () => {
  it("maps a form grant to client assets (ADA + token unit)", () => {
    const c = toClientInput(input());
    expect(c.assets).toEqual([
      { unit: "lovelace", quantity: 100_000_000n },
      { unit: TOKEN + "4f43", quantity: 500n },
    ]);
    expect(toClientInput(input({ adaLovelace: 0n })).assets).toHaveLength(1);
  });
  it("maps a client grant to the UI grant", () => {
    const g = fromClientGrant(rawGrant());
    expect(g).toMatchObject({ receiptUnit: RECEIPT, beneficiaryKeyHash: BEN_KEY, lockerKeyHash: EMP_KEY, startMs: 1000, endMs: 2000, recoveryMs: 3000 });
    expect(g.utxo).toEqual({ txHash: "aa".repeat(32), outputIndex: 1 });
    expect(g.assets).toEqual([
      { policyId: "", assetName: "", total: 10n, locked: 6n },
      { policyId: POLICY, assetName: "4f43", total: 4n, locked: 4n },
    ]);
    expect(g.beneficiaryAddress).toBeUndefined();
  });
  it("retains actual unscheduled lovelace on a token-only output", () => {
    const raw = rawGrant();
    raw.assets = raw.assets.slice(1);
    raw.utxo.output = { address: "test", amount: [{ unit: "lovelace", quantity: "2100000" }] };
    expect(fromClientGrant(raw).assets[0]).toEqual({ policyId: "", assetName: "", total: 0n, locked: 2_100_000n });
  });
  it("our fee math equals the off-chain computeFee", () => {
    const cfg = { feeBps: 20, flatFeeLovelace: 5_000_000n, treasury: "t" };
    for (const totals of [[100_000_000n], [2499n, 2499n, 2499n], [0n], [1n, 7_777_777n]]) {
      expect(computeFee(totals, cfg).total).toBe(clientComputeFee(cfg, totals));
    }
  });
});

describe("findDeployment", () => {
  const d = { network: "preprod", networkId: 0 } as OchreDeployment;
  it("finds deployments/preprod.json", () => {
    expect(findDeployment("preprod", { "../../../deployments/preprod.json": d })).toBe(d);
  });
  it("explains a missing or wrong file", () => {
    expect(() => findDeployment("preprod", {})).toThrow(/not deployed to preprod yet/);
    expect(() => findDeployment("preprod", { "../x/preprod.json": { ...d, networkId: 1 } as OchreDeployment })).toThrow(/networkId 1/);
  });
});

describe("live api over a fake client", () => {
  it("creates grants: validates, signs, submits, returns hash + receipts + fee", async () => {
    const { client, raw, tx } = fakeClient();
    const api = createLiveApiFromClient(client);
    const [quote] = await api.planGrants(wallet(EMP_KEY), [input()]);
    expect(quote).toEqual(preview);
    expect(tx.sign).not.toHaveBeenCalled();
    const beforeSubmit = vi.fn();
    const res = await api.createGrants(wallet(EMP_KEY), [input()], { ...approval, preview: quote, beforeSubmit });
    expect(beforeSubmit).toHaveBeenCalledWith(res);
    expect(tx.sign).toHaveBeenCalledBefore(beforeSubmit);
    expect(beforeSubmit).toHaveBeenCalledBefore(tx.submit);
    expect(res).toEqual({
      txHash: tx.txHash, receiptUnits: [RECEIPT], feeLovelace: 5_200_000n,
      lockedLovelace: 100_000_000n, networkFee: 250_000n,
      recovery: { seed: { txHash: "00", outputIndex: 0 }, address: "payer", invalidHereafter: 1234 },
    });
    expect(tx.sign).toHaveBeenCalledOnce();
    expect(tx.submit).toHaveBeenCalledOnce();
    expect(raw.createGrants.mock.calls[0][1][0].beneficiary).toBe(addressFromKeyHash(BEN_KEY));
  });
  it.each([
    { settingsRef: "old#1" }, { networkFee: 1n }, { feeLovelace: 1n }, { lockedLovelace: 1n }, { count: 2 },
  ])("requires a new review when the approved quote is stale (%o)", async (change) => {
    const { client, tx } = fakeClient();
    const api = createLiveApiFromClient(client);
    await expect(api.createGrants(wallet(EMP_KEY), [input()], {
      ...approval, preview: { ...preview, ...change },
    })).rejects.toThrow(/changed/);
    expect(tx.sign).not.toHaveBeenCalled();
  });

  it("rejects a reused receipt and a settings change during the rebuild", async () => {
    const { client, tx } = fakeClient();
    const api = createLiveApiFromClient(client);
    await expect(api.createGrants(wallet(EMP_KEY), [input()], {
      ...approval, confirmedReceipts: [RECEIPT],
    })).rejects.toThrow(/wallet has not refreshed/);
    tx.referenceInputs = [{ ...settings, outputIndex: 2 }];
    await expect(api.createGrants(wallet(EMP_KEY), [input()], approval)).rejects.toThrow(/changed during/);
    expect(tx.sign).not.toHaveBeenCalled();
  });

  it("does not submit on wallet rejection or failed persistence", async () => {
    const { client, tx } = fakeClient();
    const api = createLiveApiFromClient(client);
    const beforeSubmit = vi.fn(() => { throw new Error("storage full"); });
    const send = () => api.createGrants(wallet(EMP_KEY), [input()], { ...approval, beforeSubmit });
    tx.sign.mockRejectedValueOnce(new TxPlanError("SIGN_DECLINED", "declined"));
    await expect(send()).rejects.toThrow("You declined the signature in your wallet.");
    expect(beforeSubmit).not.toHaveBeenCalled();
    await expect(send()).rejects.toThrow("storage full");
    expect(tx.submit).not.toHaveBeenCalled();
  });

  it("checks the chain after a reload even without an in-memory transaction", async () => {
    const { client, raw, tx } = fakeClient();
    const result = await createLiveApiFromClient(client).createGrants(wallet(EMP_KEY), [input()], approval);
    const api = createLiveApiFromClient(client);
    expect(await api.grantStatus(result)).toBe("pending");
    expect(raw.grantStatus).toHaveBeenCalledWith(tx.txHash, [RECEIPT], result.recovery);
    expect(tx.awaitInclusion).not.toHaveBeenCalled();
  });

  it("rejects a recovery time below the client's minimum before building", async () => {
    const { client, raw } = fakeClient();
    const api = createLiveApiFromClient(client);
    const g = input();
    await expect(api.createGrants(wallet(EMP_KEY), [{ ...g, recoveryMs: g.endMs + 1000 }], approval)).rejects.toThrow(/30 days/);
    expect(raw.createGrants).not.toHaveBeenCalled();
  });
  it("refuses the demo wallet", async () => {
    const api = createLiveApiFromClient(fakeClient().client);
    await expect(api.listGrantsForBeneficiary(demoWallet())).rejects.toThrow(/demo wallet/);
  });
  it("claims with the grant seen in the list; re-finds it when the UTxO moved", async () => {
    const { client, raw } = fakeClient();
    const api = createLiveApiFromClient(client);
    const [g] = await api.listGrantsForBeneficiary(wallet(BEN_KEY));
    await api.claim(wallet(BEN_KEY), g);
    expect(raw.claim.mock.calls[0][1].utxo.input.txHash).toBe("aa".repeat(32));
    expect(raw.findGrant).not.toHaveBeenCalled();
    await api.claim(wallet(BEN_KEY), g); // cache dropped after a claim
    expect(raw.findGrant).toHaveBeenCalledOnce();
    expect(raw.claim.mock.calls[1][1].utxo.input.txHash).toBe("bb".repeat(32));
  });
  it("keeps a declined claim out of submission and confirmation and retries the same output", async () => {
    const original = rawGrant();
    const before = structuredClone(original);
    const { client, raw, tx } = fakeClient({ listGrants: async () => [original] });
    const api = createLiveApiFromClient(client);
    const beneficiary = wallet(BEN_KEY);
    const [grant] = await api.listGrantsForBeneficiary(beneficiary);
    tx.sign.mockRejectedValueOnce(new TxPlanError("SIGN_DECLINED", "the signer declined to sign", { cause: { code: 2 } }));

    await expect(api.claim(beneficiary, grant)).rejects.toMatchObject({ message: "You declined the signature in your wallet." });
    expect(tx.submit).not.toHaveBeenCalled();
    await api.awaitConfirmation(tx.txHash); // A rejected signature must not register a pending transaction.
    expect(tx.awaitInclusion).not.toHaveBeenCalled();
    expect(original).toEqual(before);
    expect(grant).toEqual(fromClientGrant(before));

    await expect(api.claim(beneficiary, grant)).resolves.toEqual({ txHash: tx.txHash });
    expect(raw.findGrant).not.toHaveBeenCalled();
    expect(raw.claim.mock.calls[1][1].utxo).toEqual(before.utxo);
    expect(tx.sign).toHaveBeenCalledTimes(2);
    expect(tx.submit).toHaveBeenCalledOnce();
  });
  it("rejects a spent input even if a lagging list restores it to the cache", async () => {
    const { client, raw, tx } = fakeClient();
    const api = createLiveApiFromClient(client);
    const beneficiary = wallet(BEN_KEY);
    const [grant] = await api.listGrantsForBeneficiary(beneficiary);
    const { txHash } = await api.claim(beneficiary, grant);
    await api.awaitConfirmation(txHash);
    const [stale] = await api.listGrantsForBeneficiary(beneficiary);
    await expect(api.claim(beneficiary, stale)).rejects.toThrow(/already submitted/);
    expect(tx.sign).toHaveBeenCalledOnce();
    raw.listGrants.mockResolvedValueOnce([rawGrant(txHash)]);
    const [continuation] = await api.listGrantsForBeneficiary(beneficiary);
    await api.claim(beneficiary, continuation);
    expect(raw.claim.mock.calls[1][1].utxo.input).toEqual(continuation.utxo);
  });
  it("allows a cancelled signature to retry and guards the input during signing", async () => {
    const { client, tx } = fakeClient();
    const api = createLiveApiFromClient(client);
    const beneficiary = wallet(BEN_KEY);
    const [grant] = await api.listGrantsForBeneficiary(beneficiary);
    tx.sign.mockRejectedValueOnce({ code: 2 });
    const cancelled = api.claim(beneficiary, grant);
    await expect(api.claim(beneficiary, grant)).rejects.toThrow(/already submitted/);
    await expect(cancelled).rejects.toThrow(/declined/);
    await api.claim(beneficiary, grant);
    expect(tx.sign).toHaveBeenCalledTimes(2);
    expect(tx.submit).toHaveBeenCalledOnce();
  });
  it("keeps an uncertain submission guarded until a script failure releases the input", async () => {
    const { client, tx } = fakeClient();
    const api = createLiveApiFromClient(client);
    const beneficiary = wallet(BEN_KEY);
    const [grant] = await api.listGrantsForBeneficiary(beneficiary);
    const { txHash } = await api.claim(beneficiary, grant);
    tx.awaitInclusion.mockRejectedValueOnce({ code: "CONFIRM_TIMEOUT" }).mockRejectedValueOnce({ code: "SCRIPT_FAILED" });
    await expect(api.awaitConfirmation(txHash)).rejects.toBeInstanceOf(TxNotConfirmedError);
    const [same] = await api.listGrantsForBeneficiary(beneficiary);
    await expect(api.claim(beneficiary, same)).rejects.toThrow(/already submitted/);
    await expect(api.awaitConfirmation(txHash)).rejects.toThrow(/collateral/);
    await api.claim(beneficiary, same);
    expect(tx.submit).toHaveBeenCalledTimes(2);
  });
  it("lists by every wallet key (multi-address wallets), with one scan", async () => {
    const { client, raw } = fakeClient();
    const api = createLiveApiFromClient(client);
    const other = "99".repeat(28);
    expect(await api.listGrantsForBeneficiary(wallet(other))).toHaveLength(0);
    const multi = { ...wallet(other), keyHashes: [other, BEN_KEY] };
    expect(await api.listGrantsForBeneficiary(multi)).toHaveLength(1);
    expect(await api.listGrantsByReceipt({ ...wallet(other), keyHashes: [other, EMP_KEY] })).toHaveLength(1);
    expect(raw.listGrants).toHaveBeenCalledTimes(3);
    expect(raw.listGrants.mock.calls[0][0]).toEqual({});
    const [g] = await api.listGrantsForBeneficiary(multi);
    await api.claim(multi, g); // beneficiary key is a non-change key of this wallet
    expect(raw.claim).toHaveBeenCalledOnce();
  });
  it("only the beneficiary may claim; gone grants explain themselves", async () => {
    const api = createLiveApiFromClient(fakeClient().client);
    const [g] = await api.listGrantsByReceipt(wallet(EMP_KEY));
    await expect(api.claim(wallet(EMP_KEY), g)).rejects.toThrow(/Only the beneficiary/);
    const gone = createLiveApiFromClient(fakeClient({ findGrant: async () => undefined }).client);
    await expect(gone.claim(wallet(BEN_KEY), g)).rejects.toThrow(/no longer on chain/);
  });
  it("waits for the block for its own txs only, and explains timeouts and script failures", async () => {
    const { client, tx } = fakeClient();
    const api = createLiveApiFromClient(client);
    await api.awaitConfirmation("ab".repeat(32)); // unknown tx: nothing to wait for
    expect(tx.awaitInclusion).not.toHaveBeenCalled();
    const { txHash } = await api.createGrants(wallet(EMP_KEY), [input()], approval);
    await api.awaitConfirmation(txHash);
    expect(tx.awaitInclusion).toHaveBeenCalledWith({ timeoutMs: CONFIRM_TIMEOUT_MS });
    await api.awaitConfirmation(txHash); // confirmed txs are forgotten
    expect(tx.awaitInclusion).toHaveBeenCalledOnce();

    tx.awaitInclusion.mockRejectedValueOnce(Object.assign(new Error("t"), { code: "CONFIRM_TIMEOUT" }));
    await api.createGrants(wallet(EMP_KEY), [input()], approval);
    await expect(api.awaitConfirmation(txHash)).rejects.toBeInstanceOf(TxNotConfirmedError);
    tx.awaitInclusion.mockRejectedValueOnce(Object.assign(new Error("s"), { code: "SCRIPT_FAILED" }));
    await expect(api.awaitConfirmation(txHash)).rejects.toThrow(/collateral/);
  });
  it("turns CIP-30 errors into readable messages", () => {
    expect(walletError({ code: 2, info: "user declined sign tx" }).message).toBe("You declined the signature in your wallet.");
    expect(walletError({ code: -1, info: "boom" }).message).toBe("boom");
    const failure = new TxPlanError("SIGNER_FAILED", "request cancelled by service", { details: { reason: "error" } });
    expect(walletError(failure)).toBe(failure);
  });
});

describe("real OchreClient (only when the blueprint is bundled: run the root `just build` first)", async () => {
  const lib = await import("ochre-lattice-off-chain");
  it.skipIf(!lib.hasBundledBlueprint())("constructs with a deployment and drives the adapter", async () => {
    const receipt = { lovelaceCap: 5_000_000, minRecoveryGapMs: lib.PREPROD_MIN_RECOVERY_GAP_MS };
    const settings = { policyId: "aa".repeat(28), tokenName: "" };
    const policyId = lib.grantReceiptScript({
      vestingHash: lib.vestingScriptHash(),
      settingsPolicyId: settings.policyId,
      settingsTokenName: settings.tokenName,
      ...receipt,
    }).policyId;
    const deployment = {
      network: "preprod",
      networkId: 0,
      library: { aiken: "v0.2.0", meshjs: "0.2.0" },
      vesting: { scriptHash: lib.vestingScriptHash(), address: "addr_test1wvesting" },
      settings: { ...settings, address: "addr_test1wsettings", seed: { txHash: "00".repeat(32), outputIndex: 0 }, adminKeyHash: EMP_KEY, applyDelayMs: 86_400_000 },
      receipt: { policyId, ...receipt },
    } as OchreDeployment;
    const provider = { fetchAddressUTxOs: async () => [] } as unknown as ConstructorParameters<typeof lib.OchreClient>[0]["provider"];
    const client = new lib.OchreClient({ provider, network: "preprod", deployment });
    const api = createLiveApiFromClient(client);
    const end = Date.now() + 3_600_000;
    expect(api.minRecoveryTime(end, Date.now())).toBeGreaterThanOrEqual(end + lib.PREPROD_MIN_RECOVERY_GAP_MS);
    expect(await api.listGrantsForBeneficiary(wallet(BEN_KEY))).toEqual([]);
    await expect(api.readFeeSettings()).rejects.toThrow(/Settings UTxO not found/);
  });
});
