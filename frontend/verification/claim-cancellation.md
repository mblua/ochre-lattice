# Cancelling a preprod claim in Lace

On 2026-12-13 at 00:28 UTC, Salaria at `ece7388` ran on Linux in Google
Chrome 159.0.8154.58 with Lace 2.5.2. The local Vite server used keyless
Koios on Cardano preprod. Only request paths, methods and times were
needed to check for submissions.

## Browser check

1. Connect the beneficiary and open **Beneficiary**. Choose an eligible grant
   and record its claimed amount, unspent output and available balance.
2. Click **Claim vested amount**. When Lace requests the signature, select
   **Cancel**. Check the message and the button state.
3. Retry on the same grant, cancel again and compare the grant with the
   original snapshot. Check the network log for submissions during both attempts.

Both cancellations displayed `You declined the signature in your wallet.`
The waiting state cleared, the button was enabled again and the retry
opened a new Lace prompt. Neither cancelled attempt sent a request to
`/koios/submittx`. A separate, previously signed payout on another grant
was excluded from this check.

| Observation | Before cancellation | After both cancellations |
| --- | ---: | ---: |
| Claimed (tADA) | 45.636369 | 45.636369 |
| Available (tADA) | 54.363631 | 54.363631 |
| Output 0 of [the prior partial claim](https://preprod.cardanoscan.io/transaction/94f7c4e504e26ab5a83cfab42fe367fa15577df8363d6ae02ebb2956d91e8908) | Unspent | Unspent |

## Regression coverage

The live API and beneficiary page tests cover the Mesh `SIGN_DECLINED`
error, unchanged balances, an enabled retry, and the absence of submission
or confirmation after rejection. After integrating the consecutive-claim
changes from #6, an isolated Chrome session repeated both cancellations
with a simulated CIP-30 wallet and live preprod reads. The same message
appeared twice and both retries were enabled.
