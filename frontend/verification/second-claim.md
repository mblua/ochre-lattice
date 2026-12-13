# Two consecutive partial claims on preprod

On 2026-12-12, Salaria at `8251a20` ran locally with keyless Koios,
Chrome for Testing 159.0.8154.59 (headless) and Lace 2.5.2.
Both transactions used the Lace signing prompt. All times are UTC.

The [30 tADA grant](https://preprod.cardanoscan.io/transaction/7e1219c49421d833626c8d0d9bb664c230fb4eac6350f3a8543450863f6b6d39)
vested from 23:36 to 23:46. The app applied its one-minute delay.
At 23:36:59, **Claimable now** was zero and the claim button was disabled.
At 23:37:05 the button was enabled.

| Claim | Block | Released (tADA) | Fee | Wallet gain | Claimed to date | Still locked |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [First](https://preprod.cardanoscan.io/transaction/de48b5234b74f16dccf4560d90162c2da0b65ed4d8e2a8e0f09566e358fac360) | 5522246 | 0.990850 | 0.294212 | 0.696638 | 0.990850 | 29.009150 |
| [Second](https://preprod.cardanoscan.io/transaction/9ed27b750eea8c306aac5b08e264ad9b0373eea65c640ca4d90107a2f4c07327) | 5522247 | 2.117250 | 0.293038 | 1.824212 | 3.108100 | 26.891900 |

At 23:38:02.062 the refreshed card showed 0.990850 claimed and 2.089050
available. The second click completed at 23:38:02.169, without a page
reload. Vesting continued at 0.05 tADA per second between the displayed
estimate and transaction construction. The second transaction spent output
`#0` of the first, preserved the grant token and datum, and released only
the increase from 0.990850 to 3.108100. Neither attempt produced
`Unknown transaction input`.

Koios and Lace both showed a final balance of 57.865245 tADA, up from
55.344395. Lace initially showed the earlier balance until it synced.
The increase of 2.520850 equals 3.108100 released less 0.587250 in fees.

Both confirmations took long enough for more funds to accrue. To check
zero availability after a partial payout, a separate read-only check used
the second confirmed output with the browser clock fixed at 23:38:02.162.
The button was disabled at zero and enabled one second later at 0.050000.
Both signed claims used the real clock.
