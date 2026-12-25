# ShopSherpa

Requires Node 20+ and PostgreSQL 16+. See the [delivery checklist](docs/PLAN.md).

1. Install dependencies with `npm ci`. Create a database and set the variables shown in `env.example`. The migration connection must be able to create or alter the `shop_app` login role. Its password is cluster-wide and is supplied through `SHOP_APP_PASSWORD`.
2. Run `npm run migrate`. If the database already has the original `001_foundation.sql` schema from the old runner, set `ADOPT_BASELINE=1` for the first run. Subsequent runs apply only new migrations. Run `npm run dev` to start the app.
3. For integration tests, provision a disposable database ending in `_test`, set both database URLs to that database, then run `npm run migrate` and `npm run check && npm test`. Tests reset fixture data in that database.

For the case-study seed, set `DEMO_CLOCK_START=2026-12-15T09:12:00+05:30`, distinct `DEMO_MERCHANT_PASSWORD` and `DEMO_BUYER_PASSWORD` values of at least 12 characters, and a random URL-safe `DEMO_AGENT_TOKEN` of at least 32 characters. Run `npm run seed` on the demo database. It creates Ashok at `ashok@sahyadri.example`, Neha at `neha@buyer.example`, and Mitra's scoped profile with a 30-minute token. The [sample merchant feed](test/fixtures/sahyadri-stock.csv) is uploaded during the walkthrough.

## Run the first slice

1. Set `DEMO_CLOCK_START=2026-12-15T09:12:00+05:30` and a random `SIMULATED_PAYMENT_SECRET` of at least 32 characters. Run `npm run dev` for the API. The demo clock advances from the case-study time while the process runs.
2. Run `npm run web` in a second terminal and open `http://localhost:5173`. Sign in as Ashok, select `test/fixtures/sahyadri-stock.csv`, preview it, and publish it as full inventory.
3. With the seed's `DEMO_AGENT_TOKEN` set, run `npm run demo:agent`. Open the printed approval link and sign in as Neha. Review the quote, approve it, and choose **Pay in simulator**.
4. Open **Orders** as Ashok. The merchant sees the placed order, and stock for `VAYU-750-R3` falls from 12 to 11. Neha can see the order in her account.

The CSV API accepts a JSON body at `POST /api/v1/merchant/feeds/csv` with `csv`, optional `mapping` from field names to file headers, `preview` (defaults to `true`), and `mode` (`delta` or `full`). A preview reports row errors without publishing. Checkout monetary values are integer paise. `npm run build` builds the web client.

The buyer can list and create profiles at `/api/v1/agent-profiles`, update a profile with `PUT /api/v1/agent-profiles/:id` and its current `version`, and read its `/:id/versions`. `POST /api/v1/agent-profiles/:id/tokens` returns a new short-lived token once. Use the buyer's browser session and CSRF token for mutations. After upgrading from the original seeded credential, issue a token through this endpoint or reseed the demo with a fresh credential.
