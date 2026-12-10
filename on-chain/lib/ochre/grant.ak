//// Ochre Grants checks used by the `grant_receipt` minting policy.
////
//// The library vesting contract does not check a lock on-chain (its spec
//// §4.1). These functions check every grant (vesting output) our policy
//// issues a receipt for, and compute the protocol fee. Finding IDs (H-1, ...)
//// refer to room-shared/audit/01-design-review-grant-receipt.md.

use aiken/collection/dict.{Dict}
use aiken/collection/list
use aiken/crypto.{ScriptHash, blake2b_256}
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, Output, OutputReference, ValidityRange}
use contracts_library/vesting/linear.{bundle_well_formed}
use contracts_library/vesting/types as vesting_types
use ochre/types.{FeeConfig}

/// Basis-point denominator: `fee_bps / bps_denominator` is the fee rate.
pub const bps_denominator = 10000

/// Max bundle entries per grant, receipt included (L-4: keeps `Claim`
/// inside execution limits).
pub const max_bundle_len = 10

/// Is `address` locked by the vesting script (any stake credential)? (M-1)
pub fn is_vesting_address(address: Address, vesting_hash: ScriptHash) -> Bool {
  address.payment_credential == Script(vesting_hash)
}

/// The finite upper bound of the validity range, in POSIX ms. Fails when the
/// range is unbounded above (H-3).
pub fn upper_bound(range: ValidityRange) -> Int {
  expect Finite(ub) = range.upper_bound.bound_type
  ub
}

/// A key or script hash is 28 bytes (L-3).
fn credential_ok(credential: Credential) -> Bool {
  when credential is {
    VerificationKey(hash) -> bytearray.length(hash) == 28
    Script(hash) -> bytearray.length(hash) == 28
  }
}

/// Check one grant (an output at the vesting script) and return its ada
/// total (the scheduled lovelace). Fails the transaction when the grant is
/// not well-formed:
///
/// - inline `VestingDatum`; beneficiary and locker hashes are 28 bytes;
/// - `start_time < end_time < recovery_time` and
///   `recovery_time >= max(end_time, ub) + min_recovery_gap` (H-3);
/// - bundle: 1..`max_bundle_len` entries, strictly ascending (library
///   check), every `total > 0`; an ada entry must be `("", "")` (H-1);
/// - holds exactly one token of `own_policy`, quantity 1, named in
///   `receipts`; it is a listed bundle entry (by the next rule), so the
///   library keeps it in every claim continuation until `end_time` (H-2);
/// - native tokens equal the bundle totals exactly; no unlisted tokens;
/// - `ada_total <= lovelace <= max(ada_total, lovelace_cap)` (H-1);
/// - no reference script.
pub fn grant_ada_total(
  output: Output,
  own_policy: PolicyId,
  receipts: Dict<AssetName, Int>,
  ub: Int,
  lovelace_cap: Int,
  min_recovery_gap: Int,
) -> Int {
  expect InlineDatum(raw) = output.datum
  expect datum: vesting_types.VestingDatum = raw
  expect credential_ok(datum.beneficiary)
  expect credential_ok(datum.locker)
  expect datum.start_time < datum.end_time
  expect datum.end_time < datum.recovery_time
  expect datum.recovery_time >= max(datum.end_time, ub) + min_recovery_gap
  let len = list.length(datum.vesting)
  expect len >= 1 && len <= max_bundle_len
  expect bundle_well_formed(datum.vesting)
  expect output.reference_script == None
  expect [Pair(receipt, 1)] = output.value
    |> assets.tokens(own_policy)
    |> dict.to_pairs
  expect dict.has_key(receipts, receipt)
  let (ada_total, tokens) = list.foldl(
    datum.vesting,
    (0, assets.zero),
    fn(entry, acc) {
      let (ada, toks) = acc
      expect entry.total > 0
      if entry.policy == assets.ada_policy_id {
        expect entry.name == assets.ada_asset_name
        (ada + entry.total, toks)
      } else {
        (ada, assets.add(toks, entry.policy, entry.name, entry.total))
      }
    },
  )
  expect assets.without_lovelace(output.value) == tokens
  let lovelace = assets.lovelace_of(output.value)
  expect lovelace >= ada_total
  expect lovelace <= max(ada_total, lovelace_cap)
  ada_total
}

fn max(a: Int, b: Int) -> Int {
  if a >= b {
    a
  } else {
    b
  }
}

/// A fee config is usable when `0 <= fee_bps <= 10_000` and the flat fee is
/// not negative (L-2).
pub fn fee_config_valid(config: FeeConfig) -> Bool {
  config.fee_bps >= 0 && config.fee_bps <= bps_denominator && config.flat_fee_lovelace >= 0
}

/// The fee for `n_grants` grants vesting `ada_sum` lovelace in total:
/// `flat * n + floor(ada_sum * bps / 10_000)`.
pub fn required_fee(config: FeeConfig, n_grants: Int, ada_sum: Int) -> Int {
  config.flat_fee_lovelace * n_grants + ada_sum * config.fee_bps / bps_denominator
}

/// Lovelace paid to `treasury` (exact full address, L-5) by outputs tagged
/// with inline datum `seed` (L-1: an output another contract also counts
/// can't carry this tx's unique seed).
pub fn paid_to(
  outputs: List<Output>,
  treasury: Address,
  seed: OutputReference,
) -> Int {
  let tag: Data = seed
  list.foldl(
    outputs,
    0,
    fn(output, sum) {
      if output.address == treasury && output.datum == InlineDatum(tag) {
        sum + assets.lovelace_of(output.value)
      } else {
        sum
      }
    },
  )
}

/// Receipt name for grant `index` (0-based) of a transaction seeded by
/// `seed`: `blake2b_256(seed.tx_id ++ u16be(seed.output_index) ++ u16be(index))`.
/// Every part has a fixed width (the seed is a real input, so its tx id is 32
/// bytes; `from_int_big_endian(_, 2)` fails at >= 65536), so the encoding is
/// injective.
pub fn receipt_name(seed: OutputReference, index: Int) -> AssetName {
  seed.transaction_id
    |> bytearray.concat(bytearray.from_int_big_endian(seed.output_index, 2))
    |> bytearray.concat(bytearray.from_int_big_endian(index, 2))
    |> blake2b_256
}

/// The exact receipts to mint for `n` grants: names `0..n-1`, quantity 1.
pub fn expected_receipts(seed: OutputReference, n: Int) -> Dict<AssetName, Int> {
  do_expected(seed, n, 0, dict.empty)
}

fn do_expected(
  seed: OutputReference,
  n: Int,
  i: Int,
  acc: Dict<AssetName, Int>,
) -> Dict<AssetName, Int> {
  if i >= n {
    acc
  } else {
    do_expected(seed, n, i + 1, dict.insert(acc, receipt_name(seed, i), 1))
  }
}
