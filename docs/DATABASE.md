# Database

PostgreSQL is the source of truth. Run migrations with an admin connection and serve traffic through `shop_app`. The app wraps tenant actions in transactions and uses a transaction-local organization and clock. RLS and narrow security-definer functions control the cross-tenant catalogue, order and supplier views.

| Domain | Main relations | Constraints and invariants |
| --- | --- | --- |
| Identity | `organization`, `app_user`, `session`, `login_attempt`, `public_auth_rate`, `audit_event` | Organization status gates login, sessions use hashed tokens, audit writes are append-only |
| Merchant | `merchant_profile`, `merchant_document`, `merchant_settlement_account`, `merchant_score`, `merchant_holiday` | Business proof is tenant private, verified replacement settlement starts after 24 hours |
| Catalogue and stock | `product`, `variant`, `offer`, `catalogue_product`, `catalogue_match`, `catalogue_suggestion`, `merchant_feed`, `feed_run`, `feed_price_hold` | Shared catalogue identity is separate from merchant terms, publication is atomic, stock has an observation time |
| Consumer purchase | `buyer_address`, `quote`, `payment_event`, `payment_exception`, `customer_order` | The active quote holds stock. An approved payment event can produce one order per quote |
| Agents and assistants | `agent_profile`, `agent_profile_version`, `agent_token`, `agent_spend`, `agent_call`, `agent_consent`, `ops_agent_stop`, `ai_call`, `search_session`, `search_result` | Row-locked active limits, scoped credential hashes, request replay protection, separate open, spent and released money |
| Sourcing | `rfq`, `rfq_line`, `rfq_delivery`, `rfq_invitation`, `supplier_quote`, `supplier_quote_price`, `award`, `approval`, `purchase_order`, `goods_receipt`, `sourcing_invoice` | Supplier prices are sealed to API roles until the deadline, with the accepted revision retained on the PO |
| Fulfilment | `shipment`, `shipment_event`, `order_help`, `return_request`, `return_photo`, `order_refund` | Event-time shipment ordering, private evidence, locked refund allocations and signed completion |

Money is integer paise. References binding tenants and foreign records use organization and record IDs where needed. The consumer checkout, merchant refunds and company approvals use row locks and uniqueness checks around their state transitions.

## Migrations and data

`npm run migrate` applies numbered SQL files in order under an advisory lock. `schema_migration` tracks the applied prefix. Add a new file for changes to a deployed schema. The migration script initializes or updates the `shop_app` password from `SHOP_APP_PASSWORD`. A cluster with multiple ShopSherpa databases shares that login password.

`npm run seed` loads the demo identities and sourcing data when the relevant credentials are supplied. The seed preserves existing demo passwords. Use `npm run setup:demo` to migrate and seed together. Tests reset their data and require a database ending in `_test`.
