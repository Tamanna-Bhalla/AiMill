# ShopSherpa

Requires Node 20+ and PostgreSQL 16+. See the [delivery checklist](docs/PLAN.md).

1. Install dependencies with `npm ci`. Create a database and set the variables shown in `env.example`. The migration connection must be able to create or alter the `shop_app` login role. Its password is cluster-wide and is supplied through `SHOP_APP_PASSWORD`.
2. Run `npm run migrate`. If the database already has the original `001_foundation.sql` schema from the old runner, set `ADOPT_BASELINE=1` for the first run. Subsequent runs apply only new migrations. Run `npm run dev` to start the app.
3. For integration tests, provision a disposable database ending in `_test`, set both database URLs to that database, then run `npm run migrate` and `npm run check && npm test`. Tests reset fixture data in that database.
