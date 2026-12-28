# ShopSherpa PRD deviations

| Area | Current decision |
| --- | --- |
| Account identity | Email is globally unique because sign-in currently has no organization selector. The PRD describes per-organization uniqueness. |
| Feed upload | The slice accepts direct CSV text in a JSON request capped at 1 MB. Mapping is accepted by the API. Saved maps, remote and scheduled feed runs, raw input retention, large-file streaming (the PRD gives 10 MB and 50 MB in different sections) and browser mapping remain on the P0 checklist. |
| Case-study timing | Keep the PRD's offer details and limits. Use a configurable case-study clock for demo and integration tests so time-sensitive fixtures remain reproducible. |
| Demo data | The first three SKUs follow the PRD merchant example, with a corrected positive kettle price for the happy path. Two additional illustrative SKUs make the five-row slice fixture. A repeat seed preserves existing passwords and permissions. |
| Checkout | Money is integer paise. An open quote is the reservation. Saved addresses use the delivery PIN and a single address line. The simulator and signed events support paid, pending and failed outcomes. Live payment reconciliation, late-payment refunds and carrier integration remain separate. |
| Agent connection | The S13 consent page uses the built-in Mitra demo registration and records the displayed notice with each connection. The buyer gets a 30-minute opaque token. Registration and approval of external developers remain outside this demo. |
| Limit increases | The server binds the one-time code to the buyer's profile version and exact target limits. Local demos can deliver it to the API terminal. A production delivery adapter is needed to enable code issuance outside the demo. |
| Refund accounting | The signed simulator integration records pending and completed refund events and credits a completed same-month refund against agent spend. The returns workflow and live provider integration remain separate. |
| Agent responses | Search returns structured offer facts. Seller names, titles, variant labels and other merchant-entered text stay in the human interface because those fields can contain contact or address details. Authenticated calls have an activity record. The log stores request ID and input hashes for replay, and omits raw purpose text and arguments. |
| Quote worker | The app runs the expiry worker every five seconds. Reservations end at the deadline, and the worker marks due quotes and spend holds released in batches. The agent can read a decline using `get_approval_status`. |
| Search ranking | Search uses deterministic filters, landed cost and freshness. Merchant reliability contributes a constant until reliability inputs and the T-02 reference case are supported. |
