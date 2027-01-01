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
