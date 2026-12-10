//// AUDIT attack tests for `grant_receipt` (cdx-security-auditor-v1).
//// See room-shared/audit/02-code-review-m1.md.
////
//// These close the gaps found by mutation testing: each test below is the
//// only one in the suite that fails when the named check is removed from the
//// policy. `audit_ok_control` proves the fixtures are a valid transaction, so
//// every `fail` test changes exactly one thing.

use aiken/collection/list
use aiken/interval
use cardano/address.{
  Address, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{AssetName, Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/types as settings_types
use contracts_library/vesting/types as vesting_types
use grant_receipt
use ochre/grant.{bps_denominator, receipt_name}
use ochre/types.{FeeConfig, FeeSettings, MintReceipts}

// ----------------------------------------------------------------- fixtures

const vesting_hash = #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

const settings_policy =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const settings_token = "settings"

const own_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const employer = #"e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1"

const beneficiary = #"b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"

const treasury_key = #"77777777777777777777777777777777777777777777777777777777"

const cap = 5_000_000

const gap = 2_592_000_000

const flat = 5_000_000

const bps = 20

const lb = 1_000_000

const ub = 2_000_000

const start = 3_000_000

const end = 4_000_000

const ada = 1_000_000_000

fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: 0,
  }
}

/// The seed of an OLDER, finished grant whose receipt was released.
fn old_seed() -> OutputReference {
  OutputReference {
    transaction_id: #"9999999999999999999999999999999999999999999999999999999999999999",
    output_index: 3,
  }
}

fn treasury() -> Address {
  from_verification_key(treasury_key)
}

fn settings_input(config: FeeConfig) -> Input {
  let current: Data = FeeSettings { config }
  let datum: Data = settings_types.SettingsDatum {
    current,
    next: None,
    next_apply: None,
  }
  Input {
    output_reference: OutputReference {
      transaction_id: #"2222222222222222222222222222222222222222222222222222222222222222",
      output_index: 0,
    },
    output: Output {
      address: from_script(settings_policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(settings_policy, settings_token, 1),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

fn config() -> FeeConfig {
  FeeConfig { fee_bps: bps, flat_fee_lovelace: flat, treasury: treasury() }
}

fn wallet_input(ref: OutputReference, value: Assets) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: from_verification_key(employer),
      value,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

fn seed_input() -> Input {
  wallet_input(seed(), assets.from_lovelace(10_000_000_000))
}

/// One ada grant holding receipt `receipt`, plus `extra` bundle entries
/// (sorted after ada, before the receipt) and `extra_lovelace` on top.
fn grant_with(
  receipt: AssetName,
  extra: List<vesting_types.VestedAsset>,
  extra_lovelace: Int,
) -> Output {
  let vesting = list.concat(
    [vesting_types.VestedAsset { policy: "", name: "", total: ada }, ..extra],
    [vesting_types.VestedAsset { policy: own_policy, name: receipt, total: 1 }],
  )
  let datum: Data = vesting_types.VestingDatum {
    beneficiary: VerificationKey(beneficiary),
    locker: VerificationKey(employer),
    vesting,
    start_time: start,
    end_time: end,
    recovery_time: end + gap,
  }
  Output {
    address: from_script(vesting_hash),
    value: assets.from_lovelace(ada + extra_lovelace)
      |> assets.add(own_policy, receipt, 1),
    datum: InlineDatum(datum),
    reference_script: None,
  }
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

fn fee(c: FeeConfig, ada_sum: Int) -> Int {
  c.flat_fee_lovelace + ada_sum * c.fee_bps / bps_denominator
}

fn new_receipt() -> AssetName {
  receipt_name(seed(), 0)
}

fn tx(
  inputs: List<Input>,
  c: FeeConfig,
  outputs: List<Output>,
  mint: Assets,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    reference_inputs: [settings_input(c)],
    outputs,
    mint,
    validity_range: interval.between(lb, ub),
  }
}

fn run(t: Transaction) -> Bool {
  grant_receipt.grant_receipt.mint(
    vesting_hash,
    settings_policy,
    settings_token,
    cap,
    gap,
    MintReceipts { seed: seed() },
    own_policy,
    t,
  )
}

// -------------------------------------------------------------- control

test audit_ok_control() {
  run(
    tx(
      [seed_input()],
      config(),
      [grant_with(new_receipt(), [], 0), fee_output(fee(config(), ada))],
      assets.from_asset(own_policy, new_receipt(), 1),
    ),
  )
}

// -------------------------------------------------------------- attacks

/// Kills mutant `receipt_in_set`. A released receipt from an OLD grant is put
/// in the new grant (so the grant looks receipt-backed), while the freshly
/// minted receipt goes to the employer's wallet. Mint is exact and the fee is
/// paid, so only `dict.has_key(receipts, receipt)` stops it. Without that
/// check the old receipt is "re-issued" through the policy and two UTxOs claim
/// to be grant #0 of this tx.
test audit_recycled_receipt_rides_new_grant() fail {
  let old = receipt_name(old_seed(), 0)
  run(
    tx(
      [
        seed_input(),
        wallet_input(
          old_seed(),
          assets.from_lovelace(2_000_000) |> assets.add(own_policy, old, 1),
        ),
      ],
      config(),
      [
        grant_with(old, [], 0),
        fee_output(fee(config(), ada)),
        Output {
          address: from_verification_key(employer),
          value: assets.from_lovelace(2_000_000)
            |> assets.add(own_policy, new_receipt(), 1),
          datum: NoDatum,
          reference_script: None,
        },
      ],
      assets.from_asset(own_policy, new_receipt(), 1),
    ),
  )
}

/// Kills mutant `fee_bps_upper`. The dev's `settings_bps_over_100_percent`
/// fails only because the fee is underpaid; here the fee IS paid at the bad
/// rate, so only the `fee_bps <= 10_000` range check rejects it.
test audit_bps_over_100_percent_fully_paid() fail {
  let c = FeeConfig { ..config(), fee_bps: 10_001 }
  run(
    tx(
      [seed_input()],
      c,
      [grant_with(new_receipt(), [], 0), fee_output(fee(c, ada))],
      assets.from_asset(own_policy, new_receipt(), 1),
    ),
  )
}

/// Kills mutant `flat_nonneg`. A negative flat fee (bad governance proposal)
/// makes `required_fee` negative: 2 ADA bps - 5 ADA flat = -3 ADA, so even
/// paying the bps part alone passes unless `flat_fee_lovelace >= 0` is checked.
test audit_negative_flat_fee() fail {
  let c = FeeConfig { ..config(), flat_fee_lovelace: -5_000_000 }
  run(
    tx(
      [seed_input()],
      c,
      [
        grant_with(new_receipt(), [], 0),
        fee_output(ada * bps / bps_denominator),
      ],
      assets.from_asset(own_policy, new_receipt(), 1),
    ),
  )
}

/// Kills mutant `ada_name`. A bundle entry ("", "abc") is not lovelace for
/// the library (`quantity_of(value, "", "abc") == 0`), so a grant listing it
/// can't be claimed before `end_time`. The fee and lovelace are consistent,
/// so only the `name == ""` check for the ada policy rejects it.
test audit_ada_policy_with_name() fail {
  let bogus = vesting_types.VestedAsset {
    policy: "",
    name: "abc",
    total: 1_000_000,
  }
  run(
    tx(
      [seed_input()],
      config(),
      [
        grant_with(new_receipt(), [bogus], 1_000_000),
        fee_output(fee(config(), ada + 1_000_000)),
      ],
      assets.from_asset(own_policy, new_receipt(), 1),
    ),
  )
}
