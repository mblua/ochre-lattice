# Salaria — protocol spec

> Codename in code and packages: `ochre` (`OchreClient`, `on-chain/lib/ochre`,
> `ochre-lattice-off-chain`). Only the product name changed.

An employer locks ADA and tokens for a beneficiary on a linear schedule. One
transaction creates one or more grants, pays the protocol fee, and mints one
receipt NFT per grant. The receipt lives **inside** the grant.

Built on [contracts-library](https://github.com/input-output-hk/contracts-library)
v0.2.0 (preview, **not audited**):

- **Linear vesting** (used as-is): holds each grant and enforces claims and
  recovery. Spec: `docs/vesting/spec.md` in contracts-library.
- **Settings** (`settings_typed`, used as-is): holds the fee config. Changes
  wait `apply_delay`. Spec: `docs/settings/spec.md`.
- **`grant_receipt`** (ours): the minting policy below. It checks every lock
  on-chain (the library does not check locks) and checks the fee for every
  grant it issues.

## Actors

| Actor | Does |
|---|---|
| Employer (locker) | Creates grants; may recover what is left after `recovery_time`. |
| Beneficiary | Claims vested funds (library `Claim`). |
| Admin | Proposes and applies fee changes. Can close Settings with `apply_auth`. |
| Treasury | Receives fees. Address is in the fee config. |

## Assets

- **Grant**: a UTxO at the library vesting script address with an inline
  `VestingDatum`. Its bundle lists the scheduled assets and the receipt.
- **Receipt**: 1 token of the `grant_receipt` policy, named
  `blake2b_256(seed.tx_id ++ u16be(seed.output_index) ++ u16be(i))`.
  Listed in the bundle with total 1, so it vests as 0 until `end_time` and
  every claim must keep it in the continuation. The receipt unit is the
  grant's stable id. A full claim at or after `end_time` releases it.
- **Settings NFT**: identifies the Settings UTxO (library).

## Fee config (Settings `current`)

```
FeeSettings { config: FeeConfig { fee_bps: Int, flat_fee_lovelace: Int, treasury: Address } }
```

Wrapped in a one-field record because `settings_typed` accepts only
`Constr(0, [_])`. Launch values: `fee_bps = 20`, `flat_fee_lovelace = 5_000_000`.

Fee for a transaction creating `n` grants:
`flat_fee_lovelace * n + floor(sum(ada_total) * fee_bps / 10_000)`.
`ada_total` is the scheduled ada of a grant (0 if it schedules no ada).

## `grant_receipt` minting policy

Parameters (fixed in the script hash): `vesting_hash`, `settings_policy`,
`settings_token_name`, `lovelace_cap` (5 ADA), `min_recovery_gap` (30 days).

Redeemer `MintReceipts { seed }` succeeds only when **all** hold:

1. `seed` is spent by the transaction (in `inputs`).
2. No spent input is at the vesting script (any stake credential).
3. Every output whose payment credential is the vesting script is a grant
   (fail, never skip):
   - inline `VestingDatum`; beneficiary and locker hashes are 28 bytes;
   - `start_time < end_time < recovery_time` and
     `recovery_time >= max(end_time, tx_upper_bound) + min_recovery_gap`
     (the tx must have a finite upper bound);
   - bundle: 1–10 entries, strictly ascending, every total > 0; an ada entry
     is `("", "")`;
   - exactly one token of this policy, quantity 1, named in the set below;
   - native tokens equal the bundle totals exactly; no unlisted tokens;
   - `ada_total <= lovelace <= max(ada_total, lovelace_cap)`;
   - no reference script.
4. The Settings UTxO is a reference input (found by its NFT); its `current`
   casts to `FeeSettings`, with `0 <= fee_bps <= 10_000` and
   `flat_fee_lovelace >= 0`.
5. Lovelace in outputs paid to exactly `treasury` with inline datum `seed`
   is at least the fee.
6. The mint under this policy is exactly `{ receipt_name(seed, i): 1 }` for
   `i` in `0..n-1`, `n` = number of grants, `n >= 1`.

Redeemer `BurnReceipts` succeeds when every quantity under this policy is
negative.

## Transactions

| Tx | Inputs | Reference inputs | Outputs | Mint |
|---|---|---|---|---|
| Launch (admin) | admin seed | – | Settings UTxO (NFT + fee config) | Settings NFT |
| Create grants (employer) | employer seed + funds | Settings UTxO | n grants, fee to treasury (datum = seed), change | n receipts |
| Claim (beneficiary) | grant | – | payout, plus continuation (same datum, rest + receipt) if partial | – |
| Propose fee (admin) | Settings UTxO | – | Settings UTxO with `next`, `next_apply` | – |
| Apply fee (admin, at or after `next_apply`) | Settings UTxO | – | Settings UTxO with `current = next` | – |
| Recover (locker, strictly after `recovery_time`) | live grant | – | client returns all remaining assets to the locker | – |
| Close Settings (admin) | Settings UTxO | – | change to admin, no successor | burn 1 Settings NFT |

Claim and recover use the library's `Claim` and `Cancel` without running the
receipt policy. A key locker must sign `Cancel`. The validator lets the locker
choose the destination. The client pays the full current UTxO (including
the receipt, any extra lovelace and native tokens) to the locker’s change
address in a separate output. The wallet funds the network fee.

`Close` consumes the authenticated Settings input with the admin signature
and `Burn` destroys its unique NFT. The original launch seed is spent, so
the NFT cannot be reissued. New receipt mints lose their required reference
input. Existing grants still support both `Claim` and `Cancel` independently
of Settings.

### Deadlines and transaction validity (CARDANO-06)

Validators read the transaction's validity interval, never the wallet clock
or the time a block arrives. Cardano transactions use **[L, U)**, including
the start of the first valid slot L and excluding the start of the first
invalid slot U. The scripts see **POSIX milliseconds** since the Unix epoch.
Durations are in milliseconds too. Each row requires the named bound to be
finite. The other bound cannot substitute for it.

| Action | Required bound (POSIX ms) | Rule and equality |
|---|---|---|
| Create grants | Upper U | `start_time < end_time < recovery_time` and `recovery_time >= max(end_time, U) + min_recovery_gap`. The exact minimum is valid. |
| Claim | Lower L | Nothing scheduled vests through `start_time`. For `start_time < L < end_time`, each asset vests linearly, rounded down. A full claim is allowed when `L >= end_time`. |
| Recover | Lower L | The entire interval must be strictly after `recovery_time`. For an inclusive start, `L > recovery_time`. |
| Propose fee | Upper U | `next_apply >= U + apply_delay`. Equality is valid. The current fee stays in force. |
| Apply fee | Lower L | `L >= next_apply` for the pending proposal. The fee changes only when the admin's Apply transaction succeeds. |

Creation and proposal use the numeric U even when it is excluded. Claim and
Apply likewise use the numeric L even for an open start. Recovery checks
inclusivity explicitly. In a script test, `(recovery_time, U)` passes while
`[recovery_time, U)` fails. An interval that starts too early and crosses a
deadline still starts too early. Recovery opens a second way to spend the
grant. The beneficiary can still claim until the locker spends it.

#### How the client chooses slots

`OchreClient` uses the network's slot clock. Mesh rounds requested starts up
and ends down to slot boundaries. The client chooses these times before signing.

- **Create.** The requested end is now plus the transaction lifetime (default
  10 minutes). The client uses this unrounded end for the minimum recovery
  time and adds 1 second if the employer omits `recoveryTime`. The preprod
  gap is 30 days (2,592,000,000 ms).
- **Claim.** To allow for a lagging node, the client subtracts 60 seconds
  from now and rounds **down** to a slot start before computing the payout.
  The wallet's estimate can therefore exceed what this transaction releases.
- **Recover.** The client waits for the first slot starting strictly after
  `recovery_time`, even when the deadline itself is a slot start.
- **Propose.** The requested window runs from 60 seconds before now to
  60 seconds after now. The client sets `next_apply` to the **unrounded**
  end plus the delay (24 hours, or 86,400,000 ms, on preprod). Rounding U
  down can only increase the margin.
- **Apply.** The client rounds the later of `next_apply` and now minus
  60 seconds **up** to a slot start. The chain must reach that slot.

**Example for a beneficiary.** Your grant ends at 12:00:00.500 UTC on a
network with one-second slots starting on whole seconds. At 12:01:00.500
the claim starts at 12:00:00.000, still half a second short. A partial
claim leaves the receipt and the required balance locked. For a full claim,
build a new transaction at 12:01:01.000 or later. Waiting to sign the
earlier transaction does not move its start.

### Creating a batch in the client

The client supports up to three grants per transaction. This limit does not
change the minting policy. See [devnet measurements](grant-budget.md) for
the coverage of CARDANO-07 and CARDANO-08.

1. `planGrants` tries the next three rows in order, or fewer if the request
   is shorter. Each balanced transaction spends its own seed. Mesh excludes
   previous inputs and can spend previous change. Each preview references the
   active Settings output and rounds its own percentage fee.
2. The client reserves 10% of each active network limit for transaction size,
   memory and CPU steps. The size check includes the unsigned CBOR and room
   for each required key signature. A capacity failure shortens the batch by
   one row. An individual grant must fit intact. Invalid data, unavailable
   providers and insufficient funds stop the preview.
3. The network minimum depends on the actual output, including its token
   names and inline datum. If it exceeds both the scheduled ADA and the
   policy cap, the client rejects that grant before signing. A partial claim
   recalculates the minimum for the remaining assets with the same datum.
4. The employer reviews all recipients and costs. Each approval rebuilds one
   batch and checks Settings and fees against the preview. Only confirmed
   transactions advance the request. The next preview uses the remaining
   rows and the wallet's current UTxOs. Preview receipt IDs can change until
   the wallet signs.
5. The browser saves a signed transaction's hash and expected receipts
   before submission. After a reload it checks the hash before allowing a
   retry. A failed script or a missing transaction past expiry by 120 slots
   with its seed still unspent permits retrying those rows. A timeout alone
   leaves the batch pending. Progress belongs to that browser and account.

## Invariants

- Every grant with a receipt was checked on-chain at creation (rule 3) and
  paid the fee from the Settings in force (rules 4–5).
- A receipt stays inside its grant until `end_time` (library continuation rule).
- Receipt names are unique: the seed outref can be spent once.
- The employer cannot recover vested funds sooner than 30 days after
  `max(end_time, creation tx upper bound)`.

## Known limits

- The vesting script is shared by every library user, and the library does
  not check locks. Only grants carrying a receipt are Salaria grants; the
  frontend lists only those. The fee applies to Salaria grants, not to every
  lock at that address.
- The percentage fee counts ada only; token-only grants pay the flat fee.
- Listing grants scans the whole shared vesting address (all library users),
  then keeps receipt-backed UTxOs. Fine for the demo; a real indexer would
  query by receipt policy instead.
- After `recovery_time` the employer can take everything left, vested or
  not (library `Cancel`). Beneficiaries should claim before then.
- A receipt re-locked with its original datum after `end_time` shows the
  finished grant again; its funds are claimable at once by the beneficiary.
- A script beneficiary needs a registered stake credential to claim.
- Fee changes need an admin `Apply` transaction at or after `next_apply`.
- contracts-library v0.2.0 is a preview and is not audited.
