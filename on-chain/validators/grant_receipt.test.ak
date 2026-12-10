//// Unit tests for the `grant_receipt` minting policy (on-chain dev's suite).
//// The auditor's attack tests live in separate files.
////
//// Every `fail` test changes ONE thing in an otherwise valid transaction
//// (`ok_*` tests check the fixtures themselves are valid).

use aiken/collection/list
use aiken/interval
use cardano/address.{
  Address, Inline, Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{AssetName, Assets}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, Output, OutputReference, Transaction,
  placeholder,
}
use contracts_library/settings/types as settings_types
use contracts_library/vesting/types as vesting_types
use grant_receipt
use ochre/grant.{bps_denominator, receipt_name}
use ochre/types.{BurnReceipts,
  FeeConfig, FeeSettings, MintReceipts} as ochre_types

// ----------------------------------------------------------------- fixtures

/// The real library vesting hash (matches @contracts-library/meshjs@0.2.0).
const vesting_hash = #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

const settings_policy =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const settings_token = "settings"

const own_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const token_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const token_name = "TOK"

const employer = #"e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1"

const beneficiary = #"b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"

const treasury_key = #"77777777777777777777777777777777777777777777777777777777"

const cap = 5_000_000

/// 30 days in ms (preprod value).
const gap = 2_592_000_000

const flat = 5_000_000

const bps = 20

/// Validity range of every fixture tx: [lb, ub].
const lb = 1_000_000

const ub = 2_000_000

const start = 3_000_000

const end = 4_000_000

fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: 0,
  }
}

fn treasury() -> Address {
  from_verification_key(treasury_key)
}

fn vesting_address() -> Address {
  from_script(vesting_hash)
}

fn fee_config() -> FeeConfig {
  FeeConfig { fee_bps: bps, flat_fee_lovelace: flat, treasury: treasury() }
}

fn settings_input_with(policy: ByteArray, config: Data) -> Input {
  let datum: Data = settings_types.SettingsDatum {
    current: config,
    next: None,
    next_apply: None,
  }
  Input {
    output_reference: OutputReference {
      transaction_id: #"2222222222222222222222222222222222222222222222222222222222222222",
      output_index: 0,
    },
    output: Output {
      address: from_script(policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(policy, settings_token, 1),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

fn settings_input() -> Input {
  let current: Data = FeeSettings { config: fee_config() }
  settings_input_with(settings_policy, current)
}

fn seed_input() -> Input {
  Input {
    output_reference: seed(),
    output: Output {
      address: from_verification_key(employer),
      value: assets.from_lovelace(10_000_000_000),
      datum: transaction.NoDatum,
      reference_script: None,
    },
  }
}

/// A grant spec: scheduled ada (0 = not listed) and token quantity (0 = none).
type Spec {
  ada: Int,
  tok: Int,
}

/// Sorted bundle: ada ("", "") < receipt (#"cc..") < token (#"dd..").
fn bundle(spec: Spec, receipt: AssetName) -> List<vesting_types.VestedAsset> {
  let ada = if spec.ada > 0 {
    [vesting_types.VestedAsset { policy: "", name: "", total: spec.ada }]
  } else {
    []
  }
  let tok = if spec.tok > 0 {
    [
      vesting_types.VestedAsset {
        policy: token_policy,
        name: token_name,
        total: spec.tok,
      },
    ]
  } else {
    []
  }
  list.concat(
    ada,
    [
      vesting_types.VestedAsset { policy: own_policy, name: receipt, total: 1 },
      ..tok
    ],
  )
}

fn datum_for(
  vesting: List<vesting_types.VestedAsset>,
) -> vesting_types.VestingDatum {
  vesting_types.VestingDatum {
    beneficiary: VerificationKey(beneficiary),
    locker: VerificationKey(employer),
    vesting,
    start_time: start,
    end_time: end,
    recovery_time: end + gap,
  }
}

/// Value that exactly covers a spec (ada floored at 2 ADA when not listed).
fn value_for(spec: Spec, receipt: AssetName) -> Assets {
  let lovelace = if spec.ada > 0 {
    spec.ada
  } else {
    2_000_000
  }
  let v = assets.from_lovelace(lovelace) |> assets.add(own_policy, receipt, 1)
  if spec.tok > 0 {
    assets.add(v, token_policy, token_name, spec.tok)
  } else {
    v
  }
}

fn grant_output(datum: vesting_types.VestingDatum, value: Assets) -> Output {
  let raw: Data = datum
  Output {
    address: vesting_address(),
    value,
    datum: InlineDatum(raw),
    reference_script: None,
  }
}

fn grant(spec: Spec, i: Int) -> Output {
  let name = receipt_name(seed(), i)
  grant_output(datum_for(bundle(spec, name)), value_for(spec, name))
}

fn fee_for(specs: List<Spec>) -> Int {
  let ada_sum = list.foldl(specs, 0, fn(s, acc) { acc + s.ada })
  flat * list.length(specs) + ada_sum * bps / bps_denominator
}

fn fee_output(lovelace: Int) -> Output {
  let tag: Data = seed()
  Output {
    address: treasury(),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

fn mint_n(n: Int) -> Assets {
  list.foldl(
    list.range(0, n - 1),
    assets.zero,
    fn(i, acc) { assets.add(acc, own_policy, receipt_name(seed(), i), 1) },
  )
}

/// A transaction with explicit outputs (grants + fee) and mint.
fn tx_with(outputs: List<Output>, mint: Assets) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [seed_input()],
    reference_inputs: [settings_input()],
    outputs,
    mint,
    validity_range: interval.between(lb, ub),
  }
}

/// The honest transaction for `specs`: grants, exact fee, exact mint.
fn honest(specs: List<Spec>) -> Transaction {
  let grants = list.indexed_map(specs, fn(i, s) { grant(s, i) })
  tx_with(
    list.concat(grants, [fee_output(fee_for(specs))]),
    mint_n(list.length(specs)),
  )
}

fn run(tx: Transaction) -> Bool {
  grant_receipt.grant_receipt.mint(
    vesting_hash,
    settings_policy,
    settings_token,
    cap,
    gap,
    MintReceipts { seed: seed() },
    own_policy,
    tx,
  )
}

fn one() -> Spec {
  Spec { ada: 1_000_000_000, tok: 500 }
}

// ------------------------------------------------------------- accepted

test ok_one_grant() {
  run(honest([one()]))
}

test ok_batch_of_three() {
  run(
    honest([one(), Spec { ada: 7_000_000, tok: 0 }, Spec { ada: 0, tok: 42 }]),
  )
}

test ok_token_only_grant_pays_flat_fee_only() {
  let s = Spec { ada: 0, tok: 42 }
  expect fee_for([s]) == flat
  run(honest([s]))
}

test ok_ada_below_cap_with_min_utxo_room() {
  // 1 ADA scheduled, 2.5 ADA locked: surplus is within `cap`.
  let s = Spec { ada: 1_000_000, tok: 0 }
  let name = receipt_name(seed(), 0)
  let out = grant_output(
    datum_for(bundle(s, name)),
    assets.from_lovelace(2_500_000) |> assets.add(own_policy, name, 1),
  )
  run(tx_with([out, fee_output(fee_for([s]))], mint_n(1)))
}

test ok_fee_split_over_two_tagged_outputs() {
  let fee = fee_for([one()])
  run(
    tx_with(
      [grant(one(), 0), fee_output(fee - 1_000_000), fee_output(1_000_000)],
      mint_n(1),
    ),
  )
}

test ok_fee_formula_matches_offchain() {
  // Deterministic sweep: 1..5 grants of different sizes; paying exactly the
  // off-chain formula is accepted.
  let sizes = [1_000_000, 3_333_333, 12_345_678, 999_999_999, 50_000_000]
  list.all(
    list.range(1, 5),
    fn(n) {
      let specs = list.map(
        list.take(sizes, n),
        fn(a) { Spec { ada: a, tok: 0 } },
      )
      run(honest(specs))
    },
  )
}

test ok_burn() {
  grant_receipt.grant_receipt.mint(
    vesting_hash,
    settings_policy,
    settings_token,
    cap,
    gap,
    BurnReceipts,
    own_policy,
    Transaction {
      ..placeholder,
      mint: assets.from_asset(own_policy, receipt_name(seed(), 0), -1),
    },
  )
}

// ------------------------------------------------------------- fee (rejected)

test fee_short_by_one() fail {
  run(tx_with([grant(one(), 0), fee_output(fee_for([one()]) - 1)], mint_n(1)))
}

test fee_untagged() fail {
  let out = Output {
    ..fee_output(fee_for([one()])),
    datum: transaction.NoDatum,
  }
  run(tx_with([grant(one(), 0), out], mint_n(1)))
}

test fee_to_wrong_stake() fail {
  let out = Output {
    ..fee_output(fee_for([one()])),
    address: Address {
      payment_credential: VerificationKey(treasury_key),
      stake_credential: Some(Inline(VerificationKey(employer))),
    },
  }
  run(tx_with([grant(one(), 0), out], mint_n(1)))
}

test fee_negative_cancels_base() fail {
  // H-1: a second output with a negative ada total would zero the bps fee.
  let name = receipt_name(seed(), 1)
  let neg = grant_output(
    datum_for(
      [
        vesting_types.VestedAsset {
          policy: "",
          name: "",
          total: -1_000_000_000,
        },
        vesting_types.VestedAsset { policy: own_policy, name, total: 1 },
      ],
    ),
    assets.from_lovelace(2_000_000) |> assets.add(own_policy, name, 1),
  )
  run(tx_with([grant(one(), 0), neg, fee_output(2 * flat)], mint_n(2)))
}

// ------------------------------------------------------------- settings

test settings_spoofed_policy() fail {
  let current: Data = FeeSettings { config: fee_config() }
  let tx = Transaction {
    ..honest([one()]),
    reference_inputs: [
      settings_input_with(
        #"abababababababababababababababababababababababababababab",
        current,
      ),
    ],
  }
  run(tx)
}

test settings_negative_bps() fail {
  let current: Data = FeeSettings {
    config: FeeConfig { ..fee_config(), fee_bps: -20 },
  }
  run(
    Transaction {
      ..honest([one()]),
      reference_inputs: [settings_input_with(settings_policy, current)],
    },
  )
}

test settings_bps_over_100_percent() fail {
  let current: Data = FeeSettings {
    config: FeeConfig { ..fee_config(), fee_bps: 10_001 },
  }
  run(
    Transaction {
      ..honest([one()]),
      reference_inputs: [settings_input_with(settings_policy, current)],
    },
  )
}

test settings_missing() fail {
  run(Transaction { ..honest([one()]), reference_inputs: [] })
}

// ------------------------------------------------------------- receipts

test receipt_extra_minted() fail {
  let tx = honest([one()])
  run(Transaction { ..tx, mint: mint_n(2) })
}

test receipt_quantity_two() fail {
  let tx = honest([one()])
  run(
    Transaction {
      ..tx,
      mint: assets.from_asset(own_policy, receipt_name(seed(), 0), 2),
    },
  )
}

test receipt_wrong_name() fail {
  let s = one()
  let name = "not-a-receipt"
  let out = grant_output(datum_for(bundle(s, name)), value_for(s, name))
  run(
    tx_with(
      [out, fee_output(fee_for([s]))],
      assets.from_asset(own_policy, name, 1),
    ),
  )
}

test receipt_missing_from_grant() fail {
  let s = Spec { ada: 7_000_000, tok: 0 }
  let out = grant_output(
    datum_for(
      [vesting_types.VestedAsset { policy: "", name: "", total: s.ada }],
    ),
    assets.from_lovelace(s.ada),
  )
  run(tx_with([out, fee_output(fee_for([s]))], mint_n(1)))
}

test receipt_not_listed_in_bundle() fail {
  let s = Spec { ada: 7_000_000, tok: 0 }
  let name = receipt_name(seed(), 0)
  let out = grant_output(
    datum_for(
      [vesting_types.VestedAsset { policy: "", name: "", total: s.ada }],
    ),
    value_for(s, name),
  )
  run(tx_with([out, fee_output(fee_for([s]))], mint_n(1)))
}

test receipt_also_burns_under_mint() fail {
  let tx = honest([one()])
  run(
    Transaction {
      ..tx,
      mint: assets.add(tx.mint, own_policy, "old-receipt", -1),
    },
  )
}

test burn_redeemer_cannot_mint() fail {
  grant_receipt.grant_receipt.mint(
    vesting_hash,
    settings_policy,
    settings_token,
    cap,
    gap,
    BurnReceipts,
    own_policy,
    Transaction {
      ..placeholder,
      mint: assets.from_asset(own_policy, "x", -1)
        |> assets.add(own_policy, "y", 1),
    },
  )
}

test seed_only_in_reference_inputs() fail {
  let tx = honest([one()])
  run(
    Transaction {
      ..tx,
      inputs: [],
      reference_inputs: [seed_input(), settings_input()],
    },
  )
}

// ------------------------------------------------------------- vesting I/O

test vesting_input_spent_other_stake() fail {
  let tx = honest([one()])
  let v = Input {
    output_reference: OutputReference {
      transaction_id: #"3333333333333333333333333333333333333333333333333333333333333333",
      output_index: 0,
    },
    output: Output {
      ..grant(one(), 0),
      address: Address {
        payment_credential: Script(vesting_hash),
        stake_credential: Some(Inline(VerificationKey(employer))),
      },
    },
  }
  run(Transaction { ..tx, inputs: [seed_input(), v] })
}

test stake_cred_escape_bad_datum() fail {
  // An extra vesting output under another stake credential, no datum.
  let tx = honest([one()])
  let extra = Output {
    address: Address {
      payment_credential: Script(vesting_hash),
      stake_credential: Some(Inline(VerificationKey(employer))),
    },
    value: assets.from_lovelace(2_000_000),
    datum: transaction.NoDatum,
    reference_script: None,
  }
  run(Transaction { ..tx, outputs: [extra, ..tx.outputs] })
}

test grant_with_datum_hash() fail {
  let g = grant(one(), 0)
  run(
    tx_with(
      [Output { ..g, datum: DatumHash(#"00") }, fee_output(fee_for([one()]))],
      mint_n(1),
    ),
  )
}

test grant_with_reference_script() fail {
  let g = grant(one(), 0)
  run(
    tx_with(
      [
        Output { ..g, reference_script: Some(#"00") },
        fee_output(fee_for([one()])),
      ],
      mint_n(1),
    ),
  )
}

// ------------------------------------------------------------- bundle / value

fn with_bundle_and_value(
  vesting: List<vesting_types.VestedAsset>,
  value: Assets,
) -> Bool {
  run(
    tx_with(
      [grant_output(datum_for(vesting), value), fee_output(100_000_000_000)],
      mint_n(1),
    ),
  )
}

fn receipt0() -> vesting_types.VestedAsset {
  vesting_types.VestedAsset {
    policy: own_policy,
    name: receipt_name(seed(), 0),
    total: 1,
  }
}

fn receipt0_value(lovelace: Int) -> Assets {
  assets.from_lovelace(lovelace)
    |> assets.add(own_policy, receipt_name(seed(), 0), 1)
}

test ok_bundle_fixture() {
  with_bundle_and_value(
    [
      vesting_types.VestedAsset { policy: "", name: "", total: 10_000_000 },
      receipt0(),
    ],
    receipt0_value(10_000_000),
  )
}

test bundle_underfunded_ada() fail {
  with_bundle_and_value(
    [
      vesting_types.VestedAsset { policy: "", name: "", total: 1_000_000_000 },
      receipt0(),
    ],
    receipt0_value(2_000_000),
  )
}

test bundle_surplus_ada() fail {
  with_bundle_and_value(
    [
      vesting_types.VestedAsset { policy: "", name: "", total: 10_000_000 },
      receipt0(),
    ],
    receipt0_value(10_000_000 + cap + 1),
  )
}

test bundle_surplus_ada_token_only() fail {
  with_bundle_and_value([receipt0()], receipt0_value(cap + 1))
}

test bundle_zero_total() fail {
  with_bundle_and_value(
    [
      vesting_types.VestedAsset { policy: "", name: "", total: 10_000_000 },
      receipt0(),
      vesting_types.VestedAsset {
        policy: token_policy,
        name: token_name,
        total: 0,
      },
    ],
    receipt0_value(10_000_000),
  )
}

test bundle_unlisted_token() fail {
  with_bundle_and_value(
    [
      vesting_types.VestedAsset { policy: "", name: "", total: 10_000_000 },
      receipt0(),
    ],
    receipt0_value(10_000_000) |> assets.add(token_policy, token_name, 1),
  )
}

test bundle_token_more_than_total() fail {
  with_bundle_and_value(
    [
      vesting_types.VestedAsset { policy: "", name: "", total: 10_000_000 },
      receipt0(),
      vesting_types.VestedAsset {
        policy: token_policy,
        name: token_name,
        total: 5,
      },
    ],
    receipt0_value(10_000_000) |> assets.add(token_policy, token_name, 6),
  )
}

test bundle_token_less_than_total() fail {
  with_bundle_and_value(
    [
      vesting_types.VestedAsset { policy: "", name: "", total: 10_000_000 },
      receipt0(),
      vesting_types.VestedAsset {
        policy: token_policy,
        name: token_name,
        total: 5,
      },
    ],
    receipt0_value(10_000_000) |> assets.add(token_policy, token_name, 4),
  )
}

test bundle_ada_policy_with_name() fail {
  with_bundle_and_value(
    [
      vesting_types.VestedAsset { policy: "", name: "", total: 10_000_000 },
      vesting_types.VestedAsset { policy: "", name: "x", total: 1 },
      receipt0(),
    ],
    receipt0_value(10_000_000),
  )
}

test bundle_duplicate_key() fail {
  with_bundle_and_value(
    [
      vesting_types.VestedAsset { policy: "", name: "", total: 5_000_000 },
      vesting_types.VestedAsset { policy: "", name: "", total: 5_000_000 },
      receipt0(),
    ],
    receipt0_value(10_000_000),
  )
}

test bundle_unsorted() fail {
  with_bundle_and_value(
    [
      receipt0(),
      vesting_types.VestedAsset { policy: "", name: "", total: 10_000_000 },
    ],
    receipt0_value(10_000_000),
  )
}

test bundle_too_long() fail {
  // 1 receipt + 10 tokens = 11 entries (max 10).
  let names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]
  let toks = list.map(
    names,
    fn(n) {
      vesting_types.VestedAsset { policy: token_policy, name: n, total: 1 }
    },
  )
  let value = list.foldl(
    names,
    receipt0_value(2_000_000),
    fn(n, v) { assets.add(v, token_policy, n, 1) },
  )
  with_bundle_and_value([receipt0(), ..toks], value)
}

test ok_bundle_max_length() {
  // 1 receipt + 9 tokens = 10 entries.
  let names = ["a", "b", "c", "d", "e", "f", "g", "h", "i"]
  let toks = list.map(
    names,
    fn(n) {
      vesting_types.VestedAsset { policy: token_policy, name: n, total: 1 }
    },
  )
  let value = list.foldl(
    names,
    receipt0_value(2_000_000),
    fn(n, v) { assets.add(v, token_policy, n, 1) },
  )
  with_bundle_and_value([receipt0(), ..toks], value)
}

// ------------------------------------------------------------- schedule

fn with_times(s: Int, e: Int, r: Int) -> Bool {
  let name = receipt_name(seed(), 0)
  let d = vesting_types.VestingDatum {
    ..datum_for(bundle(one(), name)),
    start_time: s,
    end_time: e,
    recovery_time: r,
  }
  run(
    tx_with(
      [grant_output(d, value_for(one(), name)), fee_output(fee_for([one()]))],
      mint_n(1),
    ),
  )
}

test ok_recovery_exactly_at_gap() {
  with_times(start, end, end + gap)
}

test recovery_gap_too_small() fail {
  with_times(start, end, end + gap - 1)
}

test recovery_gap_counts_from_tx_upper_bound() fail {
  // end_time is before the tx upper bound: the gap counts from `ub`.
  with_times(100, 200, 200 + gap)
}

test ok_recovery_from_tx_upper_bound() {
  with_times(100, 200, ub + gap)
}

test times_in_seconds() fail {
  // Seconds instead of ms: recovery lands well before ub + 30 days.
  with_times(1_765_400_000, 1_768_000_000, 1_770_592_000)
}

test start_not_before_end() fail {
  with_times(end, end, end + gap)
}

test no_upper_bound() fail {
  let tx = honest([one()])
  run(Transaction { ..tx, validity_range: interval.after(lb) })
}

test beneficiary_hash_wrong_length() fail {
  let name = receipt_name(seed(), 0)
  let d = vesting_types.VestingDatum {
    ..datum_for(bundle(one(), name)),
    beneficiary: VerificationKey(#"b1b1"),
  }
  run(
    tx_with(
      [grant_output(d, value_for(one(), name)), fee_output(fee_for([one()]))],
      mint_n(1),
    ),
  )
}

test locker_hash_wrong_length() fail {
  let name = receipt_name(seed(), 0)
  let d = vesting_types.VestingDatum {
    ..datum_for(bundle(one(), name)),
    locker: Script(#"e1e1e1"),
  }
  run(
    tx_with(
      [grant_output(d, value_for(one(), name)), fee_output(fee_for([one()]))],
      mint_n(1),
    ),
  )
}

test no_grants() fail {
  run(tx_with([fee_output(flat)], assets.zero))
}

// ------------------------------------------------------------- vectors

test receipt_name_vectors() {
  // Same vectors as off-chain/src/contract.test.ts (receiptName).
  and {
    receipt_name(seed(), 0) == #"dbd5df42b3d4120a9e8f6d3b2eedcdc21ad27cf76e95978564f66f44e0240184",
    receipt_name(seed(), 1) == #"4a6e3512acbb38a3d6bcf53d5452e11f6b34c30d0405139e3328fd7a63e2d612",
  }
}
