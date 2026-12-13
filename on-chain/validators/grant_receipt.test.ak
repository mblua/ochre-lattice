//// Unit tests for the `grant_receipt` minting policy (on-chain dev's suite).
//// The auditor's attack tests live in separate files.
////
//// Every `fail` test changes ONE thing in an otherwise valid transaction
//// (`ok_*` tests check the fixtures themselves are valid).

use aiken/collection/list
use aiken/fuzz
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
use linear_vesting
use ochre/grant.{bps_denominator, receipt_name}
use ochre/types.{BurnReceipts,
  FeeConfig, FeeSettings, MintReceipts} as ochre_types
use settings_typed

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

/// Default validity range of the creation fixtures: [lb, ub].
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

fn paying(specs: List<Spec>, lovelace: Int) -> Transaction {
  let grants = list.indexed_map(specs, fn(i, s) { grant(s, i) })
  tx_with(
    list.concat(grants, [fee_output(lovelace)]),
    mint_n(list.length(specs)),
  )
}

fn honest(specs: List<Spec>) -> Transaction {
  paying(specs, fee_for(specs))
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

// ------------------------------------------------------------- batch fees

type FeeBatch {
  specs: List<Spec>,
  rate: Int,
  base: Int,
}

fn fee_batch() -> Fuzzer<FeeBatch> {
  let ada = fuzz.int_between(2_000_000, 500_000_000)
  let tok = fuzz.int_between(1, 1_000_000)
  let spec = fuzz.either3(
    fuzz.map(ada, fn(a) { Spec { ada: a, tok: 0 } }),
    fuzz.map(tok, fn(t) { Spec { ada: 0, tok: t } }),
    fuzz.map2(ada, tok, fn(a, t) { Spec { ada: a, tok: t } }),
  )
  // Keep the payment positive even for token-only batches at zero bps.
  let specs, rate, base <- fuzz.map3(
    fuzz.list_between(spec, 2, 6),
    fuzz.either3(
      fuzz.constant(0),
      fuzz.constant(10_000),
      fuzz.int_between(1, 9_999),
    ),
    fuzz.int_between(2_000_000, 10_000_000),
  )
  FeeBatch { specs, rate, base }
}

// Independent oracle: charge each grant separately, carrying fractions of a
// lovelace into the next grant. Discard only the final remainder.
fn batch_fee(batch: FeeBatch) -> Int {
  let (due, _) = list.foldl(
    batch.specs,
    (0, 0),
    fn(spec, acc) {
      let (whole, carry) = acc
      let units = spec.ada * batch.rate + carry
      (whole + batch.base + units / 10_000, units % 10_000)
    },
  )
  due
}

fn batch_payment(batch: FeeBatch, amount: Int) -> Bool {
  let current: Data = FeeSettings {
    config: FeeConfig {
      fee_bps: batch.rate,
      flat_fee_lovelace: batch.base,
      treasury: treasury(),
    },
  }
  run(
    Transaction {
      ..paying(batch.specs, amount),
      reference_inputs: [settings_input_with(settings_policy, current)],
    },
  )
}

// The policy aborts on underpayment. Replay the same generator and seed in
// both properties so that only the tagged treasury amount changes.
test batch_fee_exact(batch via fee_batch()) {
  batch_payment(batch, batch_fee(batch))
}

test batch_fee_one_lovelace_short(batch via fee_batch()) fail {
  batch_payment(batch, batch_fee(batch) - 1)
}

// At 20 bps each grant contributes 4,000.5 lovelace plus the flat fee.
fn two_half_lovelaces(payment: Int) -> Bool {
  let spec = Spec { ada: 2_000_250, tok: 0 }
  run(paying([spec, spec], payment))
}

test batch_fee_rounds_once() {
  two_half_lovelaces(10_008_001)
}

test batch_fee_rounded_per_grant() fail {
  two_half_lovelaces(10_008_000)
}

// Each 2,500 ADA grant owes 5 ADA flat plus 5 ADA at 20 bps.
fn two_ten_ada_fees(payment: Int) -> Bool {
  let spec = Spec { ada: 2_500_000_000, tok: 0 }
  run(paying([spec, spec], payment))
}

test batch_fee_twenty_ada_covers_both() {
  two_ten_ada_fees(20_000_000)
}

test batch_fee_ten_ada_cannot_cover_both() fail {
  two_ten_ada_fees(10_000_000)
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

// Ledger validity intervals include the first slot and exclude the last bound.
fn window(lower: Int, upper: Int) -> interval.Interval {
  interval.Interval {
    lower_bound: interval.after(lower).lower_bound,
    upper_bound: interval.entirely_before(upper).upper_bound,
  }
}

fn with_times(s: Int, e: Int, r: Int) -> Bool {
  create_in(s, e, r, interval.between(lb, ub))
}

fn create_in(s: Int, e: Int, r: Int, range: interval.Interval) -> Bool {
  let name = receipt_name(seed(), 0)
  let d = vesting_types.VestingDatum {
    ..datum_for(bundle(one(), name)),
    start_time: s,
    end_time: e,
    recovery_time: r,
  }
  let tx = tx_with(
    [grant_output(d, value_for(one(), name)), fee_output(fee_for([one()]))],
    mint_n(1),
  )
  run(Transaction { ..tx, validity_range: range })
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

test creation_after_end_based_gap() {
  with_times(start, end, end + gap + 1)
}

test creation_before_upper_based_gap() fail {
  with_times(100, 200, ub + gap - 1)
}

test creation_after_upper_based_gap() {
  with_times(100, 200, ub + gap + 1)
}

test creation_upper_touches_end_both_endpoint_types() {
  and {
    create_in(start, end, end + gap, interval.before(end)),
    create_in(start, end, end + gap, interval.entirely_before(end)),
  }
}

test creation_exclusive_upper_still_uses_end_if_later() fail {
  create_in(start, end, end + gap - 1, interval.entirely_before(ub))
}

test creation_crossing_end_requires_gap_from_upper() fail {
  create_in(start, end, end + gap, window(end - 1, end + 1))
}

test creation_crossing_end_with_full_gap() {
  create_in(start, end, end + gap + 1, window(end - 1, end + 1))
}

test creation_crossing_latest_allowed_upper() fail {
  create_in(100, 200, ub + gap, window(ub - 1, ub + 1))
}

test creation_exclusive_upper_at_cutoff() {
  create_in(100, 200, ub + gap, interval.entirely_before(ub))
}

test creation_exclusive_upper_one_late_still_rejected() fail {
  create_in(100, 200, ub + gap, interval.entirely_before(ub + 1))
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

// ------------------------------------------------------------- vesting deadlines

// The same receipt-backed input for Claim and Cancel. A partial claim leaves
// the receipt with the original datum. A terminal spend has no continuation.
fn spend_grant(
  action: vesting_types.VestingRedeemer,
  range: interval.Interval,
  locked: Int,
) -> Bool {
  let spec = Spec { ada: 1_000_000_000, tok: 0 }
  let name = receipt_name(seed(), 0)
  let datum = datum_for(bundle(spec, name))
  let input = Input { output_reference: seed(), output: grant(spec, 0) }
  let signer = when action is {
    vesting_types.Claim -> beneficiary
    vesting_types.Cancel -> employer
  }
  let outputs = if locked == 0 {
    [
      Output {
        ..input.output,
        address: from_verification_key(signer),
        datum: transaction.NoDatum,
      },
    ]
  } else {
    let value = assets.from_lovelace(locked) |> assets.add(own_policy, name, 1)
    [grant_output(datum, value)]
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [input],
    outputs,
    extra_signatories: [signer],
    validity_range: range,
  }
  linear_vesting.linear_vesting.spend(
    Some(datum),
    action,
    input.output_reference,
    tx,
  )
}

fn claim(range: interval.Interval, locked: Int) -> Bool {
  spend_grant(vesting_types.Claim, range, locked)
}

// 1,000 lovelace vest per millisecond. The validator uses the numeric lower
// bound even if exclusive, regardless of how late the transaction may land.
test claim_first_millisecond() {
  let rest = 999_999_000
  and {
    !claim(window(start - 1, start + 2), rest),
    !claim(interval.after(start), rest),
    !claim(interval.entirely_after(start), rest),
    claim(interval.after(start + 1), rest),
    !claim(interval.after(start + 1), rest - 1),
  }
}

test claim_before_or_at_start_must_preserve_everything() {
  and {
    claim(interval.after(start - 1), 1_000_000_000),
    claim(interval.after(start), 1_000_000_000),
    !claim(interval.after(start - 1), 999_999_999),
    !claim(interval.after(start), 999_999_999),
  }
}

test claim_crossing_end_still_owes_remainder() {
  let range = window(end - 1_000, end + 1)
  and {
    claim(range, 1_000_000),
    !claim(range, 999_999),
    !claim(range, 0),
  }
}

test full_claim_requires_lower_at_least_end() {
  and {
    !claim(interval.between(end - 2, end - 1), 0),
    !claim(interval.entirely_after(end - 1), 0),
    claim(interval.after(end), 0),
    claim(interval.entirely_after(end), 0),
    claim(interval.after(end + 1), 0),
  }
}

test claim_missing_lower_bound() fail {
  claim(interval.before(end + 1), 0)
}

fn recover(range: interval.Interval) -> Bool {
  spend_grant(vesting_types.Cancel, range, 0)
}

test recovery_range_must_be_entirely_after_deadline() {
  let deadline = end + gap
  and {
    !recover(interval.between(deadline - 2, deadline - 1)),
    !recover(window(deadline - 1, deadline + 2)),
    !recover(window(deadline, deadline + 2)),
    recover(interval.entirely_between(deadline, deadline + 2)),
    recover(interval.after(deadline + 1)),
    !recover(interval.before(deadline + 1)),
  }
}

// ------------------------------------------------------------- fee deadlines

const apply_delay = 20_000

// Reuse the authenticated Settings output and change only the inline datum.
// The proposal's successor is exactly the input used for Apply.
fn change_fee(
  action: settings_types.SpendRedeemer,
  range: interval.Interval,
) -> Bool {
  let settings = settings_input()
  let current: Data = FeeSettings { config: fee_config() }
  let next: Data = FeeSettings {
    config: FeeConfig { ..fee_config(), fee_bps: bps + 1 },
  }
  let pending = settings_types.SettingsDatum {
    current,
    next: Some(next),
    next_apply: Some(ub + apply_delay),
  }
  let (before, after) = when action is {
    settings_types.Propose { .. } ->
      (
        settings_types.SettingsDatum { current, next: None, next_apply: None },
        pending,
      )
    settings_types.Apply { .. } ->
      (
        pending,
        settings_types.SettingsDatum {
          current: next,
          next: None,
          next_apply: None,
        },
      )
    settings_types.Close -> fail
  }
  let input = Input {
    ..settings,
    output: Output { ..settings.output, datum: InlineDatum(before) },
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [input],
    outputs: [Output { ..settings.output, datum: InlineDatum(after) }],
    extra_signatories: [employer],
    validity_range: range,
  }
  let admin = VerificationKey(employer)
  settings_typed.settings_typed.spend(
    seed(),
    admin,
    admin,
    apply_delay,
    settings_token,
    Some(before),
    action,
    input.output_reference,
    tx,
  )
}

fn propose(range: interval.Interval) -> Bool {
  change_fee(settings_types.Propose { out_ix: 0 }, range)
}

test proposal_upper_must_leave_full_delay() {
  and {
    propose(interval.before(ub - 1)),
    propose(interval.before(ub)),
    propose(interval.entirely_before(ub)),
    !propose(interval.entirely_before(ub + 1)),
    !propose(window(ub - 1, ub + 1)),
    !propose(interval.between(ub + 1, ub + 2)),
  }
}

test proposal_missing_upper_bound() fail {
  propose(interval.after(lb))
}

fn apply_fee(range: interval.Interval) -> Bool {
  change_fee(settings_types.Apply { out_ix: 0 }, range)
}

test apply_lower_must_reach_next_apply() {
  let deadline = ub + apply_delay
  and {
    !apply_fee(interval.between(deadline - 2, deadline - 1)),
    !apply_fee(window(deadline - 1, deadline + 2)),
    !apply_fee(interval.entirely_after(deadline - 1)),
    apply_fee(interval.after(deadline)),
    apply_fee(interval.entirely_after(deadline)),
    apply_fee(interval.after(deadline + 1)),
  }
}

test apply_missing_lower_bound() fail {
  apply_fee(interval.before(ub + apply_delay + 1))
}
