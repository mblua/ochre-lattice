# Grant batch budget

The client supports **up to three grants per transaction**. Each grant has its
own output and receipt. Creation reads the shared fee settings by reference.
A claim spends only the selected grant. These limits apply to the client.
The receipt policy limits each bundle to ten entries including its receipt.

## Yaci measurements

On 2026-12-13 the local Yaci devnet reported the following limits through
`epochs/latest/parameters`. The client reserves 10% in each dimension.

| Resource | Protocol limit | 90% ceiling | Unused at largest observed transaction |
| --- | ---: | ---: | ---: |
| Signed bytes | 16,384 | 14,745 | 42.14% |
| CPU steps | 10,000,000,000 | 9,000,000,000 | 91.57% |
| Memory units | 16,500,000 | 14,850,000 | 84.75% |

Yaci required 4,310 lovelace per UTxO byte and limited each value to 5,000
bytes. Fee parameters were 155,381 lovelace plus 44 per byte, 0.0577 per
memory unit and 0.0000721 per CPU step. Collateral was 150% with up to three
inputs. The fee settings charged 20 basis points on scheduled ADA and 5 ADA
per grant.

| Transaction | Signed bytes | CPU steps | Memory units |
| --- | ---: | ---: | ---: |
| Create three ADA grants | 6,124 | 336,830,954 | 924,447 |
| Resume with one ADA grant | 5,464 | 168,389,510 | 452,289 |
| Partial ADA claim | 2,621 | 93,587,120 | 250,129 |
| Final ADA claim | 2,394 | 32,426,473 | 90,574 |
| Create three mixed grants | 9,479 | 843,455,578 | 2,515,987 |
| Partial mixed claim | 4,436 | 395,257,288 | 1,183,349 |
| Final mixed claim | 2,990 | 66,071,785 | 194,918 |
| Create three token-only grants | 7,314 | 514,967,380 | 1,475,944 |
| Partial token-only claim | 3,549 | 206,064,523 | 587,751 |
| Final token-only claim | 2,690 | 45,043,687 | 129,703 |

Each ADA grant scheduled 100 ADA. Each mixed grant filled all ten entries
with 10,000 ADA, eight native tokens and the receipt. Each token-only grant
scheduled four tokens plus the receipt. Each token came from a distinct policy
within the grant, had a 32-byte name and scheduled 10,000,000,000 units.
The same policies were reused across grants. At the midpoint the remaining
5,000,000,000 units still require an eight-byte integer payload.

### Why nine token policies cannot fit this grant

The token-only grant can carry at most 5,000,000 lovelace under the
[receipt policy](grants.md). Mesh `minCoin` priced the actual vesting address,
inline datum and output value with a 32-byte receipt name. With the token
widths above, nine policies plus a receipt required **7,775,240 lovelace**.
The client rejected this grant before signing. Five policies required
5,172,000 and four needed 4,521,190. The minimum depends on the encoded
assets. Shorter names or smaller amounts can change the result.

Splitting a batch cannot lower a single output's minimum. Schedule fewer
tokens or include enough scheduled ADA within the nine available asset slots.
Partial claims also need a valid continuation minimum.

## How to reproduce

Run `CARDANO_INIT_REQUIRE_DEVNET=1 just test` from the repository root with
Yaci DevKit installed. Check that the **Grant budget on Yaci** case ran in
[the integration suite](../off-chain/src/ochre.integration.test.ts).
The test uses fresh wallets, one payment key per measured transaction and
Mesh 2.0.1. It mints the test tokens separately. It checks the four-grant
request splits into three and one, confirms the first batch, replans only
the remaining grant and checks the indexed receipts for duplicates.

For each three-grant batch the test claims half of the first grant, checks that the
datum and receipt stay with the remaining half, then spends that continuation
and checks that the beneficiary receives the receipt. It measures the complete
signed CBOR length, sums Yaci's `evaluateTx` results across redeemers and
checks the declared execution budgets before submitting. It waits for each
transaction to appear in the indexer.

The table records one run. Wallet inputs, change, policy ordering and witness
counts can change the cost. Before signing, the [budget check](../off-chain/src/budget.ts)
uses live limits, the balanced transaction, 101 bytes per required Shelley
key witness and nine extra bytes for encoding. The planner reduces the batch
if needed. Three is the largest batch tested here. Some wallets may need smaller
batches.
