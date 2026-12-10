//// AUDIT (cdx-security-auditor-v1), L-4: a grant at the maximum bundle size
//// (10 entries: ada + receipt + 8 tokens) must stay claimable mid-schedule
//// with the library `linear_vesting` validator. Aiken reports this test's
//// execution units; compare them with the per-tx limits (preprod: 14_000_000
//// mem, 10_000_000_000 cpu). See room-shared/audit/02-code-review-m1.md.

use aiken/collection/list
use aiken/interval
use aiken/primitive/bytearray
use cardano/address.{VerificationKey, from_script}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/vesting/types.{Claim, VestedAsset, VestingDatum}
use linear_vesting

const vesting_hash = #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

const receipt_policy =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const token_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const beneficiary = #"b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"

const employer = #"e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1"

/// ada + receipt + 8 tokens = 10 entries (the policy's maximum), sorted.
fn max_bundle() -> List<VestedAsset> {
  let tokens = list.map(
    list.range(1, 8),
    fn(i) {
      VestedAsset {
        policy: token_policy,
        name: bytearray.from_int_big_endian(i, 1),
        total: 1_000_000 * i,
      }
    },
  )
  [
    VestedAsset { policy: "", name: "", total: 1_000_000_000 },
    VestedAsset { policy: receipt_policy, name: #"01", total: 1 },
    ..tokens
  ]
}

fn value_of(bundle: List<VestedAsset>, ratio_num: Int, ratio_den: Int) {
  list.foldl(
    bundle,
    assets.zero,
    fn(a, acc) {
      let q = if a.total == 1 {
        1
      } else {
        a.total * ratio_num / ratio_den
      }
      assets.add(acc, a.policy, a.name, q)
    },
  )
}

test audit_claim_max_bundle_mid_schedule() {
  let bundle = max_bundle()
  let datum = VestingDatum {
    beneficiary: VerificationKey(beneficiary),
    locker: VerificationKey(employer),
    vesting: bundle,
    start_time: 0,
    end_time: 1_000_000,
    recovery_time: 3_000_000_000,
  }
  let raw: Data = datum
  let own_ref = OutputReference {
    transaction_id: #"3333333333333333333333333333333333333333333333333333333333333333",
    output_index: 0,
  }
  let addr = from_script(vesting_hash)
  let input = Input {
    output_reference: own_ref,
    output: Output {
      address: addr,
      value: value_of(bundle, 1, 1),
      datum: InlineDatum(raw),
      reference_script: None,
    },
  }
  // Half-way: half of each asset vested; the continuation keeps the other
  // half (rounded up by keeping total - floor(total/2)) and the receipt.
  let continuation = Output {
    address: addr,
    value: value_of(bundle, 1, 2),
    datum: InlineDatum(raw),
    reference_script: None,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [input],
    outputs: [continuation],
    extra_signatories: [beneficiary],
    validity_range: interval.between(500_000, 600_000),
  }
  linear_vesting.linear_vesting.spend(Some(datum), Claim, own_ref, tx)
}
