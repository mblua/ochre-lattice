// Plutus data codecs for Ochre Grants. Browser-safe (no Node imports).
//
// Encoders mirror the Aiken types in on-chain/lib/ochre/types.ak and the
// library types (contracts_library/vesting/types, settings/types).

import {
  type Data,
  deserializeDatum,
  mConStr0,
} from "@meshsdk/core";
import { blake2b, serializeAddressObj } from "@meshsdk/core-cst";
import {
  addressToData,
  type Credential,
  type SettingsDatum,
  type VestedAsset,
  type VestingDatum,
} from "@contracts-library/meshjs";

/** A transaction output reference (the receipt seed). */
export type OutRef = { txHash: string; outputIndex: number };

/** The protocol fee config held in the Settings UTxO. */
export type FeeConfig = {
  /** Basis points of the ada vested (20 = 0.2%). 0..10_000. */
  feeBps: number;
  /** Flat fee per grant, in lovelace. */
  flatFeeLovelace: bigint;
  /** Treasury address (bech32). Matched on-chain as a full address. */
  treasury: string;
};

// ------------------------------------------------------------------ encode

/** `OutputReference` as Plutus data: `Constr 0 [tx_id, index]`. */
export function outRefToData(ref: OutRef): Data {
  return mConStr0([ref.txHash, ref.outputIndex]);
}

/** `FeeSettings { config: FeeConfig }` — the Settings `current`/`next` value. */
export function feeSettingsToData(c: FeeConfig): Data {
  return mConStr0([
    mConStr0([BigInt(c.feeBps), c.flatFeeLovelace, addressToData(c.treasury)]),
  ]);
}

/** `MintReceipts { seed }` redeemer. */
export function mintReceiptsRedeemer(seed: OutRef): Data {
  return mConStr0([outRefToData(seed)]);
}

/** `BurnReceipts` redeemer. */
export function burnReceiptsRedeemer(): Data {
  return { alternative: 1, fields: [] };
}

// ------------------------------------------------------------------ decode

type Json = any; // the JSON form returned by `deserializeDatum`

const has = (o: Json, k: string) =>
  o !== null && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);

/** Convert `deserializeDatum` JSON to Mesh `Data` (to re-encode it unchanged). */
export function jsonToData(j: Json): Data {
  if (has(j, "constructor") && has(j, "fields"))
    return { alternative: Number(j.constructor), fields: j.fields.map(jsonToData) };
  if (has(j, "bytes")) return j.bytes as string;
  if (has(j, "int")) return BigInt(j.int);
  if (has(j, "list")) return (j.list as Json[]).map(jsonToData);
  if (has(j, "map"))
    return new Map(
      (j.map as { k: Json; v: Json }[]).map(({ k, v }) => [jsonToData(k), jsonToData(v)]),
    );
  throw new Error(`Unsupported Plutus data JSON: ${JSON.stringify(j)}`);
}

function constr(j: Json, expected?: number): Json[] {
  if (!has(j, "constructor") || !has(j, "fields"))
    throw new Error("Expected a constructor");
  if (expected !== undefined && Number(j.constructor) !== expected)
    throw new Error(`Expected constructor ${expected}, got ${j.constructor}`);
  return j.fields;
}
const int = (j: Json): bigint => BigInt(j.int);
const bytes = (j: Json): string => {
  if (!has(j, "bytes")) throw new Error("Expected bytes");
  return j.bytes;
};

function credentialFromJson(j: Json): Credential {
  const [h] = constr(j);
  return Number(j.constructor) === 0
    ? { kind: "key", hash: bytes(h) }
    : { kind: "script", hash: bytes(h) };
}

function optionFromJson<T>(j: Json, f: (x: Json) => T): T | null {
  return Number(j.constructor) === 0 ? f(constr(j, 0)[0]) : null;
}

/** Decode an inline `VestingDatum` (CBOR hex). */
export function vestingDatumFromCbor(cbor: string): VestingDatum {
  const [b, l, v, s, e, r] = constr(deserializeDatum(cbor), 0);
  return {
    beneficiary: credentialFromJson(b),
    locker: credentialFromJson(l),
    vesting: (v.list as Json[]).map((a): VestedAsset => {
      const [p, n, t] = constr(a, 0);
      return { policyId: bytes(p), assetName: bytes(n), total: int(t) };
    }),
    startTime: Number(int(s)),
    endTime: Number(int(e)),
    recoveryTime: Number(int(r)),
  };
}

/** Decode an inline library `SettingsDatum` (CBOR hex). */
export function settingsDatumFromCbor(cbor: string): SettingsDatum {
  const [current, next, nextApply] = constr(deserializeDatum(cbor), 0);
  return {
    current: jsonToData(current),
    next: optionFromJson(next, jsonToData),
    nextApply: optionFromJson(nextApply, (x) => Number(int(x))),
  };
}

/** Decode `FeeSettings { config }` from Settings data (Mesh `Data` or CBOR JSON). */
export function feeConfigFromJson(j: Json, networkId: 0 | 1): FeeConfig {
  const [config] = constr(j, 0);
  const [bps, flat, treasury] = constr(config, 0);
  return {
    feeBps: Number(int(bps)),
    flatFeeLovelace: int(flat),
    treasury: serializeAddressObj(treasury, networkId),
  };
}

/** Decode the fee configs (current + pending) of a Settings UTxO datum. */
export function feeSettingsFromCbor(
  cbor: string,
  networkId: 0 | 1,
): { current: FeeConfig; next: FeeConfig | null; nextApplyMs: number | null } {
  const [current, next, nextApply] = constr(deserializeDatum(cbor), 0);
  return {
    current: feeConfigFromJson(current, networkId),
    next: optionFromJson(next, (x) => feeConfigFromJson(x, networkId)),
    nextApplyMs: optionFromJson(nextApply, (x) => Number(int(x))),
  };
}

// ------------------------------------------------------------------ math

/** Basis-point denominator. */
export const BPS_DENOMINATOR = 10_000n;

/**
 * The fee for one transaction creating grants that vest `adaTotals` lovelace
 * each: `flat * n + floor(sum(adaTotals) * bps / 10_000)`. Mirrors
 * `ochre/grant.required_fee` on-chain.
 */
export function computeFee(config: FeeConfig, adaTotals: bigint[]): bigint {
  const sum = adaTotals.reduce((a, b) => a + b, 0n);
  return (
    config.flatFeeLovelace * BigInt(adaTotals.length) +
    (sum * BigInt(config.feeBps)) / BPS_DENOMINATOR
  );
}

const u16be = (n: number) => {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new Error(`u16 out of range: ${n}`);
  return n.toString(16).padStart(4, "0");
};

/**
 * Receipt asset name (hex) for grant `index` of a transaction seeded by
 * `seed`: `blake2b_256(tx_id ++ u16be(output_index) ++ u16be(index))`.
 * Mirrors `ochre/grant.receipt_name` on-chain.
 */
export function receiptName(seed: OutRef, index: number): string {
  return blake2b.hash(seed.txHash + u16be(seed.outputIndex) + u16be(index), 32) as string;
}

/**
 * Earliest `recoveryTime` the policy accepts for a grant ending at
 * `endTimeMs`, in a transaction valid until `untilMs`:
 * `max(endTimeMs, untilMs) + gapMs`.
 */
export function minRecoveryTime(endTimeMs: number, untilMs: number, gapMs: number): number {
  return Math.max(endTimeMs, untilMs) + gapMs;
}
