# ShopSherpa

Requires Node 20+ and PostgreSQL 16+. See the [delivery checklist](docs/PLAN.md).

1. Install dependencies with `npm ci`. Create a database and set the variables shown in `env.example`. The migration connection must be able to create or alter the `shop_app` login role. Its password is cluster-wide and is supplied through `SHOP_APP_PASSWORD`.
2. Run `npm run migrate`. If the database already has the original `001_foundation.sql` schema from the old runner, set `ADOPT_BASELINE=1` for the first run. Subsequent runs apply only new migrations. Run `npm run dev` to start the app.
3. For integration tests, provision a disposable database ending in `_test`, set both database URLs to that database, then run `npm run migrate` and `npm run check && npm test`. Tests reset fixture data in that database.

For the case-study seed, set `DEMO_CLOCK_START=2026-12-15T09:12:00+05:30`, distinct `DEMO_MERCHANT_PASSWORD` and `DEMO_BUYER_PASSWORD` values of at least 12 characters, and a random URL-safe `DEMO_AGENT_TOKEN` of at least 32 characters. Run `npm run seed` on the demo database. It creates Ashok at `ashok@sahyadri.example`, Neha at `neha@buyer.example`, and Mitra's scoped profile with a 30-minute token. The [sample merchant feed](test/fixtures/sahyadri-stock.csv) is uploaded during the walkthrough.

## Demo walkthrough

1. Migrate and seed a fresh demo database. Set `DEMO_CLOCK_START=2026-12-15T09:12:00+05:30`, `PORT=3000`, and a random `SIMULATED_PAYMENT_SECRET` of at least 32 characters. Start the API with `npm run dev`. The demo clock advances while the process runs.
2. In a second terminal, run `npm run web -- --port 5173 --strictPort` and open `http://localhost:5173`. As Ashok, select `test/fixtures/sahyadri-stock.csv`, upload the sample, verify the suggested columns, then select **Test mapping** and **Activate**. Expect five published rows and 12 units of the red Vayu mixer.
3. In a separate browser session, sign in as Neha. Search for `I need a 750 watt mixer grinder under 4000, delivered by Saturday`. Her saved address provides PIN `411038`. For a direct search, enter `Vayu 750W` and optionally set the PIN and arrival date under **Delivery filters**. Review the filter chips, choose **Get quote** on the red mixer, and select **Home**. Choose **Approve purchase**, then **Pay in simulator** with the **Paid** outcome selected.
4. Open **Orders** in both sessions. Expect the same placed order for one Vayu 750W mixer. Verify `VAYU-750-R3` has 11 units in PostgreSQL after checkout.

To use Mitra instead of buyer search, run `npm run demo:agent` with the seed's `DEMO_AGENT_TOKEN`. Open the printed link as Neha and continue with approval.

### Buyer Assistant provider

The default `BUYER_MODEL_PROVIDER=mock` runs locally. Set it to `off` to exercise simple word search. For an HTTP adapter, select `http`, set `BUYER_MODEL_URL`, and supply `BUYER_MODEL_TOKEN` if the adapter requires a bearer token. Production endpoints must use HTTPS. The adapter receives a JSON POST with `task`, `prompt_version`, `prompt`, `schema`, and `input`. A schema repair adds `repair` with validation issue codes. Return one JSON object matching the supplied schema. Both attempts share a three-second deadline. The request includes the buyer's words and fixed filters. Catalogue records and descriptions never enter the request.

The CSV API accepts a JSON body at `POST /api/v1/merchant/feeds/csv` with `csv`, optional `mapping` from field names to file headers, `preview` (defaults to `true`), and `mode` (`delta` or `full`). A preview reports row errors without publishing. Checkout monetary values are integer paise. `npm run build` builds the web client.

### Feed sources and schedules

In **Merchant feeds**, choose CSV, Excel (XLSX), or JSON, then upload a sample or provide a public HTTPS URL. Confirm the suggested columns, then test before activating the schedule. Use **Run now** to apply a replacement upload, **Pause** to stop scheduled checks, and **Download errors** for the original rejected rows and their reasons.

An unchanged file only updates the check time. Full snapshots that shrink by at least 40% stop with `ROWS_DROPPED`, and a price change over 50% appears under **Price changes to confirm**. An unreachable remote source retries after 5, 15, and 45 minutes before returning to its normal schedule.

Files are limited to 10 MiB and 50,000 rows. CSV and JSON use UTF-8. JSON is an array of flat objects with string, number, or null values. XLSX reads the first listed sheet and ignores formula cells, including their cached results. Excel date cells are interpreted in UTC.

The buyer can list and create profiles at `/api/v1/agent-profiles`, update a profile with `PUT /api/v1/agent-profiles/:id` and its current `version`, and read its `/:id/versions`. `POST /api/v1/agent-profiles/:id/tokens` returns a new short-lived token once. Use the buyer's browser session and CSRF token for mutations. After upgrading from the original seeded credential, issue a token through this endpoint or reseed the demo with a fresh credential.

For local demos, `DEMO_LIMIT_CODES=1` delivers the five-minute code to the API terminal. Read it there when testing an increased limit in **My agents**. With demo delivery disabled, raising limits requires a configured delivery adapter. Lowering limits and stopping an agent remain available.

### Signed stock updates

A merchant owner registers an Ed25519 PEM public key using `POST /api/v1/merchant/offers/stock-key` with the browser session and CSRF token. Keep the private key in the merchant's stock system. Send up to 500 distinct `{sku, stock, updated_at}` items in `PATCH /api/v1/merchant/offers/stock` as `{items:[...]}`.

Set `X-Merchant-Id` to the organization ID, `X-Stock-Timestamp` to an ISO 8601 time within five minutes of the server clock, and `X-Stock-Signature` to the unpadded base64url Ed25519 signature. Sign the UTF-8 prefix `PATCH\n/api/v1/merchant/offers/stock\n<organization ID>\n<timestamp>\n` followed by the exact JSON body bytes. The server reports how many items changed, how many were older or equal, and which SKUs were unknown.
