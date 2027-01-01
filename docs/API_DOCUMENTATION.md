# API documentation

The API is served on the web origin. Use JSON unless a CSV, XLSX, image or proof upload specifies a different content type.

## Authentication and errors

- `POST /api/v1/auth/login` accepts `{email,password}`, sets the HTTP-only `sid` cookie and returns `csrf_token`. Send that cookie and `X-CSRF-Token` for session mutations.
- Agent calls send an opaque bearer token and `{request_id,purpose,arguments}`. Tool names are `search_offers`, `create_quote`, `request_approval`, `get_approval_status` and `get_order_status`. Replay the same request ID only with identical inputs and the same profile version.
- Application errors generally return `{error:{code,message,fields,request_id}}`. Check the HTTP status and error code. Typical responses include `403 HUMAN_REQUIRED` for an agent approval, `409 QUOTE_EXPIRED` with a review link, and `403 SEALED_UNTIL` with the reopening time.
- Express validates inputs with route schemas. Monetary fields in the API use integer paise. Dates and deadlines use ISO formats. Use a unique `Idempotency-Key` on mutations that require it, including quote creation/approval and company approval.

## Workflow examples

| Action | Request and result |
| --- | --- |
| Preview a feed | `POST /api/v1/merchant/feeds/csv` with `{csv,preview:true,mapping?}`. Returns accepted and rejected rows without publishing |
| Search | `POST /api/v1/search` with `{filters,query?}`. Filters include `q`, `category`, `power_w`, `deliver_to`, `deliver_by`, and `max_landed_paise` |
| Quote and approve | `POST /api/v1/quotes` with `{offer_id,deliver_to,quantity?}`. The buyer sends `{approved_total_paise,address_id}` to `/api/v1/quotes/:id/approve` |
| Local simulator | `POST /api/v1/payments/:id/simulate` with optional `{status}` of `paid`, `pending`, or `failed` |
| Catalogue Helper batch | `POST /api/v1/merchant/catalogue/suggestions/batch` with `{offer_ids}` for at most 200 unique owned offers. Each result gives its suggestion or status |
| RFQ draft suggestion | `POST /api/v1/rfqs/draft-suggestion` with `{need}`. Returns suggested fields and questions or a null suggestion |
| Sourcing summary | `POST /api/v1/rfqs/:id/comparison/suggestion` with optional `{freight}`. Returns three editable sentences for an opened comparison or an empty array on provider failure |

For signed stock updates, register a merchant Ed25519 PEM public key at `POST /api/v1/merchant/offers/stock-key`. Send `X-Merchant-Id`, `X-Stock-Timestamp`, and the unpadded base64url `X-Stock-Signature`. Sign the UTF-8 prefix containing the method, path, organization ID and timestamp, each followed by a newline, then the raw JSON body. The endpoint accepts up to 500 distinct `{sku,stock,updated_at}` items. Payment and refund partner callbacks use the HMAC contract implemented in [checkout](../src/checkout.ts) and [refunds](../src/refunds.ts).

## Registered routes and access

Role declarations below are the application route policies. A role still needs tenant ownership or the relevant relationship for a record. The web shell and hashed frontend assets are also served by the app.

| Method | Path | Access |
| --- | --- | --- |
| POST | `/agent/v1/tools/:tool` | agent-token |
| GET | `/api/v1/addresses` | consumer |
| POST | `/api/v1/addresses` | consumer |
| GET | `/api/v1/agent-connect/:key` | consumer |
| POST | `/api/v1/agent-connect/:key` | consumer |
| GET | `/api/v1/agent-profiles` | consumer |
| POST | `/api/v1/agent-profiles` | consumer |
| PUT | `/api/v1/agent-profiles/:id` | consumer |
| GET | `/api/v1/agent-profiles/:id/activity` | consumer |
| POST | `/api/v1/agent-profiles/:id/limit-code` | consumer |
| POST | `/api/v1/agent-profiles/:id/revoke` | consumer |
| POST | `/api/v1/agent-profiles/:id/tokens` | consumer |
| GET | `/api/v1/agent-profiles/:id/versions` | consumer |
| GET | `/api/v1/approvals` | requester, approver |
| POST | `/api/v1/approvals/:id/decision` | requester, approver |
| GET | `/api/v1/approvals/:id/messages` | requester, approver |
| POST | `/api/v1/auth/login` | public |
| POST | `/api/v1/auth/logout` | consumer, merchant_owner, catalogue_manager, requester, approver, supplier, operator, org_admin |
| POST | `/api/v1/auth/merchant-register` | public |
| POST | `/api/v1/integrations/payment-events` | signed-payment |
| POST | `/api/v1/integrations/refund-events` | signed-refund |
| GET | `/api/v1/me` | consumer, merchant_owner, catalogue_manager, requester, approver, supplier, operator, org_admin |
| GET | `/api/v1/merchant/catalogue` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/catalogue.csv` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/catalogue/:id/confirm-power` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/catalogue/:id/corrections` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/catalogue/:id/images` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/catalogue/:id/suggestions` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/catalogue/:id/suggestions/:suggestionId/confirm` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/catalogue/:id/terms` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/catalogue/suggestions/batch` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/documents/:id` | merchant_owner, operator |
| GET | `/api/v1/merchant/feeds` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/feeds` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/feeds/:id` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/feeds/:id/activate` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/feeds/:id/pause` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/feeds/:id/run` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/feeds/:id/test` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/feeds/csv` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/feeds/price-holds` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/feeds/price-holds/:id/confirm` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/feeds/runs` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/feeds/runs/:id/errors` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/feeds/sample` | merchant_owner, catalogue_manager |
| PATCH | `/api/v1/merchant/offers/stock` | signed-stock |
| POST | `/api/v1/merchant/offers/stock-key` | merchant_owner |
| GET | `/api/v1/merchant/orders` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/orders.csv` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/orders/:id` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/orders/:id/accept` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/orders/:id/pack` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/orders/:id/ship` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/orders/:id/shipment-events` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/profile` | merchant_owner |
| POST | `/api/v1/merchant/profile/business` | merchant_owner |
| POST | `/api/v1/merchant/profile/code` | merchant_owner |
| POST | `/api/v1/merchant/profile/documents` | merchant_owner |
| POST | `/api/v1/merchant/profile/rules` | merchant_owner |
| POST | `/api/v1/merchant/profile/storefront` | merchant_owner |
| POST | `/api/v1/merchant/profile/submit` | merchant_owner |
| POST | `/api/v1/merchant/profile/verify` | merchant_owner |
| POST | `/api/v1/merchant/refunds/:id/action` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/reliability` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/returns` | merchant_owner, catalogue_manager |
| POST | `/api/v1/merchant/returns/:id/decision` | merchant_owner, catalogue_manager |
| GET | `/api/v1/merchant/settlement` | merchant_owner |
| POST | `/api/v1/merchant/settlement/code` | merchant_owner |
| POST | `/api/v1/merchant/settlement/verify` | merchant_owner |
| GET | `/api/v1/operator/catalogue` | operator |
| POST | `/api/v1/operator/catalogue/corrections/:id` | operator |
| GET | `/api/v1/operator/catalogue/images/:id` | operator |
| POST | `/api/v1/operator/catalogue/images/:id` | operator |
| POST | `/api/v1/operator/catalogue/matches/:id` | operator |
| GET | `/api/v1/operator/merchants` | operator |
| POST | `/api/v1/operator/merchants/:id/decision` | operator |
| GET | `/api/v1/ops/agents` | operator |
| POST | `/api/v1/ops/agents/stop` | operator |
| GET | `/api/v1/ops/catalogue` | operator |
| POST | `/api/v1/ops/catalogue/corrections/:id` | operator |
| GET | `/api/v1/ops/catalogue/images/:id` | operator |
| POST | `/api/v1/ops/catalogue/images/:id` | operator |
| POST | `/api/v1/ops/catalogue/matches/:id` | operator |
| GET | `/api/v1/ops/disputes` | operator |
| POST | `/api/v1/ops/disputes/:id/resolve` | operator |
| GET | `/api/v1/ops/history` | operator |
| GET | `/api/v1/ops/merchants` | operator |
| POST | `/api/v1/ops/merchants/:id/decision` | operator |
| POST | `/api/v1/ops/merchants/:id/pause` | operator |
| GET | `/api/v1/orders` | consumer |
| GET | `/api/v1/orders/:id` | consumer |
| POST | `/api/v1/orders/:id/cancel` | consumer |
| POST | `/api/v1/orders/:id/help` | consumer |
| GET | `/api/v1/orders/:id/returns` | consumer |
| POST | `/api/v1/orders/:id/returns` | consumer |
| POST | `/api/v1/orders/:id/returns/:returnId/refund` | consumer |
| POST | `/api/v1/orders/:id/returns/photo` | consumer |
| GET | `/api/v1/org/users` | org_admin |
| POST | `/api/v1/payments/:id/simulate` | consumer |
| GET | `/api/v1/products/:id` | consumer |
| GET | `/api/v1/products/:id/images/:imageId` | consumer |
| POST | `/api/v1/products/:id/images/:imageId/report` | consumer |
| POST | `/api/v1/quotes` | consumer |
| GET | `/api/v1/quotes/:id` | consumer |
| POST | `/api/v1/quotes/:id/approve` | consumer |
| POST | `/api/v1/quotes/:id/decline` | consumer |
| POST | `/api/v1/quotes/:id/refresh` | consumer |
| POST | `/api/v1/quotes/:id/review` | consumer |
| GET | `/api/v1/rfqs` | requester, approver |
| POST | `/api/v1/rfqs` | requester |
| POST | `/api/v1/rfqs/:id/award` | requester |
| GET | `/api/v1/rfqs/:id/comparison` | requester, approver |
| POST | `/api/v1/rfqs/:id/comparison/suggestion` | requester |
| GET | `/api/v1/rfqs/:id/export/:format` | requester, approver |
| GET | `/api/v1/rfqs/:id/questions` | requester, approver, supplier |
| POST | `/api/v1/rfqs/:id/questions` | supplier |
| POST | `/api/v1/rfqs/:id/questions/:questionId/answer` | requester |
| POST | `/api/v1/rfqs/:id/quotes` | supplier |
| GET | `/api/v1/rfqs/:id/quotes/:quoteId` | supplier |
| POST | `/api/v1/rfqs/:id/send` | requester |
| PATCH | `/api/v1/rfqs/:id/weights` | requester |
| POST | `/api/v1/rfqs/draft-suggestion` | requester |
| GET | `/api/v1/rfqs/inbox` | supplier |
| GET | `/api/v1/rfqs/suppliers` | requester |
| GET | `/api/v1/search` | consumer |
| POST | `/api/v1/search` | consumer |
| POST | `/api/v1/search/interpret` | consumer |
| GET | `/api/v1/sourcing/orders` | requester, approver |
| GET | `/api/v1/sourcing/orders/:id` | requester, approver |
| POST | `/api/v1/sourcing/orders/:id/invoice` | requester |
| POST | `/api/v1/sourcing/orders/:id/receipts` | requester |
| GET | `/api/v1/sourcing/orders/supplier` | supplier |
| GET | `/healthz` | public |
| GET | `/ops/agents` | operator |
| POST | `/ops/agents/stop` | operator |
| GET | `/ops/catalogue` | operator |
| POST | `/ops/catalogue/corrections/:id` | operator |
| GET | `/ops/catalogue/images/:id` | operator |
| POST | `/ops/catalogue/images/:id` | operator |
| POST | `/ops/catalogue/matches/:id` | operator |
| GET | `/ops/disputes` | operator |
| POST | `/ops/disputes/:id/resolve` | operator |
| GET | `/ops/history` | operator |
| GET | `/ops/merchants` | operator |
| POST | `/ops/merchants/:id/decision` | operator |
| POST | `/ops/merchants/:id/pause` | operator |
| GET | `/return-photos/:id` | signed-return-media |
