# ShopSherpa decision notes

Each note follows the order of its entry in [DEVIATIONS.md](DEVIATIONS.md). The tested field distinguishes executable coverage, recorded walkthroughs and choices verified by inspection.

## Platform, feeds and consumer checkout

### Account identity

- **What changed.** Normalize login email and make it globally unique.
- **Why.** The login form asks for email and password only, so the backend needs one account per email.
- **Alternatives.** Require an organization or tenant identifier during sign-in and allow the same email in multiple tenants.
- **Tested.** Login and inactive-account rejection are covered. Global uniqueness is enforced by the schema. [Auth tests](../test/auth.test.ts), [Initial schema](../db/001_foundation.sql).
- **Requirement.** PRD role-based sign-in and tenant identity. Global uniqueness changes the specified per-organization rule.

### Feed upload

- **What changed.** Cap a file at 10 MiB, 50,000 rows and 128 columns. Confirm mapping before activation and publish in 500-row batches within one transaction.
- **Why.** A bounded import keeps parsing and storage predictable. An atomic run avoids publishing part of a validated snapshot.
- **Alternatives.** Raise the cap to 50 MB or stream imports into a staging table before an atomic publish.
- **Tested.** Preview, mapping, rejection and the 30,000-row publish exercise the workflow. See the parser for configured limits. [Slice tests](../test/slice.test.ts), [Feed format](../src/feed-format.ts).
- **Requirement.** M3 and S4 feed processing. The cap resolves the PRD's 10 MB and 50 MB values.

### Remote feeds

- **What changed.** Fetch public HTTPS IPv4 sources without redirects or URL credentials. Record results and retries in run history.
- **Why.** The fetcher limits its destination surface and provides the merchant a trace for unavailable feeds.
- **Alternatives.** Use merchant-only uploads, a proxy with an allowlist, or separate push connectors.
- **Tested.** Scheduled runs and retries, and tenant-bound signed stock batches are covered. External notification delivery is outside this test scope. [Slice tests](../test/slice.test.ts).
- **Requirement.** M3 and S4 scheduled imports, error reporting and signed stock updates.

### Feed data

- **What changed.** Treat identical full snapshots as duplicates. Zero a missing SKU after two distinct clean full snapshots from that source. Parse description as text and validate MRP when available.
- **Why.** A repeated or malformed feed should not remove healthy inventory. Existing MRP can still guard a price update.
- **Alternatives.** Zero stock on the first omission, require manual deletions, or require MRP on every row.
- **Tested.** Fingerprint and two-run absence cases, large-drop protection, older stock and JSON MRP validation are covered. [Slice tests](../test/slice.test.ts).
- **Requirement.** M3 feed safety and freshness, T-05, T-17 and T-18.

### Additional formats

- **What changed.** Read the first listed XLSX sheet, skip formulas and cached formula values, interpret dates in UTC and bound expanded size. Accept flat JSON arrays.
- **Why.** The formats share the CSV mapping and validation path and avoid executing spreadsheet content.
- **Alternatives.** Let the merchant select a sheet, impose an explicit timezone column, or support nested JSON mapping.
- **Tested.** The XLSX sheet/date/formula case and flat JSON mapping and validation cases pass. The size cap is configured in the parser. [Slice tests](../test/slice.test.ts), [XLSX reader](../src/xlsx-feed.ts).
- **Requirement.** M3 feed validation and the PRD P1 XLSX/JSON expansion.

### Case-study timing

- **What changed.** Inject the clock and use the case-study date in local demo processes and integration tests.
- **Why.** Quote expiry, stock freshness, next-Saturday search and the RFQ deadline all need a reproducible time reference.
- **Alternatives.** Generate a case relative to the current date on each run or wait for real elapsed time in the demo.
- **Tested.** The auth suite checks exact session expiration. The ranking fixture and sourcing seal tests check the case date against time-sensitive behavior. [Auth tests](../test/auth.test.ts), [Buyer query tests](../test/buyer-query.test.ts), [Sourcing tests](../test/sourcing.test.ts).
- **Requirement.** PRD case studies, M3 freshness, M4 arrival, M5 expiry and M8 sealing.

### Demo data

- **What changed.** Seed the case-study identities and give Ashok five fixture rows, with a positive kettle price and two additional sample SKUs. A repeat seed preserves existing passwords and roles.
- **Why.** A valid happy-path feed and stable credentials make repeated walkthroughs possible.
- **Alternatives.** Reuse exactly the example rows including the invalid kettle price, or seed all offers in PostgreSQL.
- **Tested.** Seed rerun preservation and five published offers were verified. [Seed test](../test/auth.test.ts), [Consumer fixture](../test/fixtures/sahyadri-stock.csv), [Release evidence](RELEASE_CHECKLIST.md).
- **Requirement.** PRD §5.5 first vertical slice and the consumer case-study inputs.

### Checkout

- **What changed.** Use paise, a quote as the reservation, a saved address with a PIN, and local simulated or signed payment events. Amount mismatches create an operations review task.
- **Why.** One transaction can recheck the approved price, stock and payment before creating one order.
- **Alternatives.** Model reservations separately, use a richer address model, or connect a live payments reconciler.
- **Tested.** Last-unit contention, stale quote and reapproval, PIN validation, duplicate events and the mismatch task are covered. No live reconciliation was exercised. [Slice tests](../test/slice.test.ts).
- **Requirement.** M5 and M9, S2, T-03, T-04, T-10 and T-11.

### Agent connection

- **What changed.** Use built-in Mitra and a versioned consent record. Issue an opaque token that lasts 30 minutes and show it once.
- **Why.** The local workflow can demonstrate limited consent and revocation without developer registration infrastructure.
- **Alternatives.** Register external developers and issue OAuth credentials with an authorization server.
- **Tested.** S13 tests verify read-only and 90-day defaults, recorded consent, one-time token display through the API and token scope. [Slice tests](../test/slice.test.ts).
- **Requirement.** M6 and M7 token boundaries and S13 consent.

### Limit increases

- **What changed.** Bind an expiring code to the profile version and exact increased limits. Deliver it through the local adapter when enabled.
- **Why.** A code for a previous profile or different numbers cannot authorize the new change.
- **Alternatives.** Require a password check or deliver the challenge through a live messaging provider.
- **Tested.** The lowering and bound-code test rejects both an absent code and reuse. Production tests exercise disabled demo delivery. [Slice tests](../test/slice.test.ts), [Security tests](../test/security.test.ts).
- **Requirement.** M7 agent limits and S3 confirmation before increases.

### Refund accounting

- **What changed.** Reserve refunds against the available paid amount in PostgreSQL. A signed completion credits applicable same-month agent spend.
- **Why.** Allocating before sending stops two competing refunds from exceeding the payment and avoids credit while a refund is pending.
- **Alternatives.** Use a dedicated payment ledger and let a live provider reconcile refunds.
- **Tested.** Concurrent caps, repeated refund completion and the completed-only agent spend credit are covered. Provider settlement is simulated. [Fulfilment tests](../test/fulfilment.test.ts), [Slice tests](../test/slice.test.ts).
- **Requirement.** M7 monthly spend, M10 refunds and T-20.

### Agent responses

- **What changed.** Return structured facts and keep merchant text in the human interface. Log normalized tool names and hashes. New agent search-history rows omit raw query and PIN.
- **Why.** Free text can carry personal data or hidden instructions, while hashes still support safe replay.
- **Alternatives.** Apply field-level redaction to merchant text or expose a larger curated allowlist.
- **Tested.** T-14 tests all exposed tools with synthetic contact data and checks the stored agent/search records. [Slice tests](../test/slice.test.ts).
- **Requirement.** M6 no contact or address disclosure and T-14.

### Quote worker

- **What changed.** Expire quotes in five-second worker ticks, release applicable spend in batches and let agents query declined status.
- **Why.** The deadline can stop new payment immediately while cleanup proceeds in bounded work.
- **Alternatives.** Use an external delayed queue per quote or do all cleanup on demand.
- **Tested.** The worker test verifies expiration at 15 minutes and release. The S2 decline case verifies the agent's status and stock release. [Slice tests](../test/slice.test.ts).
- **Requirement.** M5 quote expiration, M7 spend release and S2 decline.

### Search ranking

- **What changed.** Use rank-5 with the daily stored merchant score. Default missing scores to 100 and start Sahyadri at 86 for the fixture. Publish history-based scores after 20 orders.
- **Why.** The scoring version and fixed inputs make ordering explainable. The minimum sample keeps early results from dominating a seller's display.
- **Alternatives.** Assign a lower initial score or use category-specific priors and sample weighting.
- **Tested.** A/C score 98.6 and 87.0. Seller-score tests cover the sample penalty and ranking input. [Ranking test](../test/ranking.test.ts), [Fulfilment tests](../test/fulfilment.test.ts).
- **Requirement.** M1 reliability and M4 AC2, T-02.

### Buyer Assistant

- **What changed.** Use a local mock by default and an optional vendor-neutral HTTP contract. Ask for or reuse the PIN when filtering by arrival date.
- **Why.** A reproducible provider makes local demos work offline, and arrival depends on an actual delivery region.
- **Alternatives.** Choose a hosted provider by default or require manual search filters.
- **Tested.** The suite checks the case query, malformed output and offline fallback. A live HTTP model provider has not been validated. [Buyer query tests](../test/buyer-query.test.ts), [Slice tests](../test/slice.test.ts).
- **Requirement.** M4 AC1–AC4 and T-12, T-19.

### Consumer pricing

- **What changed.** Calculate landed cost and arrival from stored delivery rules and India-local dates. Apply free-delivery thresholds in the common calculator.
- **Why.** Search, approval and payment need the same price and arrival calculation.
- **Alternatives.** Delegate arrival to a carrier or add holiday and tax estimates for more checkout types.
- **Tested.** The shared pricing test and the Rs 999 threshold flow compare search and checkout amounts. [Pricing test](../test/pricing.test.ts), [Slice tests](../test/slice.test.ts).
- **Requirement.** M4 offers and explanations, M5 pricing, M9 checkout.

## M8 sourcing

### Company spending limits

- **What changed.** Use Rs 1,00,000 for Imtiaz and a demo assumption of Rs 5,00,000 for Shalini. Compare GST-inclusive totals.
- **Why.** The case's Nova quote requires an approver and must fit Shalini's seeded authority.
- **Alternatives.** Require finance to supply real per-role limits on onboarding or set a different demo cap above Rs 1,25,670.
- **Tested.** M8 AC3 covers the approval at Rs 1,25,670, above-limit rejection and self-approval denial. [Sourcing tests](../test/sourcing.test.ts).
- **Requirement.** PRD §3.3 Trimurti scenario, M8 AC3 and T-21.

### Placeholder suppliers

- **What changed.** Name the two unanswered invitations Metro Lighting and Beacon Electricals. Prakash, Ujjwal and Nova submit.
- **Why.** Five invitations match the story while the named quotations determine the comparison.
- **Alternatives.** Leave two invitations unnamed or show only the three responding suppliers.
- **Tested.** The walkthrough used five invitations and three quotations. Names and count are in the seed. [Seed](../db/seed-sourcing.ts), [Release evidence](RELEASE_CHECKLIST.md).
- **Requirement.** PRD §3.3 and M8 Trimurti case study.

### Sealed quotation boundary

- **What changed.** Seal prices to HTTP roles and the app database role until the deadline. Protect superuser access separately.
- **Why.** The procurement deadline must hold across requester and supplier paths. Database administrators still own operational recovery.
- **Alternatives.** Keep encrypted bids with external key release or use a separate service that opens bids at the deadline.
- **Tested.** T-15 covers early HTTP access and denial of direct app-role reads from the price table. Superuser access is outside that boundary. [Sourcing tests](../test/sourcing.test.ts).
- **Requirement.** M8 AC2, S5 and T-15 sealed pricing.

### Sourcing suggestions

- **What changed.** Provide an editable draft for case-study quantity and LED facts, and three editable comparison statements from opened server-calculated results.
- **Why.** Humans retain invitations, opening and approval authority while getting help with the forms.
- **Alternatives.** Offer manual entry only or use a hosted provider for broader extraction with a grounded review flow.
- **Tested.** T-12 exercises 40 texts for both assistants and checks invalid output. The browser verified editing and table-only fallback. [Sourcing tests](../test/sourcing.test.ts), [Comparison tests](../test/sourcing-comparison.test.ts), [Release evidence](RELEASE_CHECKLIST.md).
- **Requirement.** M8 sourcing and the PRD RFQ Drafter and Comparison Writer boundaries.

### Single company approver

- **What changed.** Keep approval pending when Shalini's cap is exceeded. The seed contains one approver.
- **Why.** The pilot demonstrates approval authority without inventing a second person or escalation policy.
- **Alternatives.** Add multi-level routing or a queue for an administrator to assign another approver.
- **Tested.** The capped-approval case rejects approval and leaves the request pending before normal approval succeeds. [Sourcing tests](../test/sourcing.test.ts).
- **Requirement.** M8 AC3 and company spending limits.

### Lighting budget and 14-day aggregation

- **What changed.** Seed Rs 3,00,000 for lighting, deduct issued orders, and group recent related requests by company and normalized item identifier.
- **Why.** The check discourages splitting related buys and gives the approver a budget view.
- **Alternatives.** Group by cost center and category, or use an enterprise budget system with reservation across pending requests.
- **Tested.** Concurrent same-item approvals exercise the GST-inclusive 14-day aggregate. The seeded PO workflow covers the budget. [Sourcing tests](../test/sourcing.test.ts), [Seed](../db/seed-sourcing.ts).
- **Requirement.** PRD §3.3 and M8 company budget and split-order checks.

### Supplier PO and receiving

- **What changed.** Send the PO to Nova's portal. Calculate GST-exclusive payable from accepted quantities and freight. Leave invoice settlement outside the workflow.
- **Why.** Receiving must show what is owed and the discrepancy without initiating a transfer.
- **Alternatives.** Deliver the PO by email or ERP connector and reconcile through a live invoice and payout service.
- **Tested.** PO delivery to Nova and 496 accepted against 500 invoiced with an Rs 820 difference were verified. [Sourcing tests](../test/sourcing.test.ts), [Release evidence](RELEASE_CHECKLIST.md).
- **Requirement.** M8 AC3 and AC4 and company purchase and receiving flow.

### Comparison export

- **What changed.** Use a standard Latin typeface for PDF. Preserve Unicode in XLSX and write supplied text as literal cells.
- **Why.** The default PDF renderer can generate the case-study report without additional fonts. Literal cells protect spreadsheet consumers.
- **Alternatives.** Bundle a Unicode PDF font and embed it, or export CSV only.
- **Tested.** Export tests cover the sealed deadline, PDF/XLSX generation and formula-like text in the worksheet. Full-script PDF rendering is outside that coverage. [Sourcing tests](../test/sourcing.test.ts).
- **Requirement.** M8 reporting and T-16 safe spreadsheet export.

## M10 fulfilment

### Acceptance hours and in-app notices

- **What changed.** Count acceptance time from 09:00 to 18:00 IST on weekdays, with an initially empty holiday list. Preserve existing deadlines and surface timeout and quiet-delivery messages on the order.
- **Why.** A simple local calendar supports working-hour deadlines without guessing holidays or needing messaging credentials.
- **Alternatives.** Use merchant-configurable opening hours and send alerts through external delivery.
- **Tested.** Expiry, stock restoration, holidays and the quiet tracking task are covered. Outbound alert delivery is outside the demo. [Fulfilment tests](../test/fulfilment.test.ts).
- **Requirement.** M1 AC4, M10 events and S7 merchant tasks.

### Single parcel and SKU

- **What changed.** Support one SKU and parcel per consumer order with simulated shipment events. Place the S7 tasks under Merchant orders.
- **Why.** The first slice can cover acceptance, packing and tracking without parcel allocation logic.
- **Alternatives.** Support multi-item carts and split delivery with a live carrier adapter.
- **Tested.** The first slice and event-ordering cases cover one order and parcel. [Fulfilment tests](../test/fulfilment.test.ts), [Release evidence](RELEASE_CHECKLIST.md).
- **Requirement.** M10 delivery workflow and S7 merchant order history.

### Return window and triage

- **What changed.** Use a seven-day window after delivery. Approve unopened changed-mind returns by rule and send damage or wrong-item evidence to the merchant. Snapshot the return cost.
- **Why.** The policy needs to be deterministic at purchase while allowing human review of damage.
- **Alternatives.** Allow category-specific return deadlines or send all returns to human review.
- **Tested.** Late-return rejection, damaged replacements and different refund amounts for seller fault and changed mind are covered. [Fulfilment tests](../test/fulfilment.test.ts).
- **Requirement.** M10 returns and T-20 refund calculation.

### Private return evidence

- **What changed.** Store evidence privately using random names and expose expiring links on a configured second origin. Require HTTPS for that origin in production.
- **Why.** Separating uploads from the application origin protects the app's cookie and content boundary.
- **Alternatives.** Use a private object store with signed URLs or expose authenticated inline thumbnails in an isolated viewer.
- **Tested.** Upload content validation is automated. The earlier browser verification exercised an evidence download on a separate origin. [Fulfilment tests](../test/fulfilment.test.ts), [Plan verification](PLAN.md).
- **Requirement.** M10 return evidence and the PRD tenant privacy boundary.

### Cancellation refund handoff

- **What changed.** Reserve the remaining payment on cancellation, let the merchant send the approved refund, and wait for a signed completion event.
- **Why.** The reservation prevents overpaying even when cancellation and refund processing overlap.
- **Alternatives.** Automatically send refunds to a live provider with retries or use a manual external reconciliation queue.
- **Tested.** Cancellation, the paid-cap check, competing refunds and signed idempotent completion are covered. Live payout retries were not exercised. [Fulfilment tests](../test/fulfilment.test.ts), [Slice tests](../test/slice.test.ts).
- **Requirement.** M10 AC2–AC3 and signed refund completion.

### Reliability window

- **What changed.** Use the preceding 90 days. Exclude buyer cancellations and count lateness when an IST delivery date exceeds the promise.
- **Why.** The score should reflect merchant behavior and use the buyer-facing calendar.
- **Alternatives.** Use a different rolling window, separate reliability measures, or timestamp-level lateness.
- **Tested.** The daily history case verifies 86 from two cancellations and four late deliveries and checks the score used by search. [Fulfilment tests](../test/fulfilment.test.ts).
- **Requirement.** M1 AC1 merchant reliability and M4 ranking input.

## M1/M2 merchant and catalogue

### Onboarding and publication

- **What changed.** Let merchants sign in during onboarding but wait for operator approval to publish. Preserve eligible legacy storefronts with no onboarding record.
- **Why.** Existing storefronts need continuity while new applications need proof review and a clear activation step.
- **Alternatives.** Require retroactive onboarding for legacy merchants or allow automatically approved applications.
- **Tested.** The merchant flow exercises states, private proof and visibility. The established demo merchant can still publish. [Merchant and catalogue tests](../test/merchant-catalogue.test.ts), [Slice tests](../test/slice.test.ts).
- **Requirement.** M1 AC2 and merchant proof review in S8.

### Contact and settlement changes

- **What changed.** Use a local code adapter, provider tokens, a staged 24-hour account change and an in-app security notice.
- **Why.** Changes need verification and a delay without storing raw bank details or requiring a live payment partner.
- **Alternatives.** Integrate live two-channel verification and settlement or require manual operator review for all changes.
- **Tested.** The previous account remains current after three hours and switches at 24 hours. The in-app notice and privacy are covered. Live contact and disbursement were not exercised. [Merchant and catalogue tests](../test/merchant-catalogue.test.ts).
- **Requirement.** M1 AC3 settlement protection and private merchant records.

### Merchant delivery defaults

- **What changed.** Allow one default PIN interval and default delivery and return terms. Apply them to new omitted fields and let staff edit offer terms.
- **Why.** A single default keeps the initial feed simple while explicit offer prices and terms remain available.
- **Alternatives.** Support multiple zones or use a carrier tariff and warehouse-specific quote rules.
- **Tested.** The onboarding and delivery-price tests exercise defaults, delivery charges and visibility. [Merchant and catalogue tests](../test/merchant-catalogue.test.ts), [Slice tests](../test/slice.test.ts).
- **Requirement.** M1 delivery configuration, M3 feeds and M5 landed price.

### Structured catalogue identity and photos

- **What changed.** Match structured feeds through GTIN or normalized models. Keep legacy publication available and allow up to eight validated JPG/PNG shared product photos.
- **Why.** Structured identifiers make catalogue joins repeatable without blocking existing feed formats.
- **Alternatives.** Require full structured identity on every import or derive matches from image similarity.
- **Tested.** Catalogue join tests cover the case pair and GTIN, review-band holding, and photo upload and moderation. [Merchant and catalogue tests](../test/merchant-catalogue.test.ts), [Match tests](../test/catalogue-match.test.ts).
- **Requirement.** M2 AC1–AC2 and shared catalogue quality.

### Power provenance, title corrections and product reads

- **What changed.** Infer a power suggestion from the title, require merchant confirmation and send shared-title corrections and photo reports for operator review. Read current product terms from PostgreSQL.
- **Why.** Buyers can see which evidence is unconfirmed and existing order snapshots keep the purchased title.
- **Alternatives.** Require power entry before publication, let merchants change shared titles directly, or cache a separate product index.
- **Tested.** M2 AC3/AC4 verify ranking of unconfirmed power and the unchanged purchased title after correction. The same suite verifies photo moderation. [Merchant and catalogue tests](../test/merchant-catalogue.test.ts).
- **Requirement.** M2 AC3–AC4 and S8 product review.

### Catalogue Helper batch

- **What changed.** Suggest one explicit power value with evidence, up to 200 offers per batch. Publish the value only after merchant confirmation.
- **Why.** The mock can support a bounded enrichment workflow without inventing or applying product facts.
- **Alternatives.** Support other attributes via a schema-backed model provider or keep all enrichment manual.
- **Tested.** The batch processes 200 offers and tests the 40 T-12 input texts, tenant access, schema rejection and confirmation. [Merchant and catalogue tests](../test/merchant-catalogue.test.ts).
- **Requirement.** Catalogue Helper human confirmation, M2 product attributes and T-12.

### S8 agent stops and disputes

- **What changed.** Stop registered agents by key and standalone profiles individually. Use buyer order-help tickets for disputes.
- **Why.** A platform stop should revoke all connections to one registered agent while respecting the scope of independent profiles.
- **Alternatives.** Use a developer registry and a separate disputes state machine or restrict a stop to one connection.
- **Tested.** S8 tests verify stop notices, token rejection, spend release, mandatory notes, dispute resolution and audit history. [Merchant and catalogue tests](../test/merchant-catalogue.test.ts).
- **Requirement.** S8 platform operations, M6 agent privacy and M7 revocation.
