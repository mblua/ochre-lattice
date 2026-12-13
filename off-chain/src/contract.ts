// Salaria off-chain client. Browser-safe: no Node-only imports, so a
// frontend can import it next to a CIP-30 wallet. Node helpers (env, mnemonic
// wallets) live in ./node.ts.
//
// Builds on @contracts-library/meshjs (linear vesting + settings builders) and
// adds our `grant_receipt` policy: one tx = vesting lock(s) + fee + receipts.

import {
  applyParamsToScript,
  type BuiltTx,
  deserializeAddress,
  type IFetcher,
  type ISubmitter,
  minCoin,
  mint,
  type NetworkInput,
  output,
  referenceInput,
  resolveScriptHash,
  slotAt,
  spend,
  timeAt,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  applyParts,
  cancelParts,
  claimParts,
  closeParts,
  type Credential,
  launchParts,
  proposeParts,
  requiredRemainder,
  SETTINGS_TOKEN_NAME,
  settingsScriptAddress,
  settingsTypedScript,
  type VestedAsset,
  type VestingDatum,
  vestedQuantity,
  vestingDatumToData,
  vestingScript,
  vestingScriptAddress,
} from "@contracts-library/meshjs";

import { checkGrantBudget, exceedsBudget, MAX_GRANTS_PER_TX } from "./budget.js";
export { MAX_GRANTS_PER_TX, GRANT_BUDGET_PERCENT } from "./budget.js";
import { bundledBlueprint } from "./blueprint.generated.js";
import {
  computeFee,
  type FeeConfig,
  feeSettingsFromCbor,
  feeSettingsToData,
  minRecoveryTime,
  mintReceiptsRedeemer,
  type OutRef,
  outRefToData,
  receiptName,
  settingsDatumFromCbor,
  vestingDatumFromCbor,
} from "./data.js";
import type { OchreDeployment } from "./deployment.js";

export * from "./data.js";
export * from "./deployment.js";

/** Plutus language version of every script here. */
export const LANGUAGE_VERSION = "V3" as const;

/** CIP-57 blueprint shape (only the fields read here are named). */
export type Blueprint = {
  validators: { title: string; compiledCode: string; hash?: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** Find a validator's compiled code by its "<validator>.<purpose>" suffix. */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const v = blueprint.validators.find((x) => x.title === suffix || x.title.endsWith(`.${suffix}`));
  if (!v) {
    const known = blueprint.validators.map((x) => x.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return v.compiledCode;
}

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/** Unparameterised compiled code of `grant_receipt` from the bundled blueprint. */
export function grantReceiptCompiledCode(): string {
  if (bundledBlueprint === null)
    throw new Error("No blueprint bundled: run the on-chain `just build`, then the off-chain build.");
  return findValidator(bundledBlueprint, "grant_receipt.mint");
}

/** Parameters of the `grant_receipt` policy (all fixed in its hash). */
export type ReceiptParams = {
  vestingHash: string;
  settingsPolicyId: string;
  settingsTokenName: string;
  lovelaceCap: number;
  minRecoveryGapMs: number;
};

/** The parameterised `grant_receipt` script and its policy id. */
export function grantReceiptScript(p: ReceiptParams): { code: string; version: "V3"; policyId: string } {
  const code = applyParamsToScript(
    grantReceiptCompiledCode(),
    [
      p.vestingHash,
      p.settingsPolicyId,
      p.settingsTokenName,
      BigInt(p.lovelaceCap),
      BigInt(p.minRecoveryGapMs),
    ],
    "Mesh",
  );
  return { code, version: LANGUAGE_VERSION, policyId: resolveScriptHash(code, LANGUAGE_VERSION) };
}

/** Hash of the library linear vesting script (unparameterised). */
export function vestingScriptHash(): string {
  const s = vestingScript();
  return resolveScriptHash(s.code, s.version);
}

/** A Mesh provider: reads chain state and submits. */
export type OchreProvider = IFetcher & ISubmitter;

/** One asset of a grant. `unit` is "lovelace" or policy id + hex asset name. */
export type GrantAsset = { unit: string; quantity: bigint };

/** What the employer asks for: one grant. */
export type GrantInput = {
  /** Bech32 address (its payment key is used) or a 28-byte key hash (hex). */
  beneficiary: string;
  /** Assets vested on the schedule. Max 9 (the receipt takes the 10th slot). */
  assets: GrantAsset[];
  /** POSIX ms. */
  startTime: number;
  endTime: number;
  /** POSIX ms. Default: the earliest the policy accepts (see `minRecoveryTime`). */
  recoveryTime?: number;
};

export type GrantBatch = {
  tx: BuiltTx;
  receiptUnits: string[];
  seed: OutRef;
  /** Protocol fee in lovelace, rounded once for this transaction. */
  fee: bigint;
  networkFee: bigint;
  /** Actual lovelace in the grant outputs, including any extra minimum ADA. */
  lockedLovelace: bigint;
};

/** A receipt-backed grant found on-chain. */
export type Grant = {
  utxo: UTxO;
  /** Receipt unit (policy id + name): the grant's stable id across claims. */
  receiptUnit: string;
  datum: VestingDatum;
  /** Per scheduled asset (receipt excluded). */
  assets: {
    unit: string;
    total: bigint;
    /** Still locked now. */
    locked: bigint;
    /** Vested by `nowMs` per the schedule. */
    vested: bigint;
    /** Claimable by `nowMs`: locked - (total - vested), floored at 0. */
    claimable: bigint;
  }[];
};

/** Current and pending fee config, from the Settings UTxO. */
export type FeeSettingsView = {
  utxo: UTxO;
  current: FeeConfig;
  next: FeeConfig | null;
  nextApplyMs: number | null;
};

const unitOf = (a: VestedAsset) => (a.policyId === "" ? "lovelace" : a.policyId + a.assetName);

/** Payment key hash of a bech32 address, or the hash itself. */
export function keyHashOf(addressOrHash: string): string {
  if (/^[0-9a-f]{56}$/i.test(addressOrHash)) return addressOrHash.toLowerCase();
  const { pubKeyHash } = deserializeAddress(addressOrHash);
  if (!pubKeyHash) throw new Error(`${addressOrHash} has no payment key hash`);
  return pubKeyHash;
}

/**
 * Default validity window of a grant tx (ms after now). Must stay inside the
 * ledger's time-forecast horizon: fine on preprod (~36 h), too long for a
 * Yaci devnet, which uses `txTtlMs` ~60 s.
 */
export const GRANT_TX_TTL_MS = 10 * 60_000;
/** Lovelace floor for a grant that schedules some ada (min-UTxO room). */
export const GRANT_MIN_LOVELACE = 3_000_000n;
/** Max scheduled assets per grant (+1 receipt = 10, the on-chain limit). */
export const MAX_GRANT_ASSETS = 9;

/** Build a sorted, validated vesting bundle (receipt included). */
export function grantBundle(assets: GrantAsset[], receiptPolicyId: string, receiptNameHex: string): VestedAsset[] {
  if (assets.length === 0) throw new Error("A grant needs at least one asset");
  if (assets.length > MAX_GRANT_ASSETS) throw new Error(`At most ${MAX_GRANT_ASSETS} assets per grant`);
  const entries: VestedAsset[] = assets.map((a) => {
    if (a.quantity <= 0n) throw new Error(`Amount of ${a.unit} must be > 0`);
    return a.unit === "lovelace"
      ? { policyId: "", assetName: "", total: a.quantity }
      : { policyId: a.unit.slice(0, 56), assetName: a.unit.slice(56), total: a.quantity };
  });
  entries.push({ policyId: receiptPolicyId, assetName: receiptNameHex, total: 1n });
  entries.sort((x, y) =>
    x.policyId === y.policyId
      ? x.assetName < y.assetName ? -1 : x.assetName > y.assetName ? 1 : 0
      : x.policyId < y.policyId ? -1 : 1,
  );
  for (let i = 1; i < entries.length; i++) {
    if (entries[i].policyId === entries[i - 1].policyId && entries[i].assetName === entries[i - 1].assetName)
      throw new Error(`Duplicate asset ${unitOf(entries[i])}`);
  }
  return entries;
}

export type OchreClientInput = {
  provider: OchreProvider;
  /** "preprod", or a devnet's `customNetwork(...)`. */
  network: NetworkInput;
  deployment: OchreDeployment;
  /** Grant tx validity window in ms (default `GRANT_TX_TTL_MS`). */
  txTtlMs?: number;
  /**
   * Tx hash that first minted a receipt (`unit`). Default: the provider's
   * Blockfrost-style `get("assets/<unit>").initial_mint_tx_hash` (Mesh
   * BlockfrostProvider / YaciProvider; Demeter). Pass one for other providers
   * (e.g. Koios `asset_info` → `minting_tx_hash`).
   */
  mintTxOf?: (unit: string) => Promise<string>;
};

/** Where a receipt was minted: its grant's address and datum at creation. */
type ReceiptOrigin = { address: string; datumKey: string };

const datumKey = (d: VestingDatum) =>
  JSON.stringify(d, (_k, v) => (typeof v === "bigint" ? v.toString() : v));

/**
 * Default receipt mint-tx lookup through a Blockfrost-compatible `get`:
 * `assets/<unit>` → `initial_mint_tx_hash` (Blockfrost, Demeter), else the
 * first mint in `assets/<unit>/history` (Yaci Store has only this one;
 * Blockfrost marks mints `action: "minted"`, Yaci `mint_type: "MINT"`).
 */
function blockfrostMintTxOf(provider: OchreProvider): (unit: string) => Promise<string> {
  const isHash = (h: unknown): h is string => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
  return async (unit) => {
    const get = (provider as { get?: (url: string) => Promise<any> }).get;
    if (typeof get !== "function") throw new Error("Provider has no get(); pass `mintTxOf`");
    try {
      const info = await get.call(provider, `assets/${unit}`);
      if (isHash(info?.initial_mint_tx_hash)) return info.initial_mint_tx_hash;
    } catch {
      // no such endpoint (Yaci Store): try the history below
    }
    const history = await get.call(provider, `assets/${unit}/history` /* oldest first by default */);
    const first = Array.isArray(history)
      ? history.find((h: any) => h?.action === "minted" || h?.mint_type === "MINT")
      : undefined;
    if (!isHash(first?.tx_hash)) throw new Error(`No mint tx for ${unit}`);
    return first.tx_hash;
  };
}

// Mesh 2.0.1 providers can throw either a structured error or a JSON response string.
function missingTransaction(error: unknown): boolean {
  try {
    const response = typeof error === "string" ? JSON.parse(error) : error;
    return response?.status === 404 || response?.kind === "notFound";
  } catch {
    return false;
  }
}

function singleGrantError(index: number, error: unknown): Error {
  return new Error(
    `Grant ${index + 1} cannot fit in one transaction. Reduce the token bundle or consolidate wallet inputs. ` +
    (error instanceof Error ? error.message : String(error)), { cause: error },
  );
}

export class OchreClient {
  readonly provider: OchreProvider;
  readonly deployment: OchreDeployment;
  readonly builder: TxBuilder;
  readonly receipt: { code: string; version: "V3"; policyId: string };
  readonly txTtlMs: number;
  private readonly mintTxOf: (unit: string) => Promise<string>;
  /** Receipt origins found so far (a mint tx never changes). */
  private readonly origins = new Map<string, ReceiptOrigin>();

  constructor(input: OchreClientInput) {
    this.provider = input.provider;
    this.txTtlMs = input.txTtlMs ?? GRANT_TX_TTL_MS;
    this.mintTxOf = input.mintTxOf ?? blockfrostMintTxOf(input.provider);
    this.deployment = input.deployment;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    const d = input.deployment;
    this.receipt = grantReceiptScript({
      vestingHash: d.vesting.scriptHash,
      settingsPolicyId: d.settings.policyId,
      settingsTokenName: d.settings.tokenName,
      lovelaceCap: d.receipt.lovelaceCap,
      minRecoveryGapMs: d.receipt.minRecoveryGapMs,
    });
    if (this.receipt.policyId !== d.receipt.policyId)
      throw new Error(
        `Receipt policy mismatch: deployment says ${d.receipt.policyId}, the bundled script gives ${this.receipt.policyId}`,
      );
    if (vestingScriptHash() !== d.vesting.scriptHash)
      throw new Error("Vesting script hash differs from @contracts-library/meshjs");
  }

  get vestingAddress(): string {
    return this.deployment.vesting.address;
  }

  /**
   * Earliest `recoveryTime` a grant ending at `endTimeMs` can use if it is
   * created at `nowMs` (the form's minimum). Uses this client's tx window.
   */
  minRecoveryTime(endTimeMs: number, nowMs = Date.now()): number {
    return minRecoveryTime(endTimeMs, nowMs + this.txTtlMs, this.deployment.receipt.minRecoveryGapMs);
  }

  // ------------------------------------------------------------ fees

  /** The Settings UTxO and its current/pending fee config. */
  async readFeeSettings(): Promise<FeeSettingsView> {
    const { address, policyId, tokenName } = this.deployment.settings;
    const utxos = await this.provider.fetchAddressUTxOs(address, policyId + tokenName);
    const utxo = utxos.find((u) => u.output.amount.some((a) => a.unit === policyId + tokenName));
    if (!utxo?.output.plutusData) throw new Error("Settings UTxO not found");
    return { utxo, ...feeSettingsFromCbor(utxo.output.plutusData, this.deployment.networkId) };
  }

  /** Fee for a batch of grants under `config`. */
  feeFor(config: FeeConfig, grants: GrantInput[]): bigint {
    return computeFee(
      config,
      grants.map((g) => g.assets.filter((a) => a.unit === "lovelace").reduce((s, a) => s + a.quantity, 0n)),
    );
  }

  // ------------------------------------------------------------ grants

  /** Reconcile a saved, possibly submitted batch. Absence alone never authorizes a retry. */
  async grantStatus(
    txHash: string, receiptUnits: string[],
    recovery?: { seed: OutRef; address: string; invalidHereafter: number },
  ): Promise<"confirmed" | "failed" | "pending"> {
    if (!receiptUnits.length || new Set(receiptUnits).size !== receiptUnits.length) return "pending";
    let info;
    try {
      info = await this.provider.fetchTxInfo(txHash);
    } catch (error) {
      if (!missingTransaction(error)) throw error;
      if (!recovery || !this.provider.fetchLatestBlock) return "pending";
      const { seed, address, invalidHereafter } = recovery;
      if (!Number.isSafeInteger(invalidHereafter) || invalidHereafter <= 0 ||
          !receiptUnits.every((unit, i) => unit === this.receipt.policyId + receiptName(seed, i))) return "pending";
      // Crash before submit or dropped transaction. Require an indexed tip beyond
      // expiry (plus two minutes on preprod) AND the very same unspent seed.
      const tip = await this.provider.fetchLatestBlock();
      if (!(Number(tip.slot) >= invalidHereafter + 120)) return "pending";
      const utxos = await this.provider.fetchAddressUTxOs(address);
      return utxos.some(({ input }) => input.txHash === seed.txHash && input.outputIndex === seed.outputIndex)
        ? "failed" : "pending";
    }
    if (info.hash !== txHash || (!info.block && !(Number(info.blockHeight) > 0))) return "pending";
    if (info.validContract === false) return "failed";
    if (info.validContract === true) return "confirmed";
    // Yaci omits validity. Require the complete set of grant outputs there.
    if (this.deployment.network !== "devnet") return "pending";
    const outputs = await this.provider.fetchUTxOs(txHash);
    const minted = outputs.filter(u => u.input.txHash === txHash && u.output.address === this.vestingAddress)
      .flatMap(u => u.output.amount.filter(a => a.unit.startsWith(this.receipt.policyId) && a.quantity === "1"));
    return minted.length === receiptUnits.length && receiptUnits.every(unit => minted.some(a => a.unit === unit))
      ? "confirmed" : "pending";
  }

  /**
   * Preview an ordered request without signing. Mesh carries forward change and excludes
   * spent inputs, so even the previews have distinct seeds. After each confirmation,
   * refresh the plan for the remaining rows before requesting the next signature.
   */
  async planGrants(wallet: TxWallet, grants: GrantInput[], opts: { nowMs?: number } = {}): Promise<GrantBatch[]> {
    if (!grants.length) throw new Error("No grants");
    const batches: GrantBatch[] = [];
    const after: BuiltTx[] = [];
    for (let start = 0; start < grants.length;) {
      let count = Math.min(MAX_GRANTS_PER_TX, grants.length - start);
      while (true) {
        try {
          const batch = await this.buildBatch(wallet, grants.slice(start, start + count), opts, after, start);
          batches.push(batch);
          after.push(batch.tx);
          start += count;
          break;
        } catch (error) {
          if (!exceedsBudget(error)) throw error;
          if (count === 1) throw singleGrantError(start, error);
          count--;
        }
      }
    }
    return batches;
  }

  /** Build one checked transaction. Use planGrants for larger requests. */
  async createGrants(wallet: TxWallet, grants: GrantInput[], opts: { nowMs?: number } = {}): Promise<GrantBatch> {
    if (!grants.length) throw new Error("No grants");
    if (grants.length > MAX_GRANTS_PER_TX)
      throw new Error(`At most ${MAX_GRANTS_PER_TX} grants per transaction. Use planGrants to split this request.`);
    try {
      return await this.buildBatch(wallet, grants, opts, [], 0);
    } catch (error) {
      if (!exceedsBudget(error)) throw error;
      if (grants.length === 1) throw singleGrantError(0, error);
      throw new Error("Batch exceeds the transaction budget. Use planGrants to split this request.", { cause: error });
    }
  }

  private async buildBatch(
    wallet: TxWallet, grants: GrantInput[], opts: { nowMs?: number }, after: BuiltTx[], start: number,
  ): Promise<GrantBatch> {
    const now = opts.nowMs ?? Date.now();
    const until = now + this.txTtlMs;
    const gap = this.deployment.receipt.minRecoveryGapMs;

    const payer = await this.builder.readPayer(wallet);
    const spent = new Set(after.flatMap(tx => tx.inputs.map(u => u.txHash + "#" + u.outputIndex)));
    const seedUtxo = after.at(-1)?.change[0] ??
      payer.utxos.find(u => !spent.has(u.txHash + "#" + u.outputIndex));
    if (!seedUtxo) throw new Error("The wallet has no UTxOs");
    const seed: OutRef = { txHash: seedUtxo.txHash, outputIndex: seedUtxo.outputIndex };
    const locker: Credential = { kind: "key", hash: keyHashOf(payer.changeAddress) };

    const [settings, params] = await Promise.all([
      this.readFeeSettings(), this.provider.fetchProtocolParameters(Number.NaN),
    ]);
    const fee = this.feeFor(settings.current, grants);

    const receiptUnits: string[] = [];
    let lockedLovelace = 0n;
    const grantOutputs = grants.map((g, i) => {
      if (!(g.startTime < g.endTime)) throw new Error(`Grant ${start + i + 1}: start must be before end`);
      const minRec = minRecoveryTime(g.endTime, until, gap);
      // Default: the on-chain minimum + 1 s margin for slot rounding.
      const recoveryTime = g.recoveryTime ?? minRec + 1_000;
      if (recoveryTime < minRec)
        throw new Error(`Grant ${start + i + 1}: recoveryTime must be >= ${new Date(minRec).toISOString()}`);
      const name = receiptName(seed, i);
      receiptUnits.push(this.receipt.policyId + name);
      const datum: VestingDatum = {
        beneficiary: { kind: "key", hash: keyHashOf(g.beneficiary) },
        locker,
        vesting: grantBundle(g.assets, this.receipt.policyId, name),
        startTime: g.startTime,
        endTime: g.endTime,
        recoveryTime,
      };
      const value: Record<string, bigint> = {};
      for (const a of datum.vesting) value[unitOf(a)] = a.total;
      const makeOutput = () => output({
        address: this.vestingAddress,
        value,
        datum: { type: "inline", data: vestingDatumToData(datum) },
      });
      const minimum = minCoin(makeOutput(), params);
      const cap = BigInt(this.deployment.receipt.lovelaceCap);
      const scheduled = value.lovelace ?? 0n;
      if (minimum > cap && minimum > scheduled)
        throw new Error(
          `Grant ${start + i + 1}: minimum ${minimum} lovelace exceeds the ${cap} cap. ` +
          "Schedule at least the minimum ADA or reduce the number or size of tokens.",
        );
      const floor = scheduled > 0n && scheduled < GRANT_MIN_LOVELACE ? GRANT_MIN_LOVELACE : scheduled;
      value.lovelace = minimum > floor ? minimum : floor;
      lockedLovelace += value.lovelace;
      return makeOutput();
    });

    const tx = await this.builder.build(
      [
        spend.pubKey({ utxo: seedUtxo }),
        referenceInput({ utxo: settings.utxo }),
        ...grantOutputs,
        output({
          address: settings.current.treasury,
          value: { lovelace: fee },
          datum: { type: "inline", data: outRefToData(seed) },
        }),
        mint.plutus({
          script: { code: this.receipt.code, version: this.receipt.version },
          redeemer: { data: mintReceiptsRedeemer(seed) },
          assets: Object.fromEntries(grants.map((_, i) => [receiptName(seed, i), 1n])),
        }),
        validity({ until }),
      ],
      { payer: wallet, after },
    );
    checkGrantBudget(tx, params);
    // A preview or declined signature is not evidence of a mint. Only cache
    // origins read from the chain in receiptOrigin().
    return { tx, receiptUnits, fee, seed, networkFee: tx.fee, lockedLovelace };
  }

  /**
   * Address + datum of the output that received `unit` in its mint tx, or
   * null if it can't be established (not cached, so a lagging indexer can
   * catch up). Audit M-3: a released receipt re-locked with another datum
   * must not pass as a grant.
   */
  private async receiptOrigin(unit: string): Promise<ReceiptOrigin | null> {
    const known = this.origins.get(unit);
    if (known) return known;
    try {
      const outputs = await this.provider.fetchUTxOs(await this.mintTxOf(unit));
      const out = outputs.find(
        (u) => u.output.amount.some((a) => a.unit === unit) && u.output.plutusData,
      );
      if (!out) return null;
      const origin = { address: out.output.address, datumKey: datumKey(vestingDatumFromCbor(out.output.plutusData!)) };
      this.origins.set(unit, origin);
      return origin;
    } catch {
      return null;
    }
  }

  /**
   * Receipt-backed grants: UTxOs at the vesting address holding exactly one
   * token of our receipt policy, whose address and datum equal those the
   * receipt was minted into (library continuations copy both, so a grant
   * stays listed after claims; a recycled receipt does not). Never lists
   * other UTxOs at the shared vesting address. Grants whose origin can't be
   * looked up are left out.
   */
  async listGrants(filter: { beneficiary?: string; locker?: string } = {}, nowMs = Date.now()): Promise<Grant[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.vestingAddress);
    const pid = this.receipt.policyId;
    const grants: Grant[] = [];
    for (const utxo of utxos) {
      const receipts = utxo.output.amount.filter((a) => a.unit.startsWith(pid) && a.unit !== "lovelace");
      if (receipts.length !== 1 || receipts[0].quantity !== "1" || !utxo.output.plutusData) continue;
      let datum: VestingDatum;
      try {
        datum = vestingDatumFromCbor(utxo.output.plutusData);
      } catch {
        continue;
      }
      const receiptUnit = receipts[0].unit;
      if (!datum.vesting.some((a) => a.policyId + a.assetName === receiptUnit && a.total === 1n)) continue;
      if (filter.beneficiary && (datum.beneficiary.kind !== "key" || datum.beneficiary.hash !== keyHashOf(filter.beneficiary)))
        continue;
      if (filter.locker && (datum.locker.kind !== "key" || datum.locker.hash !== keyHashOf(filter.locker))) continue;
      const origin = await this.receiptOrigin(receiptUnit);
      if (!origin || origin.address !== utxo.output.address || origin.datumKey !== datumKey(datum)) continue;
      grants.push({ utxo, receiptUnit, datum, assets: grantAssets(utxo, datum, pid, nowMs) });
    }
    return grants;
  }

  /** Grants where the wallet is the beneficiary. */
  async listGrantsForBeneficiary(wallet: TxWallet): Promise<Grant[]> {
    const { changeAddress } = await this.builder.readPayer(wallet);
    return this.listGrants({ beneficiary: changeAddress });
  }

  /** Grants the wallet created (it is the locker): the employer dashboard. */
  async listGrantsByReceipt(wallet: TxWallet): Promise<Grant[]> {
    const { changeAddress } = await this.builder.readPayer(wallet);
    return this.listGrants({ locker: changeAddress });
  }

  /** Re-find a grant by its receipt unit (it moves on every claim). */
  async findGrant(receiptUnit: string, nowMs = Date.now()): Promise<Grant | undefined> {
    return (await this.listGrants({}, nowMs)).find((g) => g.receiptUnit === receiptUnit);
  }

  /**
   * Claim what has vested (beneficiary). The library builder keeps the rest,
   * the receipt included, in a continuation with the same datum.
   */
  async claim(wallet: TxWallet, grant: Grant, opts: { nowMs?: number } = {}): Promise<BuiltTx> {
    // A little in the past: the node checks `from` against its (lagging) tip.
    const from = (opts.nowMs ?? Date.now()) - 60_000;
    const validFrom = this.builder.timeAt(this.builder.slotAt(from, "down"));
    // Price the exact continuation, including the unchanged inline datum. Large
    // token bundles can require more than the usual 3 ADA even late in vesting.
    const remainder = requiredRemainder(grant.datum, validFrom);
    let minUtxoLovelace = GRANT_MIN_LOVELACE;
    if (remainder.length) {
      const continuation = output({
        address: grant.utxo.output.address,
        value: Object.fromEntries(remainder.map(a => [unitOf(a), a.total])),
        datum: { type: "inline", data: vestingDatumToData(grant.datum) },
      });
      const minimum = minCoin(continuation, await this.provider.fetchProtocolParameters(Number.NaN));
      if (minimum > minUtxoLovelace) minUtxoLovelace = minimum;
    }
    return this.builder.build(
      claimParts({
        vestingUtxo: grant.utxo,
        datum: grant.datum,
        validFrom,
        minUtxoLovelace,
      }),
      { payer: wallet },
    );
  }

  /** Cancel the live continuation. The separate payout keeps fees out of the previewed balance. */
  async recover(wallet: TxWallet, receiptUnit: string): Promise<{
    tx: BuiltTx;
    destination: string;
    assets: GrantAsset[];
  }> {
    this.checkOperatorNetwork();
    const grant = await this.findGrant(receiptUnit);
    if (!grant) throw new Error("Grant not found");
    const { datum, utxo } = grant;
    const { changeAddress: destination } = await this.builder.readPayer(wallet);
    if (datum.locker.kind !== "key" || keyHashOf(destination) !== datum.locker.hash)
      throw new Error("Only the designated locker can recover this grant");

    // Cancel requires a strictly later lower bound, even on a slot boundary.
    const { network } = this.builder;
    const validFrom = timeAt(network, slotAt(network, datum.recoveryTime) + 1);
    if (!Number.isSafeInteger(validFrom) || Date.now() < validFrom)
      throw new Error(`Cannot recover before the first slot after ${datum.recoveryTime} ms (Unix time)`);

    const assets = utxo.output.amount.map(({ unit, quantity }) => ({ unit, quantity: BigInt(quantity) }));
    const tx = await this.builder.build(
      [
        ...cancelParts({ vestingUtxo: utxo, datum, validFrom }),
        output({ address: destination, value: utxo.output.amount }),
      ],
      { payer: wallet },
    );
    return { tx, destination, assets };
  }

  private checkOperatorNetwork(): void {
    const { network } = this.builder;
    if (network.networkId !== 0 || this.deployment.networkId !== 0 ||
        network.name !== this.deployment.network || !["devnet", "preprod"].includes(network.name))
      throw new Error("Recovery and closure require the matching devnet or preprod deployment");
  }

  // ------------------------------------------------------------ settings admin

  /** The Settings script of this deployment (library `settings_typed`). */
  settingsScript() {
    const s = this.deployment.settings;
    return settingsTypedScript({
      seedUtxo: s.seed,
      proposeAuth: { kind: "key", hash: s.adminKeyHash },
      applyAuth: { kind: "key", hash: s.adminKeyHash },
      applyDelay: s.applyDelayMs,
      settingsTokenName: s.tokenName,
    });
  }

  /** Permanently stop new grants. Require the operator to confirm this specific Settings policy. */
  async closeSettings(adminWallet: TxWallet, confirmedPolicyId: string): Promise<BuiltTx> {
    this.checkOperatorNetwork();
    const { policyId, tokenName, adminKeyHash, address } = this.deployment.settings;
    if (!confirmedPolicyId || confirmedPolicyId !== policyId)
      throw new Error("Confirm closure with the exact Settings policy ID");
    const { changeAddress } = await this.builder.readPayer(adminWallet);
    if (keyHashOf(changeAddress) !== adminKeyHash)
      throw new Error("Only the Settings administrator can close Settings");

    const script = this.settingsScript();
    if (tokenName !== SETTINGS_TOKEN_NAME || resolveScriptHash(script.code, script.version) !== policyId ||
        settingsScriptAddress(script, this.deployment.networkId) !== address)
      throw new Error("Settings deployment does not match the burn script");
    const { utxo } = await this.readFeeSettings();
    if (utxo.output.address !== address || !utxo.output.amount.some(a => a.unit === policyId + tokenName && a.quantity === "1"))
      throw new Error("Expected one Settings NFT at the Settings address");
    return this.builder.build(
      closeParts({ script, settingsUtxo: utxo, applyAuth: { kind: "key", hash: adminKeyHash } }),
      { payer: adminWallet },
    );
  }

  /** Propose a new fee config (admin). Applies after `applyDelayMs`. */
  async proposeFee(adminWallet: TxWallet, next: FeeConfig, opts: { nowMs?: number } = {}): Promise<BuiltTx> {
    const s = await this.readFeeSettings();
    return this.builder.build(
      proposeParts({
        script: this.settingsScript(),
        settingsUtxo: s.utxo,
        datum: settingsDatumFromCbor(s.utxo.output.plutusData!),
        newValue: feeSettingsToData(next),
        // From a minute back (nodes check `from` against a lagging tip), so the
        // window must reach past now: valid until now + 60 s. `next_apply` is
        // that upper bound + apply_delay.
        validFrom: (opts.nowMs ?? Date.now()) - 60_000,
        ttlMs: 120_000,
        proposeAuth: { kind: "key", hash: this.deployment.settings.adminKeyHash },
        applyDelay: this.deployment.settings.applyDelayMs,
      }),
      { payer: adminWallet },
    );
  }

  /** Apply the pending fee config once `nextApplyMs` has passed (admin). */
  async applyFee(adminWallet: TxWallet, opts: { nowMs?: number } = {}): Promise<BuiltTx> {
    const s = await this.readFeeSettings();
    const datum = settingsDatumFromCbor(s.utxo.output.plutusData!);
    const now = opts.nowMs ?? Date.now();
    return this.builder.build(
      applyParts({
        script: this.settingsScript(),
        settingsUtxo: s.utxo,
        datum,
        validFrom: Math.max(datum.nextApply ?? now, now - 60_000),
        applyAuth: { kind: "key", hash: this.deployment.settings.adminKeyHash },
      }),
      { payer: adminWallet },
    );
  }
}

function grantAssets(utxo: UTxO, datum: VestingDatum, receiptPolicy: string, nowMs: number): Grant["assets"] {
  const required = new Map(requiredRemainder(datum, nowMs).map((r) => [unitOf(r), r.total] as const));
  return datum.vesting
    .filter((a) => a.policyId !== receiptPolicy)
    .map((a) => {
      const unit = unitOf(a);
      const locked = BigInt(utxo.output.amount.find((x) => x.unit === unit)?.quantity ?? "0");
      const vested = vestedQuantity(a.total, datum.startTime, datum.endTime, nowMs);
      const need = required.get(unit) ?? 0n;
      const claimable = locked > need ? locked - need : 0n;
      return { unit, total: a.total, locked, vested, claimable };
    });
}

/**
 * Launch the fee Settings (admin wallet pays and signs) and derive the whole
 * deployment record. `receipt` params must pass `assertSafeReceiptParams` on
 * preprod (the caller checks).
 */
export async function launchOchre(input: {
  provider: OchreProvider;
  network: NetworkInput;
  networkName: string;
  networkId: 0 | 1;
  adminWallet: TxWallet;
  feeConfig: FeeConfig;
  applyDelayMs: number;
  lovelaceCap: number;
  minRecoveryGapMs: number;
}): Promise<{ tx: BuiltTx; deployment: OchreDeployment }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const payer = await builder.readPayer(input.adminWallet);
  const seedUtxo = payer.utxos[0];
  if (!seedUtxo) throw new Error("The admin wallet has no UTxOs");
  const seed: OutRef = { txHash: seedUtxo.txHash, outputIndex: seedUtxo.outputIndex };
  const adminKeyHash = keyHashOf(payer.changeAddress);
  const admin: Credential = { kind: "key", hash: adminKeyHash };
  const script = settingsTypedScript({
    seedUtxo: seed,
    proposeAuth: admin,
    applyAuth: admin,
    applyDelay: input.applyDelayMs,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const settingsPolicyId = resolveScriptHash(script.code, script.version);
  const tx = await builder.build(
    launchParts({
      script,
      seedUtxo: toMeshUtxo(seedUtxo),
      datum: { current: feeSettingsToData(input.feeConfig), next: null, nextApply: null },
      applyAuth: admin,
      networkId: input.networkId,
      // Our fee config datum (treasury address) needs more than the 1.5 ADA default.
      minUtxoLovelace: 3_000_000n,
    }),
    { payer: input.adminWallet },
  );
  const vestingHash = vestingScriptHash();
  const receipt = grantReceiptScript({
    vestingHash,
    settingsPolicyId,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    lovelaceCap: input.lovelaceCap,
    minRecoveryGapMs: input.minRecoveryGapMs,
  });
  const deployment: OchreDeployment = {
    network: input.networkName,
    networkId: input.networkId,
    library: { aiken: "input-output-hk/contracts-library-aiken@v0.2.0", meshjs: "@contracts-library/meshjs@0.2.0" },
    vesting: { scriptHash: vestingHash, address: vestingScriptAddress(input.networkId) },
    settings: {
      policyId: settingsPolicyId,
      tokenName: SETTINGS_TOKEN_NAME,
      address: settingsScriptAddress(script, input.networkId),
      seed,
      adminKeyHash,
      applyDelayMs: input.applyDelayMs,
      launchTxHash: tx.txHash,
    },
    receipt: {
      policyId: receipt.policyId,
      lovelaceCap: input.lovelaceCap,
      minRecoveryGapMs: input.minRecoveryGapMs,
    },
  };
  return { tx, deployment };
}
