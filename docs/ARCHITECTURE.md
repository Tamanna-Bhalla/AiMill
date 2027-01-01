# Architecture

ShopSherpa is a modular monolith. The React/Vite application speaks HTTP to Express. PostgreSQL stores each business record and enforces tenant access with RLS. A process from the same codebase runs the background jobs.

```mermaid
flowchart LR
  Browser["React web app"] -->|Session and CSRF| App["Express modular monolith"]
  Agent["Scoped external agent"] -->|Opaque token| App
  Integration["Stock and payment partners"] -->|Signed request| App
  App --> DB[("PostgreSQL with RLS")]
  Worker["Quote, feed and fulfilment worker"] --> DB
  App --> Models["Schema-checked suggestion providers"]
```

| Area | Main server modules | Responsibility |
| --- | --- | --- |
| Identity and operations | `app.ts`, `route-access.ts`, `operations.ts`, `merchant-onboarding.ts` | Role declarations, sessions, proof review and operations audit |
| Catalogue and feeds | `feed-import.ts`, `merchant-feed.ts`, `catalogue-match.ts` | Validate and publish mapped snapshots, check freshness and match offers |
| Buyer search | `buyer-interpreter.ts`, `offer-search.ts`, `ranking.ts`, `pricing.ts` | Turn text into checked filters, compute costs and arrival, rank offers |
| Checkout and agents | `checkout.ts`, `agent-gateway.ts`, `agent-spend.ts`, `quote-expiry.ts` | Reserve stock, enforce spending, capture human approval and create an order once |
| Sourcing | `sourcing.ts`, `sourcing-comparison.ts`, `sourcing-orders.ts`, `sourcing-receiving.ts` | Seal quotes, compare terms, approve expenditure, issue POs and reconcile receipts |
| Fulfilment | `fulfilment.ts`, `shipping.ts`, `returns.ts`, `order-refunds.ts` | Merchant acceptance, shipment state, returns and refund accounting |

AI providers only suggest data. The Buyer Assistant uses a deterministic parser before optional interpretation. Catalogue Helper confirms evidence against a merchant's source. The RFQ Drafter prepares editable fields. The Comparison Writer selects three sentences from server-calculated facts after the quotes are open. Pricing, matching, ranking, approvals and stock changes run in deterministic server code.

The same app can serve the Vite build on the API origin. `src/server.ts` normally starts inline jobs. Set `WORKER_MODE=external` and run `src/worker.ts` for separate processes. The same injected clock drives time-based API and worker actions.
