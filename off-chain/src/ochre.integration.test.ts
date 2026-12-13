import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { guard, MeshWallet, mint, output, referenceInput, spend, validity, YaciProvider } from "@meshsdk/core";
import { cancelRedeemer, closeParts, vestingScript, vestingDatumToData, type VestingDatum } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  computeFee,
  type FeeConfig,
  type FeeSettingsView,
  grantBundle,
  hasBundledBlueprint,
  keyHashOf,
  launchOchre,
  mintReceiptsRedeemer,
  OchreClient,
  outRefToData,
  receiptName,
} from "./contract.js";
import { resolveNetwork } from "./node.js";

// End-to-end flow on a real local devnet (Yaci DevKit): launch fee Settings,
// create a batch of grants (lock + fee + receipts), list them, claim, propose
// and apply a fee change, and check the policy rejects bad transactions.
// Runs only when a devnet is up (INDEXER_URL) and the blueprint is bundled;
// `just test` at the root starts an ephemeral devnet for it.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Salaria on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint — build the on-chain component first.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90, ms = 1000): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    try {
      last = await fn();
      if (ok(last)) return last;
    } catch {
      // not indexed yet
    }
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet");
}

async function confirmed(provider: YaciProvider, txHash: string): Promise<void> {
  await poll(() => provider.fetchUTxOs(txHash), (u) => u.length > 0);
}


/** Sign + submit; on refusal, surface the ledger's reason. */
async function send(tx: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string }): Promise<string> {
  await tx.sign();
  try {
    await tx.submit();
  } catch (e: any) {
    const { inspect } = await import("node:util");
    const why = inspect(e, { depth: 6 }).slice(0, 4000);
    throw new Error(`${e?.message}\n${why}`);
  }
  return tx.txHash;
}

/**
 * Fund `address` from the Yaci faucet (amount in ADA). The faucet sometimes
 * answers HTTP 500 "Topup failed" right after the devnet starts, so retry
 * with backoff; then wait until the funds are actually indexed at the address.
 */
async function topup(provider: YaciProvider, address: string, ada: string, tries = 8): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await provider.addressTopup(address, ada);
      return;
    } catch (e) {
      if (i >= tries) throw new Error(`faucet topup of ${ada} ADA failed ${tries} times: ${(e as Error)?.message ?? e}`);
      await wait(3_000 * i);
    }
  }
}

const lovelaceAt = async (provider: YaciProvider, address: string) =>
  (await provider.fetchAddressUTxOs(address)).reduce(
    (s, u) => s + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
    0n,
  );

async function newWallet(provider: YaciProvider, ada: string[]): Promise<{ wallet: MeshWallet; address: string }> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  // One UTxO per topup (a small one serves as collateral); wait for each to land.
  let expected = 0n;
  for (const a of ada) {
    await topup(provider, address, a);
    expected += BigInt(a) * 1_000_000n;
    await poll(() => lovelaceAt(provider, address), (l) => l >= expected);
  }
  return { wallet, address };
}

const ADA = 1_000_000n;
const TTL = 60_000; // inside the devnet's short time horizon
const GAP = 2_592_000_000; // same as preprod (audit condition)
const CAP = 5_000_000;

type FundedWallet = Awaited<ReturnType<typeof newWallet>>;

// Bypass createGrants to vary one condition at a time in the receipt policy.
async function buildGrant(
  client: OchreClient,
  employer: FundedWallet,
  beneficiary: FundedWallet,
  settings: FeeSettingsView,
  o: { feeDelta?: bigint; recoveryDelta?: number; extraLovelace?: bigint; omitSettings?: boolean },
) {
  const payer = await client.builder.readPayer(employer.wallet);
  const seedUtxo = payer.utxos[0];
  const seed = { txHash: seedUtxo.txHash, outputIndex: seedUtxo.outputIndex };
  const t = Date.now();
  const until = t + TTL;
  const name = receiptName(seed, 0);
  const datum: VestingDatum = {
    beneficiary: { kind: "key", hash: keyHashOf(beneficiary.address) },
    locker: { kind: "key", hash: keyHashOf(employer.address) },
    vesting: grantBundle([{ unit: "lovelace", quantity: 10n * ADA }], client.receipt.policyId, name),
    startTime: t,
    endTime: t + 60_000,
    recoveryTime: until + client.deployment.receipt.minRecoveryGapMs + (o.recoveryDelta ?? 0),
  };
  const fee = computeFee(settings.current, [10n * ADA]) + (o.feeDelta ?? 0n);
  return client.builder.build(
    [
      spend.pubKey({ utxo: seedUtxo }),
      !o.omitSettings && referenceInput({ utxo: settings.utxo }),
      output({
        address: client.vestingAddress,
        value: { lovelace: 10n * ADA + (o.extraLovelace ?? 0n), [client.receipt.policyId + name]: 1n },
        datum: { type: "inline", data: vestingDatumToData(datum) },
      }),
      output({ address: settings.current.treasury, value: { lovelace: fee }, datum: { type: "inline", data: outRefToData(seed) } }),
      mint.plutus({
        script: { code: client.receipt.code, version: "V3" },
        redeemer: { data: mintReceiptsRedeemer(seed) },
        assets: { [name]: 1n },
      }),
      validity({ until }),
    ],
    { payer: employer.wallet },
  );
}

function scriptFailure(tag: "SPEND" | "MINT") {
  return {
    code: "EVALUATION_FAILED",
    details: { failures: expect.arrayContaining([expect.objectContaining({ tag })]) },
  };
}

(canRun ? describe : describe.skip)("Salaria on a Yaci devnet", () => {
  it("launch → grants → list → claim → propose/apply fee, and rejects bad txs", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const admin = await newWallet(provider, ["10", "200"]);
    const employer = await newWallet(provider, ["10", "5000"]);
    const beneficiary = await newWallet(provider, ["10", "50"]);
    const treasury = (await newWallet(provider, [])).address;

    // ---- launch fee Settings (admin)
    const fee0: FeeConfig = { feeBps: 20, flatFeeLovelace: 5n * ADA, treasury };
    const applyDelayMs = 20_000;
    const launched = await launchOchre({
      provider,
      network,
      networkName: "devnet",
      networkId: 0,
      adminWallet: admin.wallet,
      feeConfig: fee0,
      applyDelayMs,
      lovelaceCap: CAP,
      minRecoveryGapMs: GAP,
    });
    await send(launched.tx);
    await confirmed(provider, launched.tx.txHash);
    const client = new OchreClient({ provider, network, deployment: launched.deployment, txTtlMs: TTL });
    expect((await client.readFeeSettings()).current).toEqual(fee0);

    // ---- a batch of two grants in one tx
    const now = Date.now();
    const grants = [
      {
        beneficiary: beneficiary.address,
        assets: [{ unit: "lovelace", quantity: 100n * ADA }],
        startTime: now - 120_000,
        endTime: now + 120_000,
      },
      {
        beneficiary: beneficiary.address,
        assets: [{ unit: "lovelace", quantity: 1n * ADA }], // below min-UTxO: floored to 3 ADA locked
        startTime: now,
        endTime: now + 3_600_000,
      },
    ];
    const created = await client.createGrants(employer.wallet, grants);
    expect(created.fee).toBe(computeFee(fee0, [100n * ADA, 1n * ADA]));
    expect(created.fee).toBe(10n * ADA + 202_000n);
    await send(created.tx);
    await confirmed(provider, created.tx.txHash);

    // fee landed at the treasury, tagged with the seed
    const paid = await provider.fetchAddressUTxOs(treasury);
    expect(paid.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity), 0n)).toBe(created.fee);

    // ---- listing: receipt-backed only, per role
    const mine = await client.listGrantsByReceipt(employer.wallet);
    expect(mine.map((g) => g.receiptUnit).sort()).toEqual([...created.receiptUnits].sort());
    const theirs = await client.listGrantsForBeneficiary(beneficiary.wallet);
    expect(theirs).toHaveLength(2);
    expect(await client.listGrantsForBeneficiary(admin.wallet)).toHaveLength(0);

    // ---- negative cases: the policy itself must reject (built by hand)
    const settings = await client.readFeeSettings();
    const badGrant = buildGrant.bind(null, client, employer, beneficiary, settings);
    await expect(badGrant({})).resolves.toBeDefined(); // the hand-built control is valid
    await expect(badGrant({ feeDelta: -1n })).rejects.toThrow();
    await expect(badGrant({ recoveryDelta: -10 * 60_000 })).rejects.toThrow();
    await expect(badGrant({ extraLovelace: BigInt(CAP) })).rejects.toThrow();

    // ---- partial claim by the beneficiary; the receipt stays in the grant
    await wait(15_000);
    const before = (await client.findGrant(created.receiptUnits[0]))!;
    const claim = await client.claim(beneficiary.wallet, before);
    await send(claim);
    await confirmed(provider, claim.txHash);
    const after = await poll(
      () => client.findGrant(created.receiptUnits[0]),
      (g) => g !== undefined && g.utxo.input.txHash === claim.txHash,
    );
    const lockedBefore = before.assets.find((a) => a.unit === "lovelace")!.locked;
    const lockedAfter = after!.assets.find((a) => a.unit === "lovelace")!.locked;
    expect(lockedAfter).toBeLessThan(lockedBefore);
    expect(after!.utxo.output.amount.some((a) => a.unit === created.receiptUnits[0])).toBe(true);

    // ---- fee change: propose (pending), wait apply_delay, apply
    const fee1: FeeConfig = { ...fee0, feeBps: 30, flatFeeLovelace: 4n * ADA };
    const propose = await client.proposeFee(admin.wallet, fee1);
    await send(propose);
    await confirmed(provider, propose.txHash);
    const pending = await poll(() => client.readFeeSettings(), (s) => s.next !== null);
    expect(pending.current).toEqual(fee0);
    expect(pending.next).toEqual(fee1);
    await wait(Math.max(0, pending.nextApplyMs! - Date.now()) + 5_000);
    const apply = await client.applyFee(admin.wallet);
    await send(apply);
    await confirmed(provider, apply.txHash);
    const applied = await poll(() => client.readFeeSettings(), (s) => s.next === null);
    expect(applied.current).toEqual(fee1);

    // ---- a new grant pays the new fee
    const t2 = Date.now();
    const third = await client.createGrants(employer.wallet, [
      { beneficiary: beneficiary.address, assets: [{ unit: "lovelace", quantity: 50n * ADA }], startTime: t2, endTime: t2 + 60_000 },
    ]);
    expect(third.fee).toBe(4n * ADA + 150_000n);
    await send(third.tx);
    await confirmed(provider, third.tx.txHash);
    expect(await client.listGrantsByReceipt(employer.wallet)).toHaveLength(3);

    // ---- provenance through the provider (audit M-3): a fresh client has no
    // cache, so it must look each receipt's mint tx up via YaciProvider.get.
    const fresh = () => new OchreClient({ provider, network, deployment: launched.deployment, txTtlMs: TTL });
    expect((await fresh().listGrantsByReceipt(employer.wallet)).map((g) => g.receiptUnit).sort()).toEqual(
      (await client.listGrantsByReceipt(employer.wallet)).map((g) => g.receiptUnit).sort(),
    );

    // ---- recycled receipt (audit M-3): after grant 0 ends, the beneficiary
    // claims everything (receipt included), re-locks the receipt at the
    // vesting address with a fake datum. It must not be listed.
    const unit0 = created.receiptUnits[0];
    const g0 = (await client.findGrant(unit0))!;
    await wait(Math.max(0, g0.datum.endTime + 65_000 - Date.now())); // claim's validFrom = now - 60 s >= end
    const full = await client.claim(beneficiary.wallet, (await client.findGrant(unit0))!);
    await send(full);
    await confirmed(provider, full.txHash);
    await poll(() => provider.fetchAddressUTxOs(beneficiary.address), (us) => us.some((u) => u.output.amount.some((a) => a.unit === unit0)));
    const t3 = Date.now();
    const fake: VestingDatum = {
      ...g0.datum,
      vesting: [
        { policyId: "", assetName: "", total: 1_000_000n * ADA },
        { policyId: client.receipt.policyId, assetName: unit0.slice(56), total: 1n },
      ],
      startTime: t3,
      endTime: t3 + 3_600_000,
      recoveryTime: t3 + 3_600_000 + GAP,
    };
    const relock = await client.builder.build(
      [
        output({
          address: client.vestingAddress,
          value: { lovelace: 3n * ADA, [unit0]: 1n },
          datum: { type: "inline", data: vestingDatumToData(fake) },
        }),
      ],
      { payer: beneficiary.wallet },
    );
    await send(relock);
    await confirmed(provider, relock.txHash);
    for (const c of [client, fresh()]) {
      const units = (await c.listGrantsForBeneficiary(beneficiary.wallet)).map((g) => g.receiptUnit);
      expect(units).not.toContain(unit0);
      expect(units).toContain(created.receiptUnits[1]);
    }
  }, 900_000);

  it("closes disposable Settings, then recovers a partial grant and claims another", async () => {
    // A separate policy and fresh wallets keep this short gap local to this test.
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const admin = await newWallet(provider, ["10", "200"]);
    const employer = await newWallet(provider, ["10", "20", "500"]);
    const beneficiary = await newWallet(provider, ["10", "50"]);
    const treasury = (await newWallet(provider, [])).address;
    const launched = await launchOchre({
      provider,
      network,
      networkName: "devnet",
      networkId: 0,
      adminWallet: admin.wallet,
      feeConfig: { feeBps: 20, flatFeeLovelace: 5n * ADA, treasury },
      applyDelayMs: 20_000,
      lovelaceCap: CAP,
      minRecoveryGapMs: 10_000,
    });
    await confirmed(provider, await send(launched.tx));
    const client = new OchreClient({ provider, network, deployment: launched.deployment, txTtlMs: TTL });
    const { policyId, tokenName, address } = launched.deployment.settings;
    const settings = await client.readFeeSettings();
    expect(settings.utxo.output.amount).toContainEqual({ unit: policyId + tokenName, quantity: "1" });

    // Pin the first claim's lower bound to the midpoint, independent of indexing delays.
    const now = Date.now();
    const midpoint = now - 5_000;
    const grants = [
      {
        beneficiary: beneficiary.address,
        assets: [{ unit: "lovelace", quantity: 100n * ADA }],
        startTime: midpoint - 60_000,
        endTime: midpoint + 60_000,
      },
      {
        beneficiary: beneficiary.address,
        assets: [{ unit: "lovelace", quantity: 20n * ADA }],
        startTime: now - 10_000,
        endTime: now,
      },
    ];
    const created = await client.createGrants(employer.wallet, grants);
    await confirmed(provider, await send(created.tx));
    const [recoverUnit, claimUnit] = created.receiptUnits;
    const original = (await client.findGrant(recoverUnit))!;
    await expect(client.recover(employer.wallet, recoverUnit)).rejects.toThrow(/cannot recover before/i);
    const partial = await client.claim(beneficiary.wallet, original, { nowMs: midpoint + 60_000 });
    await confirmed(provider, await send(partial));
    const remaining = (await poll(
      () => client.findGrant(recoverUnit),
      (g) => g?.utxo.input.txHash === partial.txHash,
    ))!;
    const expected = { lovelace: 50n * ADA, [recoverUnit]: 1n };
    const amounts = (assets: { unit: string; quantity: string | bigint }[]) =>
      Object.fromEntries(assets.map(({ unit, quantity }) => [unit, BigInt(quantity)]));
    expect(amounts(remaining.utxo.output.amount)).toEqual(expected);

    // Bypass both client and cancelParts guards. Only the signer or lower bound varies.
    const cancel = (signer: FundedWallet, from: number) =>
      client.builder.build(
        [
          spend.plutus({ utxo: remaining.utxo, script: vestingScript(), redeemer: { data: cancelRedeemer() } }),
          guard.pubKey({ keyHash: keyHashOf(signer.address) }),
          validity({ from }),
          output({ address: employer.address, value: remaining.utxo.output.amount }),
        ],
        { payer: signer.wallet },
      );
    const deadline = remaining.datum.recoveryTime;
    await expect(cancel(employer, deadline - 5_000)).rejects.toMatchObject(scriptFailure("SPEND"));

    await expect(client.closeSettings(admin.wallet, client.receipt.policyId)).rejects.toThrow(/exact Settings policy ID/i);
    await expect(client.closeSettings(employer.wallet, policyId)).rejects.toThrow(/Settings administrator/i);
    const unauthorized = closeParts({
      script: client.settingsScript(),
      settingsUtxo: settings.utxo,
      applyAuth: { kind: "key", hash: keyHashOf(employer.address) },
    });
    await expect(client.builder.build(unauthorized, { payer: employer.wallet })).rejects.toMatchObject(scriptFailure("SPEND"));

    // The same hand-built mint works while it can reference the live Settings NFT.
    await expect(buildGrant(client, employer, beneficiary, settings, {})).resolves.toBeDefined();
    const close = await client.closeSettings(admin.wallet, policyId);
    expect(close.prototype.body.mint).toEqual({ [policyId]: { [tokenName]: "-1" } });
    await confirmed(provider, await send(close));
    await poll(() => provider.fetchAddressUTxOs(address, policyId + tokenName), (us) => us.length === 0);
    await expect(client.createGrants(employer.wallet, grants)).rejects.toThrow(/Settings UTxO not found/i);
    await expect(buildGrant(client, employer, beneficiary, settings, { omitSettings: true }))
      .rejects.toMatchObject(scriptFailure("MINT"));

    // Wait for the ledger tip as well as the local clock to cross the recovery slot.
    await poll(() => provider.fetchLatestBlock(), (tip) => tip.time * 1000 > deadline + 2_000 && Date.now() > deadline + 2_000);
    await expect(client.recover(beneficiary.wallet, recoverUnit)).rejects.toThrow(/designated locker/i);
    const recovery = await client.recover(employer.wallet, recoverUnit);
    expect(recovery.tx.validity!.from!).toBeGreaterThan(deadline);
    await expect(cancel(beneficiary, recovery.tx.validity!.from!)).rejects.toMatchObject(scriptFailure("SPEND"));
    expect(recovery.destination).toBe(employer.address);
    expect(amounts(recovery.assets)).toEqual(expected);
    await confirmed(provider, await send(recovery.tx));
    const outputs = await provider.fetchUTxOs(recovery.tx.txHash);
    const payout = outputs.find((u) => u.output.amount.some((a) => a.unit === recoverUnit))!;
    expect(payout.output.address).toBe(employer.address);
    expect(amounts(payout.output.amount)).toEqual(expected);
    expect(await client.findGrant(recoverUnit)).toBeUndefined();

    const other = (await client.findGrant(claimUnit))!;
    const full = await client.claim(beneficiary.wallet, other);
    await confirmed(provider, await send(full));
    const claimed = await provider.fetchUTxOs(full.txHash);
    expect(claimed.some((u) => u.output.address === beneficiary.address &&
      u.output.amount.some((a) => a.unit === claimUnit && a.quantity === "1"))).toBe(true);
    expect(await client.findGrant(claimUnit)).toBeUndefined();
  }, 300_000);
});
