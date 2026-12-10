//// Ochre Grants: `grant_receipt` minting policy.
////
//// Mints one receipt NFT per grant (an output at the library linear vesting
//// script) only when, in the same transaction:
////
//// 1. the `seed` named in the redeemer is spent (unique receipt names);
//// 2. no vesting UTxO is spent (so claim continuations never count as grants);
//// 3. every vesting output is a well-formed grant holding exactly one new
////    receipt, listed in its bundle (`ochre/grant.grant_ada_total`);
//// 4. the treasury from the Settings UTxO (read as a reference input, found by
////    its NFT) is paid, in outputs tagged with inline datum `seed`, at least
////    `flat_fee_lovelace * n + floor(sum(ada_total) * fee_bps / 10_000)`;
//// 5. exactly the receipts `receipt_name(seed, 0..n-1)` are minted, 1 each.
////
//// Burning receipts is always allowed.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use ochre/grant.{
  expected_receipts, fee_config_valid, grant_ada_total, is_vesting_address,
  paid_to, required_fee, upper_bound,
}
use ochre/types.{BurnReceipts, FeeSettings, MintReceipts, ReceiptRedeemer}

/// Parameters (fixed in the script hash):
/// - `vesting_hash`: hash of the library `linear_vesting` script;
/// - `settings_policy` / `settings_token_name`: the Settings NFT. Must be the
///   genuine `settings_typed` instance, never taken from a datum/redeemer;
/// - `lovelace_cap`: max lovelace a grant may hold above its scheduled ada
///   (min-UTxO room). Preprod: <= 5 ADA;
/// - `min_recovery_gap`: ms between `max(end_time, tx upper bound)` and the
///   earliest `recovery_time`. Preprod: >= 30 days (2_592_000_000).
validator grant_receipt(
  vesting_hash: ScriptHash,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  lovelace_cap: Int,
  min_recovery_gap: Int,
) {
  mint(redeemer: ReceiptRedeemer, own_policy: PolicyId, self: Transaction) {
    when redeemer is {
      MintReceipts { seed } -> {
        // 1. The seed is spent.
        expect
          list.any(self.inputs, fn(input) { input.output_reference == seed })
        // 2. No vesting UTxO is spent.
        expect
          !list.any(
            self.inputs,
            fn(input) { is_vesting_address(input.output.address, vesting_hash) },
          )
        // 3. Every vesting output is a well-formed grant with one receipt.
        let receipts = expected_receipts(
          seed,
          list.count(
            self.outputs,
            fn(output) { is_vesting_address(output.address, vesting_hash) },
          ),
        )
        let ub = upper_bound(self.validity_range)
        let (n, ada_sum) = list.foldl(
          self.outputs,
          (0, 0),
          fn(output, acc) {
            if is_vesting_address(output.address, vesting_hash) {
              (
                acc.1st + 1,
                acc.2nd + grant_ada_total(
                  output,
                  own_policy,
                  receipts,
                  ub,
                  lovelace_cap,
                  min_recovery_gap,
                ),
              )
            } else {
              acc
            }
          },
        )
        expect n > 0
        // 4. The fee from Settings is paid to the treasury.
        let settings = get_settings_datum(
          self,
          settings_policy,
          settings_token_name,
        )
        expect FeeSettings { config }: FeeSettings = settings.current
        expect fee_config_valid(config)
        expect
          paid_to(self.outputs, config.treasury, seed) >= required_fee(
            config,
            n,
            ada_sum,
          )
        // 5. Exactly one receipt per grant.
        assets.tokens(self.mint, own_policy) == receipts
      }
      BurnReceipts ->
        dict.foldl(
          assets.tokens(self.mint, own_policy),
          True,
          fn(_name, quantity, ok) { ok && quantity < 0 },
        )
    }
  }

  else(_) {
    fail
  }
}
