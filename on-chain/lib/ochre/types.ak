//// Ochre Grants types shared by the `grant_receipt` policy and its tests.

use cardano/address.{Address}
use cardano/transaction.{OutputReference}

/// The protocol fee config. Stored in the Settings UTxO (library
/// `settings_typed`) as `current = FeeSettings { config }`.
///
/// Fee for one transaction that creates `n` grants:
/// `flat_fee_lovelace * n + floor(sum(ada_total) * fee_bps / 10_000)`.
pub type FeeConfig {
  /// Percentage fee in basis points of the ada vested (20 = 0.2%).
  /// Must be in `0..=10_000`.
  fee_bps: Int,
  /// Flat fee per grant, in lovelace. Must be `>= 0`.
  flat_fee_lovelace: Int,
  /// Where fees are paid. Matched as a full address (payment + stake).
  treasury: Address,
}

/// `settings_typed` only admits values of shape `Constr(0, [_])`, so the
/// three-field `FeeConfig` is wrapped in this one-field record.
pub type FeeSettings {
  config: FeeConfig,
}

/// Redeemer of the `grant_receipt` minting policy.
pub type ReceiptRedeemer {
  /// Mint one receipt per vesting output created in the transaction.
  /// `seed` must be spent by the transaction; it makes the names unique.
  MintReceipts { seed: OutputReference }
  /// Burn receipts. Only negative quantities of this policy are allowed.
  BurnReceipts
}
