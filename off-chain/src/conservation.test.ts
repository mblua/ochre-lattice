import {
  DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  customNetwork, DEFAULT_PROTOCOL_PARAMETERS, serializeData, toMeshUtxo,
  type BuiltTx, type UTxO,
} from "@meshsdk/core";
import fc from "fast-check";
import { expect, it } from "vitest";
import deployment from "../../deployments/preprod.json" with { type: "json" };
import {
  feeSettingsToData, hasBundledBlueprint, OchreClient, type OchreProvider,
} from "./contract.js";

const locker = "addr_test1qzy77nzzce0t6ygeyn0e2xe0g30qajhhllua7m73e8c024qa98y34td8m2vu6xmjwvscrgpfmfn7lv4c72tzwysve8ssa72js8";
const beneficiary = "addr_test1vzcmrvd3kxcmrvd3kxcmrvd3kxcmrvd3kxcmrvd3kxcmrvgja9grw";
const treasury = "addr_test1vrhwamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwams8feqqp";
const token = "ab".repeat(28) + "01";
const ADA = 1_000_000n;
const extraToken = "ab".repeat(28) + "02";
const epoch = 1_740_000_000_000;
const seed = 150408;
const numRuns = 36;

const scenario = fc.record({
  kind: fc.constantFrom("ada", "tokens", "mixed"),
  ada: fc.oneof(fc.constantFrom(1n, 499n, 500n, 501n, 2_999_999n), fc.bigInt({ min: 1n, max: 100n * ADA })),
  tokens: fc.constantFrom(1n, 2n, 3n, 99n, 9_007_199_254_740_993n),
  start: fc.integer({ min: 1, max: 86400 }),
  duration: fc.integer({ min: 8, max: 3600 }),
  steps: fc.integer({ min: 2, max: 4 }),
  siblings: fc.integer({ min: 0, max: 2 }),
  recover: fc.boolean(),
  extra: fc.integer({ min: 0, max: 1000 }),
});

// Only chain reads and funding are fixtures. Mesh balances each transaction
// and evaluates the actual mint and spend scripts locally.
function wallet(address: string, id: number) {
  return {
    getChangeAddress: async () => address,
    getUtxos: async () => [0, 1, 2].map(outputIndex => ({
      input: { txHash: id.toString(16).padStart(64, "0"), outputIndex },
      output: { address, amount: [
        { unit: "lovelace", quantity: "500000000" },
        ...(id === 1 && outputIndex === 0 ? [{ unit: token, quantity: "9007199254740999" }] : []),
      ] },
    })),
  };
}

function fixture() {
  const { settings } = deployment;
  const config = { treasury, flatFeeLovelace: 5n * ADA, feeBps: 20 };
  const none = { alternative: 1, fields: [] };
  const setting = {
    input: { txHash: "aa".repeat(32), outputIndex: 0 },
    output: {
      address: settings.address,
      amount: [
        { unit: "lovelace", quantity: "5000000" },
        { unit: settings.policyId + settings.tokenName, quantity: "1" },
      ],
      plutusData: serializeData({ alternative: 0, fields: [feeSettingsToData(config), none, none] }),
    },
  };
  const chain = { live: [] as UTxO[], origin: [] as UTxO[] };
  const client = new OchreClient({
    provider: {
      fetchProtocolParameters: async () => DEFAULT_PROTOCOL_PARAMETERS,
      fetchCostModels: async () => [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
      fetchAddressUTxOs: async (address: string) => address === settings.address ? [setting] : chain.live,
      fetchUTxOs: async () => chain.origin,
    } as unknown as OchreProvider,
    network: customNetwork({ name: "devnet", systemStart: epoch, slotLengthMs: 1000, epochLength: 432000 }),
    deployment: { ...deployment, network: "devnet", networkId: 0 },
    mintTxOf: async () => chain.origin[0].input.txHash,
  });
  return { chain, client };
}

// Change includes the payer's own funds. Undo the wallet inputs and the
// actual network fee to isolate what the grant returned to this address.
function received(tx: BuiltTx, address: string, unit: string) {
  const sum = (items: BuiltTx["inputs"]) => items.reduce(
    (n, u) => u.address === address ? n + (u.value[unit] ?? 0n) : n, 0n,
  );
  return sum(tx.outputs) - sum(tx.inputs) + (unit === "lovelace" ? tx.fee : 0n);
}

const conservation = fc.asyncProperty(scenario, async s => {
  const { chain, client } = fixture();
  const startTime = epoch + s.start * 1000;
  const timing = { beneficiary, startTime, endTime: startTime + s.duration * 1000 };
  const ada = s.kind === "tokens" ? 0n : s.ada;
  const assets = [
    ...(ada ? [{ unit: "lovelace", quantity: ada }] : []),
    ...(s.kind === "ada" ? [] : [{ unit: token, quantity: s.tokens }]),
  ];
  const grants = [
    { ...timing, assets },
    ...Array.from({ length: s.siblings }, () => ({ ...timing, assets: [{ unit: "lovelace", quantity: 499n }] })),
  ];
  const batch = await client.createGrants(wallet(locker, 1), grants, { nowMs: startTime });
  // At 20 bps each 500 scheduled lovelace earns one lovelace. Carry
  // fractions across grants and exclude the lovelace added for min-UTxO.
  const protocolFee = 5n * ADA * BigInt(grants.length) + (ada + 499n * BigInt(s.siblings)) / 500n;
  expect(batch.fee).toBe(protocolFee);
  expect(batch.tx.outputs.filter(u => u.address === treasury).map(u => u.value)).toEqual([{ lovelace: protocolFee }]);
  expect(received(batch.tx, locker, "lovelace")).toBe(-batch.lockedLovelace - protocolFee);

  const locks = batch.tx.outputs.filter(u => u.address === client.vestingAddress);
  expect(locks).toHaveLength(grants.length);
  expect(locks.reduce((sum, u) => sum + u.value.lovelace, 0n)).toBe(batch.lockedLovelace);
  const receipt = batch.receiptUnits[0];
  chain.origin = locks.map(toMeshUtxo);
  chain.live = chain.origin.filter(u => u.output.amount.some(a => a.unit === receipt));
  const initial = (await client.findGrant(receipt, startTime))!;
  const amount = (unit: string) =>
    BigInt(chain.live[0]?.output.amount.find(a => a.unit === unit)?.quantity ?? 0);
  const scheduled = new Map(assets.map(a => [a.unit, a.quantity]));
  scheduled.set("lovelace", ada); // also track reserve-only ADA in token grants
  const paid = new Map<string, bigint>();
  let reserve = amount("lovelace") - ada;
  if (ada) expect(reserve).toBe(ada < 3n * ADA ? 3n * ADA - ada : 0n);
  else expect(reserve).toBeGreaterThan(0n);
  expect(amount(receipt)).toBe(1n);
  for (const asset of assets) {
    expect(amount(asset.unit)).toBe(asset.quantity + (asset.unit === "lovelace" ? reserve : 0n));
  }

  for (let i = 1; i <= s.steps + 1; i++) {
    const last = i > s.steps;
    const recover = last && s.recover;
    const elapsed = Math.floor(s.duration * i / (s.steps + 1));
    const validFrom = startTime + elapsed * 1000;
    // A previous claimant may have left more than required. Model that
    // continuation separately from the mint (which forbids unlisted tokens).
    const extra = last ? BigInt(s.extra) : 0n;
    if (extra) {
      chain.live[0].input = { txHash: "ff".repeat(32), outputIndex: 0 };
      const { output } = chain.live[0];
      output.amount.find(a => a.unit === "lovelace")!.quantity = String(amount("lovelace") + extra);
      output.amount.push({ unit: extraToken, quantity: String(extra) });
    }
    const before = (await client.findGrant(receipt, validFrom))!;
    expect(before.datum).toEqual(initial.datum);
    const tx = recover
      ? (await client.recover(wallet(locker, 10), receipt)).tx
      : await client.claim(wallet(beneficiary, i + 1), before, { nowMs: validFrom + 60_000 });
    const recipient = recover ? locker : beneficiary;
    expect(tx.fee).toBeGreaterThan(0n);
    if (recover) {
      const payout = tx.outputs.find(u => u.value[receipt] === 1n)!;
      expect(payout.address).toBe(locker);
      expect(payout.value).toEqual(Object.fromEntries(
        before.utxo.output.amount.map(a => [a.unit, BigInt(a.quantity)]),
      ));
    } else {
      expect(tx.validity?.from).toBe(validFrom);
    }
    chain.live = tx.outputs.filter(u => u.address === client.vestingAddress).map(toMeshUtxo);
    expect(chain.live).toHaveLength(last ? 0 : 1);
    expect(amount(receipt)).toBe(last ? 0n : 1n);
    expect(received(tx, recipient, receipt)).toBe(last ? 1n : 0n);
    expect(received(tx, recipient, extraToken)).toBe(extra);

    for (const [unit, total] of scheduled) {
      // Ceiling of the unvested fraction, independently of the library.
      const duration = BigInt(s.duration);
      const remaining = (total * BigInt(s.duration - elapsed) + duration - 1n) / duration;
      let payout = received(tx, recipient, unit);
      if (unit === "lovelace") {
        const nextReserve = amount(unit) - remaining;
        // These narrow bundles fit the client's 3 ADA continuation floor.
        const floor = last ? 0n : 3n * ADA;
        expect(nextReserve).toBe(floor > remaining ? floor - remaining : 0n);
        payout -= reserve - nextReserve + extra;
        reserve = nextReserve;
      } else {
        expect(amount(unit)).toBe(remaining);
      }
      expect(payout).toBeGreaterThanOrEqual(0n);
      const claimed = (paid.get(unit) ?? 0n) + (recover ? 0n : payout);
      paid.set(unit, claimed);
      const recovered = recover ? payout : 0n;
      expect(claimed + recovered + remaining).toBe(total);
    }
  }
});

it.runIf(hasBundledBlueprint())(`conserves each grant asset and batch fee (seed ${seed}, ${numRuns} cases)`, async () => {
  // Keep shrunk counterexamples here so they survive changes to the generator.
  await fc.assert(conservation, {
    seed, numRuns,
    examples: [
      [{ kind: "mixed", ada: 1n, tokens: 3n, start: 1, duration: 8, steps: 3, siblings: 1, recover: true, extra: 1 }],
      [{ kind: "ada", ada: 9_000_001n, tokens: 1n, start: 1, duration: 9, steps: 2, siblings: 0, recover: false, extra: 0 }],
      [{ kind: "tokens", ada: 1n, tokens: 1n, start: 2, duration: 11, steps: 2, siblings: 2, recover: false, extra: 1 }],
    ],
  });
}, 60_000);
