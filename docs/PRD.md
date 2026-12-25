# ShopSherpa requirements

This repository summary tracks the requirements of the supplied AI Mill ShopSherpa PRD, final edition. Section numbers and test IDs refer to that edition. See [the delivery checklist](PLAN.md) for status and [the deviations log](DEVIATIONS.md) for implementation differences.

## P0 (PRD §5.1)

- Separate merchant and buyer identities, tenant isolation, role-checked actions and append-only audit records.
- Kitchen appliance catalogue with products, variants and merchant offers. Validate and report errors on mapped CSV runs. Preserve valid published offers when an incoming full snapshot is suspect and ignore older updates.
- Search with price, category, PIN and arrival filters, landed cost and deterministic ranking. The Buyer Assistant turns buyer language into schema-validated filters and falls back to keyword search when unavailable. Descriptions do not grant authority.
- Buyer-owned agent profiles with scopes, category restrictions, per-order and monthly caps, expiry, revocation and call limits. Agent tools search, create a quote and request approval. Agent output excludes contact and address details.
- Quote with fresh stock and price checks, 15-minute expiry and a reservation. Show changed terms and require fresh approval. A human approves and pays in the simulator. Only verified payment events can create an order, and retries must not duplicate the order or stock decrement.
- Buyer order status, merchant orders and audit, restricted to eligible owners. Show the full flow in the web UI.

## First slice (PRD §5.5)

Sahyadri Home Store uploads five products. Mitra searches for Neha Kapoor, quotes one eligible offer and requests approval. Neha views the terms and approves on a page. The merchant can see the resulting order and stock drops by one following checkout.

## Later milestones (PRD §§5.2–5.3)

B2B sourcing (RFQ, sealed bids, deterministic comparison, company approval, PO and receipts), additional feed formats, returns/refunds, delivery and payment adapters, exports and merchant quality scoring are commercial expansion. Other P2 capabilities follow separately.
