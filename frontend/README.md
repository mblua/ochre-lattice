# Salaria — frontend (preprod)

**Salaria: on-chain payroll for Cardano teams.** This is the web app for its first module, **Grants**: vesting in ADA and tokens. Vite + React + TypeScript. The Órbita interface has four screens.

- **Overview** shows scheduled ADA across grants still held for the beneficiary. The orbit tracks the vested share. Available ADA accounts for the one-minute delay and excludes fees, extra ADA and tokens. Choose **Review claims** to check individual assets before signing. In mock mode, the overview previews the demo wallet and offers illustrative currency conversions using fixed demo rates.
- **Employer** lets you create grants with ADA and an optional token, preview every transaction and sign one at a time.
- **Beneficiary**: see your grants, the vested amount live, and claim (partial claims allowed).
- **Dashboard**: the current protocol fee, any pending fee change and when it can apply, and the grants you created (receipt-backed only).

## Run it (one command)

Follow the [one-time preprod setup](../README.md#one-time-setup) to configure
keyless Koios or your own provider key. From the repository root run

```bash
just app
```

In Chrome, open the **Local** URL Vite prints, usually [localhost:5173](http://localhost:5173).

`just app` builds the contract blueprint (Aiken) and the off-chain client, then starts the dev server. Needs [Aiken](https://aiken-lang.org), Node 22.12+ and [just](https://just.systems). (`just -f frontend/Justfile dev` starts only the dev server, for when both are already built.)

With no `.env.local`, the app starts in **mock mode** (demo data, nothing sent on chain, a "demo wallet" button).

Set `VITE_API_MODE=live` for real preprod transactions. Use a CIP-30 wallet (Eternl, Lace, …) switched to **preprod**. The app refuses mainnet. Live mode reads the deployed script ids from `deployments/preprod.json` and uses the off-chain client (`off-chain/`, linked as `ochre-lattice-off-chain`).

For keyless preprod, set `VITE_PROVIDER=koios` and `VITE_API_MODE=live`, leaving both provider keys empty. On `localhost`, `127.0.0.1` or `[::1]`, use Vite dev or preview. It forwards `/koios` requests to Koios preprod because direct browser requests can fail CORS checks. Other hosts still contact Koios directly and require it to allow their origin.

In a multi-address wallet, grants are found for every address the wallet reports. Employers should still paste the beneficiary's main receive address.

### Create and resume grants

1. Add grants in the **Employer** tab. Each transaction supports up to three grants. The live client may split them further to fit the transaction budget. If a single grant cannot fit, edit the remaining grants using the error details.
2. Choose **Preview transactions**. Check each recipient, schedule, locked ADA, protocol fee and network fee. The total includes minimum ADA on outputs. Token quantities appear separately. Mock mode simulates a 0.2 ADA network fee per transaction.
3. Approve the first transaction. The app rebuilds it and checks the fee settings, amounts and fees before requesting a signature. After confirmation it previews only the remaining grants. Check the updated total and approve the next transaction separately.
4. After an interruption, reconnect the same wallet account in the same browser profile at the same site. If a hash is pending, choose **Check confirmation**. An unknown outcome blocks signing. A confirmed transaction advances the request. A proven failure or expiry unlocks only the unfinished grants for review. Declining the wallet signature submits nothing.

Preview saves unfinished grants, including addresses, amounts and schedules, in browser local storage. The app saves the transaction hash, receipt IDs and recovery data before submission. It keeps confirmed totals and receipts until you choose **Start a new request**. Mock data is separate and persists across reloads. Use a private browser profile you control. Clearing site data or switching browsers loses the resume record. Wallets that hide both reward and used addresses may lose access to it after a change-address rotation. In those cases check the dashboard and wallet history before creating any grants again.

### Environment (`frontend/.env.local`, gitignored)

| Var | Meaning |
|---|---|
| `VITE_NETWORK` | `preprod` (the only accepted value) |
| `VITE_PROVIDER` | `blockfrost` or `koios` |
| `VITE_BLOCKFROST_PROJECT_ID` | your Blockfrost **preprod** project id |
| `VITE_KOIOS_TOKEN` | optional Koios token |
| `VITE_API_MODE` | `mock` or `live` |
| `VITE_EXPLORER_URL` | explorer for tx links |

**Every `VITE_*` value is bundled into the page and visible to anyone who loads it.** Use your own key for local use only. The wallet signs; no mnemonic or signing key is ever needed here.

## Hosted build (public site)

The public build targets [salaria.fi](https://salaria.fi/) on Cardano **preprod**. Before launch, verify that Koios accepts browser requests from `https://salaria.fi`. The local Vite proxy is unavailable on the static site.

Every `VITE_*` value ends up in the bundle, so a site other people load must not contain any provider key. Build it with:

```bash
just -f frontend/Justfile build-hosted    # static files in frontend/dist
```

This forces keyless Koios on preprod (`VITE_PROVIDER=koios`, `VITE_API_MODE=live`, `VITE_NETWORK=preprod`). It **fails**:
- if `VITE_BLOCKFROST_PROJECT_ID` or `VITE_KOIOS_TOKEN` is set, either in the environment or in any `frontend/.env*` file (`.env.local` included);
- if `dist/` contains a key-like string (`preprod|preview|mainnet` + 32 characters) after the build.

Upload `frontend/dist` only after it succeeds. A normal `just -f frontend/Justfile build` also prints a warning when it bundles a Blockfrost key.

## Other commands

```bash
just -f frontend/Justfile build   # type-check + production build into frontend/dist
just -f frontend/Justfile test    # unit tests (vitest)
just -f frontend/Justfile clean
```

## Third-party code

No templates were copied. The live API wraps our own off-chain client (`off-chain/`). Dependencies: [MeshJS](https://meshjs.dev) (`@meshsdk/core`, `@meshsdk/core-cst`, Apache-2.0), [Contracts Library MeshJS package](https://github.com/input-output-hk/contracts-library) (`@contracts-library/meshjs`, used for `vestedQuantity`), React, Vite, Vitest, `vite-plugin-node-polyfills`, `vite-plugin-wasm`.
