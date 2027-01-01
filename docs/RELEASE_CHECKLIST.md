# Milestone 8 release checklist

## PRD §18.1 student demonstration

- [x] **Web URL and supported sizes.** Brave exercised both case studies at 390, 768 and 1440 px against the built app on a local URL. The walkthrough checked for horizontal page overflow at its screen checkpoints.
- [x] **Sign-in and role boundaries.** From the fresh clone, the merchant, consumer, requester, approver, supplier and operator each signed in, accessed an allowed API and received 403 from a restricted one. The route policy and gateway tests also exercise the agent credential and operator action boundaries. See [security](SECURITY.md).
- [x] **Core records survive a restart.** The native app restart preserved five offers and an expired quote. Browser restarts preserved the consumer order and stock at 11, and the Trimurti PO and receipt discrepancy.
- [x] **Both case studies.** Ashok activated the CSV, Neha searched, Mitra requested approval, and Neha approved and paid in the simulator. Both roles saw one order and the red mixer went from 12 to 11 units. Imtiaz sent a 500-piece RFQ, three suppliers quoted, and Shalini approved PO-2026-0093. The receipt matched 496 accepted pieces against 500 invoiced with a ₹820 difference.
- [x] **Supplier totals and price revalidation.** The browser displayed ₹1,12,000, ₹1,08,500 and ₹1,06,500 landed costs. T-03 and the approval tests reject a stale price or expired payment and require a new approval. See [coverage](COVERAGE.md).
- [x] **Checked model output and UI recovery.** All four assistants have schema and T-12 tests. The browser displayed editable RFQ and comparison suggestions. A deliberately invalid Comparison Writer response left the comparison table usable with no proposed text.
- [x] **Section 9 loading, empty and error states.** At 768 px, delayed, empty and failed API responses exercised S1 Search, S2 Approval, S3 My agents, S4 Feed, S5 Comparison, S6 Company approvals, S7 Merchant orders and S8 Operations history. The search fallback note also rendered when the provider failed.
- [x] **Audit history identifies the actor, action and time.** The S8 dispute integration test asserts the operator's name, action, note and timestamp. Audit events are append-only from the application role.
- [x] **All P0 acceptance tests pass.** The numbered PRD testing table and module acceptance map are linked to executable tests. See [coverage](COVERAGE.md).
- [x] **README setup under 30 minutes.** A fresh native clone and empty PostgreSQL database took 20.5 seconds from clone through dependency installation, migration, seeding, build and smoke verification. Node.js and PostgreSQL were already installed on the verification host. See [README](../README.md).
- [x] **One-command seed.** `npm run setup:demo` migrated the empty database and loaded the demo accounts and Trimurti fixtures.
- [x] **Limits documented.** See [known limitations](KNOWN_LIMITATIONS.md) and the [PRD deviations](DEVIATIONS.md).

## Final verification

| Gate | Observed result |
| --- | --- |
| Type check, test and build | `npm run check && npm test && npm run build` passed. 88 tests passed with zero failures, cancellations or skips |
| T-22 load test | 100 authenticated searches during the 30,000-row publish. 165.5 ms p95 and 3.58 seconds to publish, below the 500 ms and 15-second limits |
| Browser walkthroughs | Both cases passed at 390, 768 and 1440 px |
| Section 9 screen states | All eight loading, empty and error checks passed |
| Secrets scan and dependency audit | Zero pattern findings in tracked and unignored paths and reachable history. npm returned zero known vulnerabilities |
| Docker | Official Compose v5.8.1 configuration validation passed. The host has no Docker Engine, so container startup is unverified. The app and standalone worker passed the native fresh-clone run |

## Final polish rerun

| Check | Observed evidence |
| --- | --- |
| Full gate | `npm run check && npm test && npm run build` passed with 88 tests, zero failures and zero cancellations. The load case published 30,000 rows in 6.99 seconds with 313.9 ms p95 across 100 overlapping buyer searches |
| Fresh checkout and empty database | A clean clone followed the README env-file commands for dependency install, migrate, seed and build in 11.4 seconds with prerequisites already present. The migration ran as a non-superuser owner with permission to manage the existing app role. The built app loaded, the standalone worker expired a quote and five offers persisted |
| Production mode | The automated test passed. A local server launched in production mode also set Secure, HttpOnly and SameSite=Strict on `sid`, denied a foreign-origin preflight with 403 and no CORS allow-origin header, and returned 503 from the demo code delivery route |
| Presenter rehearsal | Brave at 1440 px reproduced the Rs 3,499 to Rs 3,599 change. The stale payment returned `409 PRICE_CHANGED` and created no order. Reapproval and payment produced one order and stock 12 to 11. The seeded RFQ showed 96.5 / 83.6 / 92.4, produced PO-2026-0093, and reconciled 500 ordered and invoiced against 496 accepted with an Rs 820 difference. The A/C ranking cue was verified by T-02 |
| Documentation | 37 deviation entries map to 37 decision notes with all five requested fields. The [Render guide](DEPLOYMENT.md#low-cost-hosted-deployment-on-render) was checked against Render's documentation. Hosted runtime verification was outside the local checks |
