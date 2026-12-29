
# Main integration

The backup branch is `backup/main-before-sourcing-20261229` at `67eb06b`. The two merges preserve the incoming feed history in `d016bcf` and the sourcing history in `626c3b9`. Git identified an equivalent local patch for each of the 16 incoming feed commits.

| Conflicting file | Resolution |
| --- | --- |
| `README.md` | Kept the original direct keyword workflow alongside the sentence-search, model-provider, and feed walkthroughs. |
| `db/seed-demo.ts` | Kept the merchant and buyer seed with the reliability values used by rank-5. The sourcing merge added the separate Trimurti fixture. |
| `docs/DEVIATIONS.md` | Kept the measured ranking, provider, and shared pricing notes alongside the feed and sourcing notes. |
| `docs/PLAN.md` | Kept the verified feed and Buyer Assistant checklist entries and integrated the verified sourcing entries. |
| `env.example` | Kept the existing demo variables and the optional model-provider and sourcing seed settings. |
| `src/agent-gateway.ts` | Kept scoped structured search, the response allowlist, and tenant-scoped search history. |
| `src/catalogue.ts` | Kept the shared catalogue and freshness types. Search and arrival pricing run through the dedicated modules. |
| `src/checkout.ts` | Kept one quote insert and the shared pricing snapshot, including the free-delivery rule. |
| `src/commerce-routes.ts` | Kept one copy of each feed route, including previews, runs, errors, holds, and upload management, alongside the Assistant routes. |
| `src/feed-format.ts` | Kept the shared CSV, XLSX, and JSON mapping contract with a free-delivery threshold field. |
| `src/feed-import.ts` | Kept the shared feed checks and normalized the free-delivery threshold for publication. |
| `src/feed-offers.ts` | Kept the shared batch publication and its stock guards, with free-delivery values included. |
| `src/server.ts` | Kept the running clock, existing workers, and configurable Buyer Assistant provider. |
| `test/slice.test.ts` | Kept the feed coverage, stock and checkout cases, and Buyer Assistant and free-delivery cases. |
| `web/feed.tsx` | Kept the three upload formats, feed run controls, and the free-delivery mapping label. |
| `web/main.tsx` | Kept the existing role navigation and shared Search component. Restored manual delivery PIN and arrival-date controls in that component. |
| `web/style.css` | Kept both responsive feed and Buyer Assistant styles. The sourcing merge also needed this file, and the manual delivery filters and sourcing styles were combined. |

The migration chain was already contiguous. Both branches share the same files 001–021, Buyer Assistant adds 022–026, and sourcing adds 027–030. All previously applied SQL is byte-for-byte unchanged.

## Feed benchmark

On the original merge, the isolated 30,000-row test timed out at 35 seconds on the first attempt and measured 21.91 seconds on the second. A diagnostic run spent 18.54 of 20.93 seconds in offer upserts. PostgreSQL used the variant index for the tenant and label, then checked product ID as a join filter. The related catalogue scans grew with each batch.

The publication query now looks up each product and variant by its full tenant-qualified unique key. The 15-second budget, batch size, row-level security, and PostgreSQL settings stayed the same.

Five serial HTTP publication runs on the fixed code took 4.03, 3.61, 3.92, 3.75, and 3.65 seconds. The minimum was 3.61 seconds, the median was 3.75 seconds, and the maximum was 4.03 seconds. The full suite passed 59 tests and the production build succeeded.

## Browser walkthroughs

- Ashok published five feed rows. Neha searched, quoted, approved, and paid. Both accounts saw the same order and the red Vayu mixer went from 12 units to 11. Search controls and filter chips were checked at 390, 768, and 1440 px.
- The Trimurti case ran at 390, 768, and 1440 px. Five invitations and three sealed quotes led to the expected scores, Shalini's approval, PO-2026-0093 in Nova Lumen's account, and a four-piece, Rs 820 invoice difference after 496 pieces were accepted.

## Fetched origin history

Before merge `2b2d0be`, `origin/main` had the following 15 commits by ID. Its tip tree was identical to local ancestor `ccc2f47`. Git flagged seven files in the merge because the ancestry had been rewritten. Each incoming file version was checked against that ancestor. The merge preserved the newer local file tree byte-for-byte. The pre-merge tip is on `backup/main-before-origin-merge-20261229`.

- c3bcb93 Stabilize large feed joins and verify the main integration
- f4a0238 new changes
- 2d582c5 Merge B2B sourcing into main
- ce35735 Integrate feed history and preserve direct delivery filters
- 5d2379f Complete sourcing approvals, purchase orders and receiving
- e35c529 Compare sourcing quotations and validate award recommendations
- cdafb99 Add tenant-scoped RFQs and sealed supplier quotations
- 98f471c Verify Buyer Assistant acceptance cases and document the walkthrough
- 2087e5b Build the responsive Buyer Assistant search screen
- 3533813 Store tenant-scoped searches and score breakdowns without user IDs
- a45b132 Verify word fallback and description isolation
- 7ed5459 Apply strict search filters and explain ranked and excluded offers
- 9b67f0f Interpret buyer queries with validated provider output
- 880f402 Share deterministic delivery pricing across search and checkout
- 62e094b Implement pure rank-5 offer scoring
