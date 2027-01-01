# ShopSherpa: Phase 0 plan

## 1. Product
Merchants publish once; people and their authorised agents find, compare and buy with clear consent. B2C and B2B share one catalogue and one pricing service. Code calculates; models only interpret and draft; people approve.

## 2–3. Modules, requirements and status
Priority is from PRD section 5. The build prompt asks for P1 too, so P0 and P1 are in scope; P2 is deferred.

| Module | Main requirements | Priority | Screens | Tests | Phase |
|---|---|---|---|---|---|
| Foundation | auth, tenancy, RBAC, audit | P0 | – | T-23 | 1 (partial) |
| M1 Merchant | verification, delivery rules, score | P0 basics, score P1 | S7, S8 | score = 86 | 2 |
| M2 Catalogue | variants, offers, matching 90 / 70 | P0 | S8, S9 | 95 points | 2 |
| M3 Feeds | CSV (XLSX, JSON, API P1), freshness, safeguards | P0 | S4 | T-05, 16–18, 22 | 2 |
| M4 Assistant | filters, ranking, fallback | P0 | S1 | T-02, 12, 19 | 3 |
| M5 Pricing | paise, GST, 15-min quote, reservation | P0 | S2 | T-01, 03, 04 | 4 |
| M9 Checkout | approval, signed payment events | P0 | S2 | T-10, 11 | 4 |
| M7 Profiles | scopes, limits, revoke | P0 | S3, S13 | T-06–09 | 5 |
| M6 Gateway | six tools (P0: search, quote, approval) | P0/P1 | – | T-13, 14 | 5 |
| M8 Sourcing | sealed RFQ, scores, PO, receipt | P1 | S5, S6, S10, S11 | T-15, 21 | 6 |
| M10 Fulfilment | status P0; returns, refunds P1 | P0/P1 | S7, S12 | T-20 | 7 |

P2: published commerce-spec adapter, price history, substitutes, buying groups, Hindi search, agent anomaly detection.

## 4. Architecture
React/Vite → Express modular monolith (`/api/v1` sessions, `/agent/v1` tokens) → services → PostgreSQL with row-level security. A worker runs from the same code with a jobs table. Payment, delivery and model providers sit behind adapters with mocks.

## 5. Entities
organization → app_user, audit_event, merchant; category → product → variant → offer → price_step, stock_reservation, quote → approval → customer_order → payment_event, shipment, return_request → refund; merchant → feed → feed_run → feed_row_error; app_user + agent_app → agent_profile → agent_token, agent_call, agent_spend; rfq → supplier_quote; rfq → purchase_order → goods_receipt.

## 6. Pages
Shop: search, product, approval, agents, connect, orders/returns. Merchant: tasks, products, feeds, returns, settings. Business: RFQs, editor, compare, approvals, orders. Supplier: inbox. Operations: merchants, joins, agents, disputes, history.

## 7. API
auth, me, search, quotes(/approve), integrations/payment-events, merchant/feeds/{id}/runs, merchant/offers/stock, agent-profiles/{id}/revoke, rfqs(/send,/quotes,/award,/comparison), approvals/{id}/decision, orders/{no}/returns, ai/*, reports/*, ops/*; agent: POST /agent/v1/tools/{name}.

## 8. Phases
1 foundation · 2 merchant, catalogue, feeds · 3 search · 4 pricing, checkout · 5 agents, AI · 6 B2B · 7 fulfilment · 8 hardening, docs, deployment. The PRD's first vertical slice (CSV → agent quote → approval → order) is the checkpoint after phase 5.

## 9. Risks and decisions
- PRD conflict: uploads are capped at 10 MB (§15.1) but feed runs allow 50 MB (§12.3). Proposed: 50 MB for feeds, 10 MB otherwise.
- Email is globally unique (PRD: per organisation), because sign-in takes only email and password.
- The case-study dates (15–28 Dec 2026) are partly past, so seeds and tests need an injectable clock.
- Cross-tenant reads (published offers, orders shared by buyer and merchant, sealed quotes) need their own RLS policies.
- Overselling and monthly limits: row locks in one transaction.
- Lockout uses PostgreSQL with an email and peer IP key. Configure an explicit trusted proxy before deploying behind a proxy.
- UPI fee, DPDP and tax points need professional advice before real sales.

## 10. Delivery checklist

Check items only after their acceptance tests pass. The first slice is a checkpoint within P0. The verified slice passed 15 integration tests and a browser run from CSV upload through one placed order and a stock count of 12 to 11.

- [x] **1. Foundation hardening.** Forward migrations and environment-provisioned app password, auth tenant isolation, inactive organizations, persistent login throttling and guarded test database.
- [x] **2. Demo fixtures.** Seed Sahyadri Home Store and Ashok, Neha Kapoor and Mitra with the PRD category/order/month caps. Provide five merchant feed rows.
- [x] **3a. Slice catalogue, CSV and search.** Product, variant and offer, API mapping, preview and row errors, full snapshot guard, older-update protection, and deterministic PIN/date/landed-cost search (T-05, T-17, T-18).
- [x] **3b. Quotes.** Deterministic paise totals, fresh stock, 15-minute quotes, reservations and concurrent last-unit rejection. Revalidate the approved price and require a fresh decision when it changes (T-03, T-04).
- [x] **3c. Approval, checkout and first slice.** Human approval page, simulated payment and signed amount-checked events, idempotent order and stock mutation, merchant order view and a browser-to-database smoke test (T-10, T-11). The direct buyer walkthrough confirmed five published rows, Neha's search and purchase, the same order in both sessions, and stock 12 to 11.
- [x] **4a. Product feed safeguards and S4.** Verified T-05, T-16, T-17, T-18 and M3 AC1–AC4. Tests cover the injectable clock, freshness cutoffs, confirmed mapping, preview, fingerprints, the 40% snapshot guard, price holds, older stock, two-run absence, UTF-8 validation, safe error CSV, 5/15/45-minute retries, and tenant-scoped signed batches up to 500 items. PostgreSQL published 30,000 distinct CSV offers through HTTP in 5.98 seconds against a 15-second local budget. Browser checks at 390, 768, and 1440 px verified mapping, history, pause, stopped snapshots and the error download.
  - [x] Feed setup regression. Brave at 390, 768, and 1440 px verified upload, mapping test, activation, pause, resume, and rerun with the price-hold lookup pending. The mapping test showed row errors and kept activation disabled when every row failed. An API test and the registration walkthrough confirmed that attempted activation before approval leaves the tested feed in draft and the same draft can be activated after approval.
- [x] **4a follow-up. Merchant onboarding and catalogue (M1/M2).** Existing merchant roles, feeds, tasks, reliability, products, variants, offers, and checkout snapshots were reused. Tests verified distinct contact codes, private business proof, approval and storefront visibility, the token-only 24-hour settlement change, a 95-point catalogue join, held review-band offers, suggested-power ordering, private photo moderation, and preservation of bought titles after catalogue correction.
  - [x] M1 AC1–AC4 and M2 AC1–AC4 passed. Coverage includes the GSTIN check, the exact 24-hour settlement boundary, exact GTIN matching, the score bands, and the strict 0.85 title-similarity cutoff.
  - [x] Brave walkthrough at 1440 px using the production build. Mula registered, verified its contacts, uploaded private proof, received operator approval, and activated its mapped CSV. Its offer joined Sahyadri at 95 points. Neha saw both sellers on the shared product page.
  - [x] Catalogue Helper contract and isolation. API tests verified mock output with evidence, rejection of invalid provider output, tenant ownership, and publication only after merchant confirmation.
  - [x] S8 operations. API tests verified all five tabs, forbidden access for other roles, operator restrictions on price and order actions, a merchant pause and restore, dispute resolution and audit history, and stopping Mitra across buyer accounts with a required note and release of open spend.
  - Milestone 7 type checking, all 78 tests, and the production build passed. The 30,000-offer import test took 6.97 seconds against the existing 15-second budget.
- [ ] **4a follow-up. Buyer registration.** Self-service buyer onboarding remains separate from M1 and M2.
- [x] **4b. Buyer Assistant and search.** Verified M4 AC1–AC4 and T-02, T-12 and T-19. The injected Neha case resolves 750 W, ₹4,000 and 19 December 2026. Rank-5 returns 98.6 for A and 87.0 for C. Tests verified strict filters, deterministic explanations, 40 description attacks, provider validation and fallback, and tenant-scoped score history. Browser checks at 390, 768 and 1440 px verified the search, removable chips, comparison, and quote handoff.
- [x] **4c. Server-side agent lifecycle and gateway.** Buyer-only profile changes and version history, hashed 30-minute tokens, locked spend checks at request and approval, and cancellation and release on revocation. Verified the five-open-quote, three-approval-per-hour and 60-call-per-minute caps, logged request ID replay, and responses free of address and contact details. T-06–T-09, T-13, T-14 and the liar-agent scenario passed.
- [x] **4d. Buyer agent screens.** The S3 API tests verified the month usage, immediate cancellation on lower limits and the one-time code requirement. S13 tests verified read-only and 90-day defaults, stored consent and token issuance. Browser checks at 390, 768 and 1440 px verified the consent and profile layouts, one-time token display, and Stop when activity fails.
- [x] **5a. Buyer checkout review and quote expiry.** Tests verified the 15-minute worker release, replacement of an expired changed-price quote, rejection of its old approval, address PIN validation, and decline reporting with stock release. Browser checks at 390, 768 and 1440 px verified the approval layout, price-change notice and payment-checking message.
- [x] **5b. Session boundaries and refund accounting.** API tests verified agent-token rejection on all session-only routes and that a signed refund credits the same-month spend only when completed. Duplicate refund completions leave the balance unchanged. Two competing refunds allowed one allocation.
- [x] **5c. Fulfilment (M10, S7, S12).** Tests verified acceptance timeout and one stock restoration, event-time tracking and the 72-hour task, buyer cancellation and help, cross-merchant 404, photo validation and return eligibility, all four refund states, refund idempotency, and daily reliability reaching ranking (M1 AC1/AC4, M10 AC1–AC4, T-20, T-23).
  - The merchant holiday calendar starts empty. Adding holidays affects future acceptance deadlines.
  - [x] Neha's cracked-jar walkthrough passed at 390, 768, and 1440 px. The parcel was marked delivered on 17 December, Neha attached a photo on 18 December, and Ashok closed the replacement on 21 December with zero refunds. The evidence download used a separate origin.
  - [x] Final type check, 68 tests, and production build passed. The 30,000-row import took 4.69 seconds. The M4 ranking API case after that import took 1.75 seconds following the indexed search lookup fix.
- [x] **5d. Demo checkout release.** A signed payment amount mismatch leaves checkout untouched and creates a deduplicated operator review task. Expired payments return a fresh-quote path. Live payment reconciliation remains outside the demo.
- [x] **6. B2B sourcing.** Verified RFQs, sealed quotations, comparison, company approval, purchase orders and partial receipts (T-01, T-15, T-21).
  - [x] Part A API: validate RFQ terms and deliveries, restrict invitations and quotations, seal prices until the deadline (T-15), and share supplier answers anonymously.
  - [x] Part B API: deterministic comparison, GST, price steps, quantities, score and recommendation validation (T-01, M8 AC1).
  - [x] Part C: GST-inclusive limits, 14-day aggregation, own-request refusal, revised-quote approval and one PO on concurrent approval. Trimurti receipts reconcile 500 ordered, 496 accepted and 500 invoiced with a Rs 820 difference (M8 AC3–AC4).
  - [x] Browser walkthrough at 390, 768 and 1440 px: five invitations, three sealed quotes, comparison filters, recommendation, approval, supplier PO and receipt matching. PDF and formula-safe XLSX downloads reopened with the case values.
  - M8 final type check and all 59 tests passed. The 30,000-row feed benchmark exceeded its budget during the Part A and B runs and passed in 6.45 seconds on the final disposable PostgreSQL run.
- [x] **7a. XLSX and JSON feed uploads.** Added after the CSV acceptance gate passed. Tests verified first-listed-sheet selection, Excel dates, ignored formula values, flat JSON records, and shared mapping and safeguards. JSON upload also passed in the browser.
- [ ] **7b. Further P1.** Live payment and delivery adapters and expanded parcel and returns handling.

### Milestone 8 release gate

- [x] RFQ Drafter and Comparison Writer provide editable, schema-validated suggestions. Catalogue Helper accepts batches up to 200. T-12 exercised the same 40 input texts against all four assistants.
- [x] [Coverage](COVERAGE.md) maps T-01 through T-23 and the ten modules' acceptance criteria. Final T-22 verification measured 165.5 ms p95 across 100 concurrent searches during a 30,000-row import, which published in 3.58 seconds.
- [x] [Security review](SECURITY.md) verified declared access, tenant-table RLS, agent response and log privacy, production configuration and rate limits. The repo and history scan and npm audit returned zero findings within their documented scope.
- [x] Fresh native clone and empty-database setup completed in 20.5 seconds. The standalone worker expired a quote, six demo human roles signed in and passed role checks, and records persisted after restart.
- [ ] Docker container startup. The official Compose CLI validated the configuration. The verification host has no Docker Engine.
- [x] [Student demonstration checklist](RELEASE_CHECKLIST.md) records all 12 PRD §18.1 evidence items. The final type check, 88 tests and build passed. Both demos passed at 390, 768 and 1440 px.

### Frontend design verification

- [x] Type check, all 88 tests, and the production build passed. Brave captured the ten updated screens at 390, 768 and 1440 px. The browser checks found no horizontal page overflow and verified 44 px buttons on the mobile screens checked.
- [x] The buyer demo verified CSV mapping and activation, agent consent and checkout, Rs 3,499 changing to Rs 3,599, stock 12 to 11, a delivered order, return photo preview and replacement. The operator Stop agent dialog kept keyboard focus inside and closed with Escape.
- [x] The Trimurti walkthrough verified the sealed quotations, 96.5 / 83.6 / 92.4 scores, company approval, PO-2026-0093, 496 accepted pieces and the Rs 820 variance at all three widths.

## Next milestones in order

1. Validate the Compose deployment on a host with Docker Engine.
2. Buyer registration and live payment, merchant contact and settlement adapters.
