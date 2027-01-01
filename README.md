# ShopSherpa

ShopSherpa helps a buyer compare offers, review an agent-prepared quote and place an order. It also supports a company RFQ from sealed supplier quotations through approval, PO and receiving.

## Local setup

Use Node.js 22.12 or newer and PostgreSQL 16 or newer. Create a fresh database such as `shopsherpa`, copy `env.example` to `.env`, and fill in the database URLs and demo credentials. Use distinct URL-safe database passwords and matching `SHOP_APP_PASSWORD` and app connection credentials. The database admin needs permission to create the app login role.

On Windows, stop any running app or Vite dev-server processes before rerunning `npm ci`; they can keep esbuild's executable locked.

Run these commands in a shell without conflicting exported database variables. Node gives existing environment variables precedence over `.env`.

```sh
node --env-file=.env --import tsx db/migrate.ts
node --env-file=.env --import tsx db/seed-demo.ts
npm run build
node --env-file=.env --import tsx src/server.ts
```

Open `http://localhost:3000`. The seed loads both demo case studies when `DEMO_SOURCING_PASSWORD` is supplied. With the variables already exported in your shell, `npm run setup:demo` runs both database steps. The app runs its workers by default. See [environment variables](docs/ENVIRONMENT_VARIABLES.md) for details.

### Docker Compose

Copy `.env.compose.example` to `.env.compose` and fill in the blank values. Provide different passwords for each account group and random values of at least 32 characters for the agent token and payment secret.

```sh
docker compose --env-file .env.compose up --build -d
```

Open `http://localhost:3000`. Compose starts PostgreSQL, applies migrations and seeds in a one-shot service, then starts the app and worker. See [deployment](docs/DEPLOYMENT.md) for service checks and the scope of verification.

## Demo accounts

Use separate browser profiles or private sessions for different roles.

| Role | Sign-in email | Password variable |
| --- | --- | --- |
| Ashok, Sahyadri merchant | `ashok@sahyadri.example` | `DEMO_MERCHANT_PASSWORD` |
| Neha, buyer | `neha@buyer.example` | `DEMO_BUYER_PASSWORD` |
| Imtiaz, Trimurti requester | `imtiaz@trimurti.example` | `DEMO_SOURCING_PASSWORD` |
| Shalini, Trimurti approver | `shalini@trimurti.example` | `DEMO_SOURCING_PASSWORD` |
| Prakash, Ujjwal and Nova suppliers | `supplier@prakash.example`, `supplier@ujjwal.example`, `supplier@nova.example` | `DEMO_SOURCING_PASSWORD` |
| Platform operator | `operator@shopsherpa.example` | `DEMO_OPERATOR_PASSWORD` |

Mitra uses the seeded 30-minute token from `DEMO_AGENT_TOKEN`. If it expires, issue a token for Mitra from Neha's **My agents** page and use that token for the demo script. The seed also creates two additional invited suppliers that leave the RFQ unanswered.

## Demo walkthrough

Use the [10-minute presenter script](docs/DEMO_SCRIPT.md) for the price-change and sourcing cues, exact scores, and preflight setup.

### Ashok, Neha and Mitra

1. Start from a fresh demo database with `DEMO_CLOCK_START=2026-12-15T09:12:00+05:30` and a random `SIMULATED_PAYMENT_SECRET`. As Ashok, load the [sample CSV](test/fixtures/sahyadri-stock.csv), select **Upload sample**, review the mapping, select **Test mapping** and **Activate**. The feed publishes five rows. The red Vayu mixer starts at 12 units.
2. As Neha, search for `750 watt mixer grinder under 4000, delivered by Saturday`. Confirm the 750 W, ₹4,000 and arrival filter chips. To follow the agent workflow, leave the search results open and run Mitra in another terminal.
3. Set `SHOPSHERPA_URL=http://localhost:3000` in the local env file, then run `node --env-file=.env --import tsx scripts/mitra.ts`. For Compose, use `.env.compose` and export the same URL. Mitra searches, prepares the quote and prints the approval link. Open it as Neha and check **Prepared by Mitra**, the address, price, return rule and delivery date.
4. Select **Approve purchase**, then **Pay in simulator** with **Paid** selected. Check **Orders** as Neha and Ashok. The red Vayu mixer now has 11 units in Ashok's **Catalogue**.

### Trimurti, from RFQ to PO

1. As Imtiaz, open the seeded 500-piece RFQ. Five suppliers are invited, with deliveries of 200, 200 and 100 pieces. To practise authoring, use **New RFQ** and try **Suggest draft** before filling the delivery splits and deadlines.
2. As each of the three suppliers below, open **Supplier inbox**, select **Submit quotation**, enter the terms, and confirm the specs. Offer 500 pieces in packs of one and set validity after 17 December 2026.

   | Supplier | Minimum pieces | Price steps in Rs per piece | Freight in Rs | Delivery days |
   | --- | ---: | --- | ---: | ---: |
   | Prakash Lighting | 200 | 200: 212 | 6,000 | 7 |
   | Ujjwal Electricals | 500 | 500: 198 | 9,500 | 14 |
   | Nova Lumen | 100 | 1: 219, 100: 211, 500: 205 | 4,000 | 9 |

3. Check **Open comparison** as Imtiaz before 17:00 IST on 17 December. The page shows the seal deadline. Set `DEMO_CLOCK_START=2026-12-17T17:00:00+05:30` and restart the app. With Compose, recreate the app and worker with the new clock using `docker compose --env-file .env.compose up -d --no-deps --force-recreate app worker`. Sign in again.
4. Verify landed costs of ₹1,12,000, ₹1,08,500 and ₹1,06,500. Review the comparison, select Nova Lumen and enter a reason. The ₹1,25,670 GST-inclusive request goes to Shalini before any PO is issued.
5. As Shalini, approve it in **Approvals**. Nova Lumen sees **PO-2026-0093** in **Purchase orders**. As Imtiaz, record 296 accepted and four rejected, then another 200 accepted. Record an invoice for 500 pieces to see the four-piece, ₹820 difference and ₹1,05,680 payable before GST.

## Project references

[Architecture](docs/ARCHITECTURE.md) · [Database](docs/DATABASE.md) · [API documentation](docs/API_DOCUMENTATION.md) · [Security](docs/SECURITY.md) · [Testing](docs/TESTING.md) · [Deployment](docs/DEPLOYMENT.md) · [Environment variables](docs/ENVIRONMENT_VARIABLES.md) · [Known limitations](docs/KNOWN_LIMITATIONS.md) · [Decision notes](docs/DECISION_NOTES.md) · [Delivery checklist](docs/PLAN.md)
