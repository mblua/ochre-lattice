# Ochre Grants — frontend (preprod)

Vite + React + TypeScript dApp for Ochre Grants. Three screens:

- **Employer**: connect a CIP-30 wallet, create 1–3 grants (ADA + optional token, start / end / recovery), see the fee breakdown, sign one transaction.
- **Beneficiary**: see your grants, the vested amount live, and claim (partial claims allowed).
- **Dashboard**: the current protocol fee, any pending fee change and when it can apply, and the grants you created (receipt-backed only).

## Run it (one command)

```bash
cp frontend/.env.example frontend/.env.local   # then edit: your own preprod provider key
just -f frontend/Justfile dev                  # http://localhost:5173
```

With no `.env.local`, the app starts in **mock mode** (demo data, nothing sent on chain, a "demo wallet" button).

Set `VITE_API_MODE=live` for real preprod transactions. Use a CIP-30 wallet (Eternl, Lace, …) switched to **preprod**. The app refuses mainnet. Live mode reads the deployed script ids from `deployments/preprod.json` and uses the off-chain client (`off-chain/`, linked as `ochre-lattice-off-chain`); `just -f frontend/Justfile build` builds `off-chain/` first if needed.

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

## Other commands

```bash
just -f frontend/Justfile build   # type-check + production build into frontend/dist
just -f frontend/Justfile test    # unit tests (vitest)
just -f frontend/Justfile clean
```

## Third-party code

No templates were copied. The live API wraps our own off-chain client (`off-chain/`). Dependencies: [MeshJS](https://meshjs.dev) (`@meshsdk/core`, `@meshsdk/core-cst`, Apache-2.0), [Contracts Library MeshJS package](https://github.com/input-output-hk/contracts-library) (`@contracts-library/meshjs`, used for `vestedQuantity`), React, Vite, Vitest, `vite-plugin-node-polyfills`, `vite-plugin-wasm`.
