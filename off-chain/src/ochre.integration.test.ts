import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  guard,
  MeshWallet,
  minCoin,
  mint,
  output,
  referenceInput,
  resolveNativeScriptHash,
  spend,
  validity,
  YaciProvider,
} from "@meshsdk/core";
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
  MAX_GRANTS_PER_TX,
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

async function setup(funding = "5000") {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  const network = await resolveNetwork(
    { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
    provider,
  );
  const admin = await newWallet(provider, ["10", "200"]);
  const employer = await newWallet(provider, ["10", funding]);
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

  return { provider, network, admin, employer, beneficiary, treasury, fee0, launched, client };
}

(canRun ? describe : describe.skip)("Salaria on a Yaci devnet", () => {
  it("launch → grants → list → claim → propose/apply fee, and rejects bad txs", async () => {
    const { provider, network, admin, employer, beneficiary, treasury, fee0, launched, client } = await setup();

    // ---- a batch of two grants in one tx
    const slotStart = (ms: number, round: "up" | "down") =>
      client.builder.timeAt(client.builder.slotAt(ms, round));
    // Use times between slots so rounding in the wrong direction cannot go unnoticed.
    const now = slotStart(Date.now(), "down") + 1;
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
    const created = await client.createGrants(employer.wallet, grants, { nowMs: now });
    expect(created.tx.validity?.until).toBe(slotStart(now + TTL, "down"));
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
    expect(before.datum.recoveryTime).toBe(grants[0].endTime + GAP + 1_000);
    const claimNow = slotStart(Date.now(), "down") + 1;
    const claim = await client.claim(beneficiary.wallet, before, { nowMs: claimNow });
    expect(claim.validity?.from).toBe(slotStart(claimNow - 60_000, "down"));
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
    const proposalNow = slotStart(Date.now(), "down") + 1;
    const propose = await client.proposeFee(admin.wallet, fee1, { nowMs: proposalNow });
    expect(propose.validity?.from).toBe(slotStart(proposalNow - 60_000, "up"));
    expect(propose.validity?.until).toBe(slotStart(proposalNow + 60_000, "down"));
    await send(propose);
    await confirmed(provider, propose.txHash);
    const pending = await poll(() => client.readFeeSettings(), (s) => s.next !== null);
    expect(pending.current).toEqual(fee0);
    expect(pending.next).toEqual(fee1);
    const delay = launched.deployment.settings.applyDelayMs;
    expect(pending.nextApplyMs).toBe(proposalNow + 60_000 + delay);
    expect(pending.nextApplyMs!).toBeGreaterThanOrEqual(propose.validity!.until! + delay);
    await wait(Math.max(0, pending.nextApplyMs! - Date.now()) + 5_000);
    const applyNow = Date.now();
    const apply = await client.applyFee(admin.wallet, { nowMs: applyNow });
    expect(apply.validity?.from).toBe(slotStart(Math.max(pending.nextApplyMs!, applyNow - 60_000), "up"));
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

    // claim() rounds its lower bound down to a slot. Center the schedule on that exact slot.
    const now = Date.now();
    const midpoint = client.builder.timeAt(client.builder.slotAt(now - 5_000, "down"));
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
    const created = await client.createGrants(employer.wallet, grants, { nowMs: now });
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
    expect(deadline).toBe(now + TTL + launched.deployment.receipt.minRecoveryGapMs + 1_000);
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
    expect(recovery.tx.validity?.invalidBefore).toBe(client.builder.slotAt(deadline, "down") + 1);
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

(canRun ? describe : describe.skip)("Grant budget on Yaci", () => {
  it("measures signed batches and their partial and final claims", async () => {
    const { provider, employer, beneficiary, client } = await setup("50000");
    const params = await provider.fetchProtocolParameters();
    const { maxTxSize, maxTxExSteps, maxTxExMem, coinsPerUtxoSize } = params;
    console.log("Grant budget limits", { maxTxSize, maxTxExSteps, maxTxExMem, coinsPerUtxoSize });

    async function measure(stage: string, tx: BuiltTx) {
      await tx.sign({ partial: false });
      const signed = tx.signedTx!;
      const bytes = signed.length / 2;
      const actions = await provider.evaluateTx(signed);
      const cpu = actions.reduce((sum, action) => sum + action.budget.steps, 0);
      const memory = actions.reduce((sum, action) => sum + action.budget.mem, 0);
      const { steps, mem } = tx.exUnits;
      console.log(stage, { bytes, cpu, memory });
      expect(cpu).toBeGreaterThan(0);
      expect(memory).toBeGreaterThan(0);
      expect(BigInt(cpu)).toBeLessThanOrEqual(steps);
      expect(BigInt(memory)).toBeLessThanOrEqual(mem);
      expect(bytes * 10).toBeLessThanOrEqual(maxTxSize * 9);
      expect(steps * 10n).toBeLessThanOrEqual(BigInt(maxTxExSteps) * 9n);
      expect(mem * 10n).toBeLessThanOrEqual(BigInt(maxTxExMem) * 9n);
      await tx.submit();
      await confirmed(provider, tx.txHash);
    }

    expect(MAX_GRANTS_PER_TX).toBe(3);
    const count = MAX_GRANTS_PER_TX;
    // Distinct native policies with the same signer. The repetition changes
    // the policy ID without introducing other wallets or key witnesses.
    const keyHash = keyHashOf(employer.address);
    const tokens = Array.from({ length: 9 }, (_, i) => {
      const script = {
        type: "all" as const,
        scripts: Array.from({ length: i + 1 }, () => ({ type: "sig" as const, keyHash })),
      };
      const name = (16 + i).toString(16).repeat(32);
      return { script, name, unit: resolveNativeScriptHash(script) + name, quantity: 10_000_000_000n };
    });
    expect(new Set(tokens.map((a) => a.unit.slice(0, 56))).size).toBe(9);
    // The first four tokens fund both the mixed and token-only batches.
    const issue = await client.builder.build(
      tokens.map(({ script, name, quantity }, i) =>
        mint.native({ script, assets: { [name]: quantity * BigInt(i < 4 ? 2 * count : count) } }),
      ),
      { payer: employer.wallet },
    );
    await send(issue);
    await confirmed(provider, issue.txHash);

    // Use a whole slot and an exact midpoint, even if indexing is slow.
    const t = Math.floor(Date.now() / 1000) * 1000;
    const timing = { beneficiary: beneficiary.address, startTime: t - 180_000, endTime: t + 60_000 };
    const ada = { unit: "lovelace", quantity: 100n * ADA };
    const wideAda = { unit: "lovelace", quantity: 10_000n * ADA };

    // Match the real receipt width. This is a size probe, never submitted.
    function minimum(n: number) {
      const bundle = grantBundle(tokens.slice(0, n), client.receipt.policyId, "00".repeat(32));
      const datum = vestingDatumToData({
        ...timing,
        beneficiary: { kind: "key", hash: keyHashOf(beneficiary.address) },
        locker: { kind: "key", hash: keyHash },
        recoveryTime: timing.endTime + GAP,
        vesting: bundle,
      });
      const value = Object.fromEntries(bundle.map((a) => [a.policyId + a.assetName, a.total]));
      return minCoin(output({ address: client.vestingAddress, datum: { type: "inline", data: datum }, value }), params);
    }
    const minima = { nine: minimum(9), five: minimum(5), four: minimum(4) };
    console.log("Token-only minimum lovelace", minima);
    expect(minima.nine).toBeGreaterThan(BigInt(CAP));
    expect(minima.five).toBeGreaterThan(BigInt(CAP));
    expect(minima.four).toBeLessThanOrEqual(BigInt(CAP));

    await expect(client.createGrants(employer.wallet, [{ ...timing, assets: tokens }])).rejects.toThrow(
      /minimum.*lovelace.*cap/i,
    );

    const exits = [];
    const seen = new Set<string>();
    for (const [label, assets] of [
      ["ADA", [ada]],
      ["wide", [wideAda, ...tokens.slice(0, 8)]],
      ["tokens", tokens.slice(0, 4)],
    ] as const) {
      const grants = Array.from({ length: count }, () => ({ ...timing, assets: [...assets] }));
      const request = [...grants, { ...timing, assets: [ada] }];
      if (label === "ADA") {
        await expect(client.createGrants(employer.wallet, request)).rejects.toThrow(/at most 3 grants/i);
      }
      const plan = await client.planGrants(employer.wallet, label === "ADA" ? request : grants);
      expect(plan.map((b) => b.receiptUnits.length)).toEqual(label === "ADA" ? [count, 1] : [count]);
      const batch = plan[0];
      expect(batch.networkFee).toBe(batch.tx.fee);
      expect(batch.fee).toBe(client.feeFor((await client.readFeeSettings()).current, grants));
      await measure(label + " create", batch.tx);
      expect(await client.grantStatus(batch.tx.txHash, batch.receiptUnits)).toBe("confirmed");
      expect(batch.receiptUnits).toHaveLength(count);
      const indexed = await client.listGrantsByReceipt(employer.wallet);
      for (const [i, unit] of batch.receiptUnits.entries()) {
        expect(unit).toBe(client.receipt.policyId + receiptName(batch.seed, i));
        expect(seen.has(unit)).toBe(false);
        seen.add(unit);
        const matches = indexed.filter((g) => g.receiptUnit === unit);
        expect(matches).toHaveLength(1);
        expect(matches[0].utxo.input.txHash).toBe(batch.tx.txHash);
      }
      if (label === "ADA") {
        // Resume from the confirmed prefix, discarding the old unsigned tail.
        expect(new Set(plan.flatMap((b) => b.receiptUnits)).size).toBe(request.length);
        const resumed = await client.planGrants(employer.wallet, request.slice(batch.receiptUnits.length));
        expect(resumed).toHaveLength(1);
        const [tail] = resumed;
        expect(tail.receiptUnits).toHaveLength(1);
        expect(tail.fee).toBe(client.feeFor((await client.readFeeSettings()).current, [request[count]]));
        await measure("ADA resumed", tail.tx);
        expect(await client.grantStatus(tail.tx.txHash, tail.receiptUnits)).toBe("confirmed");
        const actual = (await client.listGrantsByReceipt(employer.wallet)).map((g) => g.receiptUnit);
        expect(actual.sort()).toEqual([...batch.receiptUnits, ...tail.receiptUnits].sort());
        seen.add(tail.receiptUnits[0]);
      }
      const unit = batch.receiptUnits[0];
      const before = (await client.findGrant(unit))!;
      const partial = await client.claim(beneficiary.wallet, before, { nowMs: t });
      await measure(label + " partial", partial);
      const after = (await client.findGrant(unit))!;
      expect(after.utxo.input.txHash).toBe(partial.txHash);
      expect(after.datum).toEqual(before.datum);
      expect(after.assets).toHaveLength(assets.length);
      for (const asset of after.assets) expect(asset.locked).toBe(asset.total / 2n);
      exits.push({ label, after });
    }

    // The client's lower bound lags wall time by 60 s.
    await wait(Math.max(0, timing.endTime + 65_000 - Date.now()));
    for (const { label, after } of exits) {
      const full = await client.claim(beneficiary.wallet, after);
      await measure(label + " final", full);
      const payouts = await provider.fetchUTxOs(full.txHash);
      const receipts = payouts.flatMap((u) =>
        u.output.address === beneficiary.address ? u.output.amount.filter((a) => a.unit === after.receiptUnit) : [],
      );
      expect(receipts).toMatchObject([{ unit: after.receiptUnit, quantity: "1" }]);
      expect(await client.findGrant(after.receiptUnit)).toBeUndefined();
    }
  }, 900_000);
});
