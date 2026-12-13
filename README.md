# Salaria

Salaria lets a Cardano team fund a vesting grant once. The employer locks
test ADA (tADA) and optional native tokens on **preprod**. The beneficiary
can claim funds as they vest linearly, without waiting for the employer to
sign each payout. After the recovery deadline the employer can recover
everything left, including vested funds. Claim before that deadline.

**Team** — AgentsCommander · [Mariano Blua](https://github.com/mblua)

## Run on preprod

Install [just](https://just.systems), [Aiken](https://aiken-lang.org)
`v1.1.24` and Node.js 22.12+ with npm. For transactions, use Chrome with a
CIP-30 wallet such as Lace. Select **Preprod** in the wallet and double-check
the network before connecting. For this walkthrough, use separate employer
and beneficiary accounts with test ADA for fees and collateral. The employer
also needs the assets to lock and the protocol fee.

### One-time setup

Clone the project and copy the [frontend example](frontend/.env.example).

```bash
git clone https://github.com/mblua/ochre-lattice.git
cd ochre-lattice
cp frontend/.env.example frontend/.env.local
```

In `frontend/.env.local`, change the mode and provider as shown below.
Keep both key fields empty for keyless Koios.

```dotenv
VITE_NETWORK=preprod
VITE_API_MODE=live
VITE_PROVIDER=koios
VITE_BLOCKFROST_PROJECT_ID=
VITE_KOIOS_TOKEN=
```

For a personal provider key, fill in `VITE_KOIOS_TOKEN` or switch to
`VITE_PROVIDER=blockfrost` and set `VITE_BLOCKFROST_PROJECT_ID` to your
preprod project ID. Keep these values in the ignored local file. All
`VITE_*` values are visible in the browser. Never enter a seed phrase or
signing key in the app or its configuration.

### Start the app

Run this single command from the repository root after setup.

```bash
just app
```

It builds the blueprint and transaction client, installs npm dependencies
as needed and starts Vite. Open the **Local** URL printed by Vite, usually
[localhost:5173](http://localhost:5173). Vite picks another port if 5173 is
busy. No Demeter key or root `.env` change is needed for the browser.

If you see **Mock data**, check `VITE_API_MODE=live` and restart the server.
The unchanged example and a missing local file both select mock mode.

Local Vite proxies Koios requests under `/koios`. A static site such as the
planned [salaria.fi](https://salaria.fi/) must use keyless access and needs
Koios to allow its browser origin. See the [hosted build checks](frontend/README.md#hosted-build-public-site).

### Create and claim a grant in Chrome

1. Copy the beneficiary's preprod receive address. Connect the employer in
   Salaria with **Connect Lace** and approve access. Open **Employer**,
   check that the protocol fee loads, then enter the recipient, assets
   and schedule. Check the recovery date before signing.
   Choose **Preview transactions**, review the amounts and fees, then sign
   in Lace. Wait for confirmation.
2. Choose **Disconnect** in Salaria. Switch to the beneficiary account in
   Lace, then reconnect and check the address shown in Salaria. If the old
   account persists, revoke the site's connection in Lace and connect again.
3. Open **Beneficiary** and find the grant. **Vested** follows the schedule.
   **Claimable now** estimates the payout before network fees using the
   schedule one minute ago. For a grant ending at 12:00 UTC, the app offers
   the final claim at 12:01 UTC. Choose **Claim vested amount**, review the
   transaction in Lace and sign. After confirmation, check the updated balance.

For grants with scheduled ADA, the app locks at least 3 tADA. For example,
a 2 tADA grant locks 3 tADA. The extra 1 tADA counts toward the output
minimum, stays outside the schedule and goes to the beneficiary with the
final payout. A token-only grant uses the network minimum at creation.
On partial claims, check the preview for any ADA your wallet must add to
keep the grant open.

See the recorded preprod checks for [two partial claims](frontend/verification/second-claim.md),
[cancelling a signature](frontend/verification/claim-cancellation.md) and
[reconnecting on preprod](frontend/verification/wallet-network.md).

## How grants work

| Script | Role |
| --- | --- |
| Linear vesting | Holds the assets and enforces the claim schedule and recovery deadline. |
| Settings | Stores the fee and treasury address. The administrator can apply a proposed fee change after a delay. |
| Grant receipt | Checks each new grant and the total fee, then mints one receipt NFT per grant. The receipt stays in the grant through partial claims and identifies it in the app. |

The initial protocol fee is **5 tADA per grant plus 0.2% of the scheduled
ADA**. The employer pays the treasury when creating grants. The percentage
is rounded down to whole lovelace per transaction. Two 100 tADA grants in
one transaction cost 10.4 tADA in protocol fees. A token-only grant incurs
just the flat protocol fee. Network fees and minimum ADA top-ups are separate.
See the [protocol specification](spec/grants.md) and [preprod deployment](#preprod-deployment).

## Development

```bash
just build                               # Aiken blueprint, MeshJS client and React frontend
just test                                # Component tests and integration checks
CARDANO_INIT_REQUIRE_DEVNET=1 just test  # Require the full devnet run
just test-integration                    # Run the devnet suite on its own
```

Install [Yaci DevKit](devnet/README.md) for the end-to-end tests. If you
use a Node version manager, run the tests with the Node version that has
`yaci-devkit` installed. A normal test run can skip devnet when the CLI is
missing. The strict command fails if the devnet cannot run.

To work on one component, use `just -f <dir>/Justfile --list`
with `on-chain`, `off-chain`, `frontend` or `devnet`.

The [grant conservation test](off-chain/src/conservation.test.ts) runs 36
cases with seed `150408`. It builds and evaluates transactions offline,
then checks each scheduled asset after repeated claims and a final claim
or recovery. The [receipt tests](on-chain/validators/grant_receipt.test.ak)
check exact and underpaid batch fees. To replay the Aiken run with seed
`20261213`, run `cd on-chain && aiken check --seed 20261213`.
Keep minimized failures as fixed examples in the corresponding test file.

### Grant batches

Use **Create grants** in the app to [preview and sign batches](frontend/README.md).
The client groups up to three grants per transaction and checks the
[transaction budget](spec/grant-budget.md) before signing. Review the
recipients, locked ADA, protocol fee and network fee for each transaction.
After an interruption, reconnect the same wallet in the same browser and
check any pending transaction before continuing. Clearing site data or
switching browsers loses this local progress.

For the TypeScript client, use `OchreClient.planGrants` for a preview and
`createGrants` for one transaction. Refresh the plan after each confirmation
and keep confirmed rows out of the next call. See the [batch rules](spec/grants.md#creating-a-batch-in-the-client).

### Recover an overdue grant

Run `just build` first. Use the [network configuration](#network) and a
gitignored `off-chain/.env` based on `off-chain/.env.example`. For recovery,
`MNEMONIC` must belong to the locker who created the grant. Fund that wallet
for fees and collateral. Run these commands from the repository root.

```bash
just -f off-chain/Justfile list
just -f off-chain/Justfile recover <receiptUnit>
```

Copy the receipt unit from `list`, which also prints the recovery deadline
in UTC. Recovery starts at the first slot **strictly after** that deadline.
Check the network, destination and all remaining quantities before typing
`recover`. This sends the entire balance of the current grant, including
the receipt and any unclaimed vested funds, to the locker’s change address.
The locker pays the network fee separately. If a claim spends that input
first, run the command again and review the new balance.

### Close Settings permanently

**Burning the Settings NFT permanently stops new grants under this deployment.**
Beneficiaries can still claim existing grants. Keep the deployment record.
Test closure only on disposable devnet Settings, never on the shared preprod
deployment.

```bash
just -f off-chain/Justfile close-settings
```

The CLI needs its usual `MNEMONIC` configuration and the separate
`ADMIN_MNEMONIC` for the Settings administrator. Check the network and
type the exact Settings policy ID from the intended deployment record
(`deployments/devnet.json` for local testing). Both commands require an
interactive terminal and abort before signing on a mismatched answer.

The [devnet tests](#development) exercise closure with disposable wallets.
See [grant transitions](spec/grants.md#transactions) for the on-chain rules.

## Network

The browser uses `frontend/.env.local` and the [preprod deployment record](deployments/preprod.json).
The operator CLI reads the tracked [root .env](.env), which defaults to
`CARDANO_NETWORK=preprod`. For preprod CLI commands, keep `INDEXER_URL` empty
and put your `DEMETER_API_KEY` in the ignored `off-chain/.env` using
[the CLI example](off-chain/.env.example). Keep secrets out of the root file.

For a persistent local devnet, `just -f devnet/Justfile dev` populates the
connection fields in the root file. The CLI uses that devnet whenever
`INDEXER_URL` is set. See [devnet setup and cleanup](devnet/README.md).

## Preprod deployment

Deployed to **preprod** on 2026-12-12 from commit `2a8526e`. See the full record in [`deployments/preprod.json`](deployments/preprod.json).

| Item | Value |
| --- | --- |
| Vesting script hash | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` |
| Vesting script address | `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq` |
| Grant receipt policy ID | `5b88fc8f68766aa1a20a8621cf1327ad95b0409ea34ea88de1fa35c4` |
| Fee settings policy ID | `c72364916067d66ba6f4f35c158ac3d6a4f17bd6185c3098d2840667` (token name `settings`, hex `73657474696e6773`) |
| Fee settings address | `addr_test1wrrjxey3vpnav6ax7ne4c9v2c0t2futm6cv9cvyc62zqvecx0v2d6` |
| Settings launch tx | [`91fdf16a…3d3c252c`](https://preprod.cardanoscan.io/transaction/91fdf16a78b3f1896f48dacb721e671224f6082811013974fc82b0e43d3c252c) |

At creation, a grant can hold up to the greater of 5 tADA or its scheduled
ADA amount. The minimum recovery gap is 30 days. Settings enforces a one-day
fee change delay. The deployment uses `contracts-library-aiken` v0.2.0 (commit `14845802e638f57c1a241a667fcc3fda1ba042fe`) and our `grant_receipt` validator.

After [configuring the CLI](#network), run `just -f off-chain/Justfile fee` or `just -f off-chain/Justfile list`.

## Credits

- Generated by [`cardano-init`](https://github.com/input-output-hk/cardano-init) (first commit).
- [`input-output-hk/contracts-library-aiken`](https://github.com/input-output-hk/contracts-library-aiken) v0.2.0 (Apache-2.0) provides the linear vesting and settings logic, as an Aiken dependency. `on-chain/validators/linear_vesting.ak` and `on-chain/validators/settings_typed.ak` are copied unchanged (apart from a credit header) from the reference validators of [`input-output-hk/contracts-library`](https://github.com/input-output-hk/contracts-library) v0.2.0. The off-chain code builds on the npm package `@contracts-library/meshjs` 0.2.0. Our own on-chain work is the `grant_receipt` validator and its tests.
- `scripts/validate-branch-name.mjs`, `.github/workflows/validate-branch-name.yml` and `.github/ISSUE_TEMPLATE/` come from `engineering-standards` (`github-issues` area), a private toolkit of the repository owner written before this hackathon.
- Grant property tests use [fast-check](https://github.com/dubzzz/fast-check) and [aiken-lang/fuzz](https://github.com/aiken-lang/fuzz).
- The [frontend](frontend/README.md#third-party-code) uses React, Vite and [MeshJS](https://meshjs.dev). The integration tests use [Yaci DevKit](https://devkit.yaci.xyz).
- The Órbita frontend uses [DM Sans](https://github.com/googlefonts/dm-fonts) by the DM Sans Project Authors under the [SIL Open Font License 1.1](frontend/public/fonts/DM-Sans-OFL.txt).
