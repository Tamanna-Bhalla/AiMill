# ShopSherpa acceptance coverage

The table maps the final PRD acceptance IDs and module criteria to executable tests. Run `npm run check && npm test` using a migrated PostgreSQL database whose name ends in `_test`. The numbered tests are in the PRD testing strategy.

## T-01 through T-23

| Requirement | Test file and name | Result |
| --- | --- | --- |
| T-01 | [`sourcing-comparison.test.ts`](../test/sourcing-comparison.test.ts) — T-01 / M8 AC1 computes the Trimurti landed costs, GST and score with one rounding step | Pass |
| T-02 | [`ranking.test.ts`](../test/ranking.test.ts) — T-02 / M4 AC2 rank-5 gives A 98.6 and C 87.0 and places A first | Pass |
| T-03 | [`slice.test.ts`](../test/slice.test.ts) — T-03/10/11 approval is human-only, terms are revalidated, and repeated payment creates one order<br>[`slice.test.ts`](../test/slice.test.ts) — S2 review replaces an expired approved price, checks address PIN and tracks unsettled payment | Pass |
| T-04 | [`slice.test.ts`](../test/slice.test.ts) — T-04 only one request can reserve the last unit across human and agent callers | Pass |
| T-05 | [`slice.test.ts`](../test/slice.test.ts) — T-05/17/18 CSV preview validates mapped rows and full feeds preserve current stock | Pass |
| T-06 | [`slice.test.ts`](../test/slice.test.ts) — T-06 category scope rejects a TV search and a direct out-of-category offer | Pass |
| T-07 | [`slice.test.ts`](../test/slice.test.ts) — T-07 one of two parallel ₹800 requests fits after ₹9,000 spend, and approval rechecks the active policy | Pass |
| T-08 | [`slice.test.ts`](../test/slice.test.ts) — T-08 a ₹4,200 quote above the updated per-order limit never reaches the buyer | Pass |
| T-09 | [`slice.test.ts`](../test/slice.test.ts) — T-09 revocation ends all tokens, releases stock and cancels open requests including unsettled approvals | Pass |
| T-10 | [`slice.test.ts`](../test/slice.test.ts) — T-03/10/11 approval is human-only, terms are revalidated, and repeated payment creates one order | Pass |
| T-11 | [`slice.test.ts`](../test/slice.test.ts) — T-03/10/11 approval is human-only, terms are revalidated, and repeated payment creates one order | Pass |
| T-12 | [`buyer-query.test.ts`](../test/buyer-query.test.ts) — T-12 product descriptions never reach the model, keyword matcher, or ranking<br>[`merchant-catalogue.test.ts`](../test/merchant-catalogue.test.ts) — T-12 Catalogue Helper checks 200 offers and leaves order, price, stock and power untouched until confirmation<br>[`sourcing.test.ts`](../test/sourcing.test.ts) — T-12 RFQ Drafter produces an editable grounded suggestion without creating or sending an RFQ<br>[`sourcing-comparison.test.ts`](../test/sourcing-comparison.test.ts) — T-12 Comparison Writer receives calculated facts only and resists all 40 supplier-name inputs | Pass |
| T-13 | [`slice.test.ts`](../test/slice.test.ts) — T-13 quotes cap at five and distinct approval requests cap at three per hour | Pass |
| T-14 | [`slice.test.ts`](../test/slice.test.ts) — T-14 search, quote, approval and error responses expose no free-text contacts or address data | Pass |
| T-15 | [`sourcing.test.ts`](../test/sourcing.test.ts) — T-15 prices stay sealed, revisions are private, and answers are anonymous | Pass |
| T-16 | [`slice.test.ts`](../test/slice.test.ts) — T-05 and T-16 validate feed rows and neutralize formulas throughout the original error file<br>[`sourcing.test.ts`](../test/sourcing.test.ts) — comparison downloads inherit the seal and formula-looking spreadsheet fields are text | Pass |
| T-17 | [`slice.test.ts`](../test/slice.test.ts) — T-17 / M3 AC2 stops the 1,240 to 600 row snapshot and leaves all saved inventory intact | Pass |
| T-18 | [`slice.test.ts`](../test/slice.test.ts) — T-05/17/18 CSV preview validates mapped rows and full feeds preserve current stock | Pass |
| T-19 | [`buyer-query.test.ts`](../test/buyer-query.test.ts) — T-19 uses word search when the provider is unavailable or exceeds its deadline<br>[`slice.test.ts`](../test/slice.test.ts) — M4 AC3/4 and invented categories preserve grounded search with audited fallback | Pass |
| T-20 | [`fulfilment.test.ts`](../test/fulfilment.test.ts) — T-20 and M10 AC1 refund the share paid, and distinguish seller fault from a changed mind | Pass |
| T-21 | [`sourcing.test.ts`](../test/sourcing.test.ts) — M8 AC3/AC4 and T-21 approve the Trimurti request once and reconcile 496 accepted pieces<br>[`sourcing.test.ts`](../test/sourcing.test.ts) — a revised quote needs a new approval and an approver still cannot approve their own request | Pass |
| T-22 | [`slice.test.ts`](../test/slice.test.ts) — T-22 measures 100 concurrent buyer searches during a 30,000-row publish | Pass |
| T-23 | [`fulfilment.test.ts`](../test/fulfilment.test.ts) — T-23 another merchant cannot read or mutate an order by ID | Pass |

## Module acceptance criteria

| Requirement | Test file and name | Result |
| --- | --- | --- |
| M1 AC1 | [`fulfilment.test.ts`](../test/fulfilment.test.ts) — M1 AC1 stores daily seller history and publishes score 86 for 2 cancellations and 4 late deliveries per 100 | Pass |
| M1 AC2 | [`merchant-catalogue.test.ts`](../test/merchant-catalogue.test.ts) — M1 AC2 and AC3 verify merchant states, GSTIN, private proof, visibility and delayed account changes | Pass |
| M1 AC3 | [`merchant-catalogue.test.ts`](../test/merchant-catalogue.test.ts) — M1 AC2 and AC3 verify merchant states, GSTIN, private proof, visibility and delayed account changes | Pass for the in-app notice and account selection |
| M1 AC4 | [`fulfilment.test.ts`](../test/fulfilment.test.ts) — M1 AC4 expires exactly at four working hours, restores stock once and notifies the buyer | Pass |
| M2 AC1 | [`merchant-catalogue.test.ts`](../test/merchant-catalogue.test.ts) — M2 AC1, AC2 and AC4 join Sahyadri and Mula at 95 points, hold reviews and keep purchased titles | Pass |
| M2 AC2 | [`merchant-catalogue.test.ts`](../test/merchant-catalogue.test.ts) — M2 AC1, AC2 and AC4 join Sahyadri and Mula at 95 points, hold reviews and keep purchased titles<br>[`catalogue-match.test.ts`](../test/catalogue-match.test.ts) — M2 title similarity uses a strict cutoff and bands include their lower boundaries | Pass for the review band |
| M2 AC3 | [`merchant-catalogue.test.ts`](../test/merchant-catalogue.test.ts) — M2 AC3 suggested power is shown with provenance and ranks after confirmed power | Pass |
| M2 AC4 | [`merchant-catalogue.test.ts`](../test/merchant-catalogue.test.ts) — M2 AC1, AC2 and AC4 join Sahyadri and Mula at 95 points, hold reviews and keep purchased titles | Pass |
| M3 AC1 | [`slice.test.ts`](../test/slice.test.ts) — T-05/17/18 CSV preview validates mapped rows and full feeds preserve current stock<br>[`slice.test.ts`](../test/slice.test.ts) — S4 maps confirmed columns, previews without publishing, and runs active sources on schedule | Pass |
| M3 AC2 | [`slice.test.ts`](../test/slice.test.ts) — T-17 / M3 AC2 stops the 1,240 to 600 row snapshot and leaves all saved inventory intact | Pass |
| M3 AC3 | [`slice.test.ts`](../test/slice.test.ts) — T-05/17/18 CSV preview validates mapped rows and full feeds preserve current stock | Pass |
| M3 AC4 | [`slice.test.ts`](../test/slice.test.ts) — M3 AC4 uses stock observation times and exact 4, 24 and 72-hour boundaries | Pass |
| M4 AC1 | [`buyer-query.test.ts`](../test/buyer-query.test.ts) — M4 AC1 parses Neha’s price, power, PIN and next Saturday on the injected Tuesday | Pass |
| M4 AC2 | [`ranking.test.ts`](../test/ranking.test.ts) — T-02 / M4 AC2 rank-5 gives A 98.6 and C 87.0 and places A first | Pass |
| M4 AC3 | [`buyer-query.test.ts`](../test/buyer-query.test.ts) — T-12 product descriptions never reach the model, keyword matcher, or ranking | Pass |
| M4 AC4 | [`buyer-query.test.ts`](../test/buyer-query.test.ts) — T-19 uses word search when the provider is unavailable or exceeds its deadline<br>[`slice.test.ts`](../test/slice.test.ts) — M4 AC3/4 and invented categories preserve grounded search with audited fallback | Pass |
| M5 AC1 | [`sourcing-comparison.test.ts`](../test/sourcing-comparison.test.ts) — T-01 / M8 AC1 computes the Trimurti landed costs, GST and score with one rounding step | Pass |
| M5 AC2 | [`slice.test.ts`](../test/slice.test.ts) — T-04 only one request can reserve the last unit across human and agent callers | Pass |
| M5 AC3 | [`slice.test.ts`](../test/slice.test.ts) — M5 AC3 paying after 15 minutes returns QUOTE_EXPIRED and links to a fresh quote | Pass |
| M5 AC4 | [`slice.test.ts`](../test/slice.test.ts) — S2 review replaces an expired approved price, checks address PIN and tracks unsettled payment | Pass |
| M6 AC1 | [`slice.test.ts`](../test/slice.test.ts) — S13 consent uses read-only and 90-day defaults, records the notice and returns the token once | Pass |
| M6 AC2 | [`slice.test.ts`](../test/slice.test.ts) — S13 consent uses read-only and 90-day defaults, records the notice and returns the token once | Pass |
| M6 AC3 | [`slice.test.ts`](../test/slice.test.ts) — T-03/10/11 approval is human-only, terms are revalidated, and repeated payment creates one order<br>[`slice.test.ts`](../test/slice.test.ts) — T-13 quotes cap at five and distinct approval requests cap at three per hour | Pass |
| M6 AC4 | [`slice.test.ts`](../test/slice.test.ts) — T-13 quotes cap at five and distinct approval requests cap at three per hour | Pass |
| M7 AC1 | [`slice.test.ts`](../test/slice.test.ts) — M7 AC1 a Rs 3,599 request joins Rs 2,150 spent for a Rs 5,749 monthly total | Pass |
| M7 AC2 | [`slice.test.ts`](../test/slice.test.ts) — T-08 a ₹4,200 quote above the updated per-order limit never reaches the buyer | Pass |
| M7 AC3 | [`slice.test.ts`](../test/slice.test.ts) — T-07 one of two parallel ₹800 requests fits after ₹9,000 spend, and approval rechecks the active policy | Pass |
| M7 AC4 | [`slice.test.ts`](../test/slice.test.ts) — T-09 revocation ends all tokens, releases stock and cancels open requests including unsettled approvals | Pass |
| M8 AC1 | [`sourcing-comparison.test.ts`](../test/sourcing-comparison.test.ts) — T-01 / M8 AC1 computes the Trimurti landed costs, GST and score with one rounding step<br>[`sourcing.test.ts`](../test/sourcing.test.ts) — comparison scores actual submitted quotations and requires a separate exception reason | Pass |
| M8 AC2 | [`sourcing.test.ts`](../test/sourcing.test.ts) — T-15 prices stay sealed, revisions are private, and answers are anonymous | Pass |
| M8 AC3 | [`sourcing.test.ts`](../test/sourcing.test.ts) — M8 AC3/AC4 and T-21 approve the Trimurti request once and reconcile 496 accepted pieces | Pass |
| M8 AC4 | [`sourcing.test.ts`](../test/sourcing.test.ts) — M8 AC3/AC4 and T-21 approve the Trimurti request once and reconcile 496 accepted pieces | Pass |
| M9 AC1 | [`slice.test.ts`](../test/slice.test.ts) — S2 review replaces an expired approved price, checks address PIN and tracks unsettled payment | Pass |
| M9 AC2 | [`slice.test.ts`](../test/slice.test.ts) — T-03/10/11 approval is human-only, terms are revalidated, and repeated payment creates one order | Pass |
| M9 AC3 | [`slice.test.ts`](../test/slice.test.ts) — T-03/10/11 approval is human-only, terms are revalidated, and repeated payment creates one order | Pass |
| M9 AC4 | [`slice.test.ts`](../test/slice.test.ts) — T-03/10/11 approval is human-only, terms are revalidated, and repeated payment creates one order | Pass |
| M10 AC1 | [`fulfilment.test.ts`](../test/fulfilment.test.ts) — T-20 and M10 AC1 refund the share paid, and distinguish seller fault from a changed mind | Pass |
| M10 AC2 | [`fulfilment.test.ts`](../test/fulfilment.test.ts) — M10 AC2 reports the remaining Rs 599 and the database rejects excess allocation | Pass |
| M10 AC3 | [`fulfilment.test.ts`](../test/fulfilment.test.ts) — M10 AC3 lets the buyer cancel before dispatch and offers a return after dispatch | Pass |
| M10 AC4 | [`fulfilment.test.ts`](../test/fulfilment.test.ts) — M10 AC4 stores out-of-order events without regressing tracking; quiet parcels raise one task | Pass |

## Gaps addressed in Milestone 8

- M5 AC3 now verifies an expired payment cannot create an order and that the buyer can request a new quote.
- M6 AC1 and AC2 now check the recorded scope refusal and an expired profile with a still-unexpired token.
- M7 AC1 now exercises Rs 2,150 spent plus a Rs 3,599 open request.
- M9 AC3 now verifies that a signed amount mismatch creates one operator payment review task and no order.
- T-12 now applies one shared set of 40 input texts to all four assistants.
- T-22 now measures 100 authenticated HTTP searches during the write transaction of a 30,000-offer import. The initial 2,402.0 ms p95 fell to 451.3 ms after sharing in-flight reads for identical filters at the same clock instant. One full run timed out while the repository scan was also running. The isolated final gate established the shoppers' sessions before timing the wave and measured 165.5 ms p95, with publication in 3.58 seconds. The budgets are unchanged.

## Scope limits

- M1 AC3 covers the old account selection and the owner's in-app security notice. Outbound security messages and settlement-provider disbursement are outside the demo.
- M2 AC2 uses a real 85-point import in the review band. The unit test also checks the exact range boundaries and the integration test asserts the decision at 78. The weighted inputs produce multiples of five.
- T-22 is the fixed-filter case on a local PostgreSQL and HTTP stack. It does not establish a latency budget for heterogeneous traffic or a production deployment.
