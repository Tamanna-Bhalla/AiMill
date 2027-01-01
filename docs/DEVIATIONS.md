# ShopSherpa PRD deviations

[Decision notes](DECISION_NOTES.md) record what changed, why, alternatives, verification and the linked requirement for each entry.

| Area | Current decision |
| --- | --- |
| Account identity | Email is globally unique because sign-in currently has no organization selector. The PRD describes per-organization uniqueness. |
| Feed upload | The 10 MiB cap resolves the conflicting 10 MB and 50 MB PRD limits. An upload can have up to 50,000 rows and 128 columns. Publication uses 500-row batches in one transaction. Draft mappings become fixed on activation, and run history stores the valid input file and validation results. |
| Remote feeds | The worker reads public HTTPS sources over IPv4, without redirects or URL credentials. It records bad files and failed checks in run history. The merchant sees reports in S4. External notifications and remote push integrations beyond signed stock updates remain separate. |
| Feed data | An identical snapshot never adds a missing-row strike. Absent SKUs are zeroed on two distinct clean full snapshots from the same source. Descriptions are plain text. Import validates the supplied or previously recorded MRP when available. |
| Additional formats | XLSX uses the first listed sheet, ignores formulas and cached formula values, assumes UTC for Excel date cells, and caps expanded data at 64 MiB. JSON accepts flat arrays of records and applies the same validations as CSV. |
| Case-study timing | Keep the PRD's offer details and limits. Use a configurable case-study clock for demo and integration tests so time-sensitive fixtures remain reproducible. |
| Demo data | The first three SKUs follow the PRD merchant example, with a corrected positive kettle price for the happy path. Two additional illustrative SKUs make the five-row slice fixture. A repeat seed preserves existing passwords and permissions. |
| Checkout | Money is integer paise. An open quote is the reservation. Saved addresses use the delivery PIN and a single address line. The simulator and signed events support paid, pending and failed outcomes. Signed amount mismatches create one operator review task. Live reconciliation, late-payment refunds and a production carrier integration remain separate. |
| Agent connection | The S13 consent page uses the built-in Mitra demo registration and records the displayed notice with each connection. The buyer gets a 30-minute opaque token. Registration and approval of external developers remain outside this demo. |
| Limit increases | The server binds the one-time code to the buyer's profile version and exact target limits. Local demos can deliver it to the API terminal. A production delivery adapter is needed to enable code issuance outside the demo. |
| Refund accounting | The refund amount is reserved against the paid order in PostgreSQL and a signed partner event completes the refund. A completed same-month refund credits agent spend. The partner handoff is simulated and actual payment-provider settlement remains separate. |
| Agent responses | Search returns structured offer facts. Seller names, titles, variant labels and other merchant-entered text stay in the human interface because those fields can contain contact or address details. Authenticated calls have an activity record. The log stores hashes for replay. New agent search-history rows omit raw text and the delivery PIN. |
| Quote worker | The app runs the expiry worker every five seconds. Reservations end at the deadline, and the worker marks due quotes and spend holds released in batches. The agent can read a decline using `get_approval_status`. |
| Search ranking | Rank-5 reads the stored merchant reliability score. A merchant without an assigned score defaults to 100, and the case-study merchant starts at 86. Daily scores replace that stored value once the merchant has at least 20 orders in the measurement window. |
| Buyer Assistant | A mock provider is the default. The optional HTTP adapter uses a vendor-neutral contract and was not tested against a live model. Search requires a PIN for explicit arrival deadlines. The saved buyer address supplies a default PIN when available. |
| Consumer pricing | The shared calculator uses the feed's delivery duration and free-delivery threshold, with arrival dates in India Standard Time. Holiday calendars, tax handling for business buyers and carrier-specific estimates are separate. |

## M8 sourcing

- PRD 3.3 assigns the Rs 1,00,000 spending limit to Imtiaz. Shalini's demo approval authority is Rs 5,00,000, an assumption because the PRD gives no figure for it. Both limits use GST-inclusive totals.
- The names Metro Lighting and Beacon Electricals are demo placeholders for the two unnamed, non-responding suppliers in PRD 3.3. The three named suppliers submit during the walkthrough.
- The seal applies to all HTTP roles and the application database role. A PostgreSQL superuser is outside the application access boundary and can inspect database storage.
- The mock RFQ Drafter suggests case-study quantity and simple LED specifications with open questions. The Comparison Writer selects three server-calculated sentences from an already-open comparison. Both are editable suggestions and have no write access to sourcing actions.
- Shalini is the only seeded approver. A total above her approval authority stays pending with a limit message. There is no second-approver routing in this milestone.
- The case starts with Rs 3,00,000 in the lighting budget. The company screen reports the budget after issued POs. The 14-day check groups by company and the normalized RFQ item identifier.
- Nova Lumen receives the purchase order in its portal. Receiving computes the GST-exclusive payable after reconciliation. Invoice settlement and moving funds are outside this workflow.
- The comparison PDF uses a standard Latin typeface. The XLSX keeps original Unicode labels and writes supplied strings as literal cells.

## M10 fulfilment

- The acceptance clock uses 09:00–18:00 IST on Monday to Friday. Merchant holidays are configurable data and the table starts empty. Existing order deadlines are preserved. Timeout and quiet-shipment notices are recorded on the buyer's order and shown in the app.
- The pilot uses one parcel and one SKU per order. S7 is available under Orders in the merchant portal. Delivery events come from the built-in simulator.
- A return window runs for seven days from the delivery event. Unopened changed-mind returns are approved by rule. Damage or wrong-item claims require evidence and go to the merchant. The changed-mind return cost is a merchant setting captured at quote time and defaults to zero.
- Evidence is stored privately under random names. Set `RETURN_MEDIA_ORIGIN` to a separate host and route it to the optional media listener for expiring merchant download links. Production media links require HTTPS. Photo links are unavailable when that listener is disabled.
- Cancellations reserve the remaining paid amount as an approved refund. Merchant handoff records the sent state. The signed partner event confirms completion. A live payout adapter and automatic partner retry are outside the pilot.
- Daily reliability uses the preceding 90 days. Buyer-requested cancellations are excluded from the cancellation penalty. A late delivery is a delivered parcel whose delivery date in IST falls after its promise date.

## M1/M2 merchant and catalogue

- Merchant login remains separate from approval to publish. Existing merchants with no onboarding record keep their prior storefront access. New merchant applications use operator proof review, including when format checks flag no issue.
- Local contact verification uses the demo terminal adapter. Settlement keeps provider tokens, delays a verified replacement by 24 hours and shows a security notice to the owner. Live contact and notice delivery, provider verification and disbursements require integrations.
- A merchant can configure one default delivery PIN range and the default delivery and return terms. New feed publications use these defaults for omitted fields. Existing offers can be edited in Catalogue.
- Structured feeds enable catalogue matching through GTIN or normalized model identity. Legacy feeds continue to publish without those fields or photos. The pilot accepts one to eight JPG or PNG photos on a shared product and checks dimensions when uploaded.
- Unconfirmed power is suggested by a deterministic title pattern. A merchant can confirm or correct it. Shared-title changes and report decisions require operator review. Product pages read current PostgreSQL data directly.
- The Catalogue Helper pilot supports one explicit power suggestion per offer through its default mock provider, with up to 200 offers in a batch. The merchant sees the evidence and confirms the suggestion before publication. Other attributes use manual entry.
- S8 groups buyer connections to registered agents by agent key and handles standalone profiles individually. A registered stop blocks new connections to that agent. The Disputes tab uses buyer order-help tickets.
