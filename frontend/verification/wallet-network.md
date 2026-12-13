# Rejecting a mainnet wallet and reconnecting on preprod

On 2026-12-13 UTC, Salaria at `05b6b39` ran on Linux in an isolated
Chrome 159.0.8154.58 profile with extensions disabled. The app used its
live preprod configuration and keyless Koios. A CIP-30 test wallet supplied
the network ID and a public test address. It held no signing keys.

## Browser procedure and results

1. Before loading Salaria, inject a test provider into `window.cardano`.
   Log wallet calls. Make `signTx`, `signData` and `submitTx` fail if called.
   Limit Chrome to the local app and its preprod proxy. Block transaction
   submission and monitor the request log.
2. Return `1` from `getNetworkId()` and click **Connect TestWallet**.
   Only `enable` and `getNetworkId` ran. The app displayed the message below,
   kept **Connect TestWallet** enabled and showed no connected address.
   Neither **Employer** nor **Beneficiary** offered a transaction action.
   There were zero Koios requests during this step.
3. Without reloading, have the same provider return `0` and the public address
   of the preprod beneficiary. Reconnect. The warning cleared, the address and
   **Disconnect** appeared, and the dashboard loaded the live fee of 5 tADA
   per grant plus 0.2%. **Beneficiary** showed the existing grants and the
   remaining 54.363631 tADA on the original 100 tADA grant.

> Your wallet is on mainnet. Switch it to preprod and connect again.

![Salaria rejecting the simulated mainnet wallet in Chrome](wallet-network-rejected.png)

Neither step requested a signature or submitted a transaction. No real
wallet changed networks. The test covers the mainnet guard. Network ID 0
alone cannot distinguish preprod from other Cardano test networks.
