# Testing

Create a disposable PostgreSQL database ending in `_test`. Set both PostgreSQL URLs to that same database, then run:

```sh
npm run migrate
npm run check && npm test && npm run build
```

The integration suites guard the database name before fixtures reset tenant data. The automated tests run sequentially and use an injected clock. They need no live payment, carrier, model or messaging service.

## Evidence and reproducibility

- [Coverage map](COVERAGE.md) links T-01 through T-23 and all ten modules' acceptance criteria to the test files and cases.
- [Security](SECURITY.md) documents the dependency audit, secret scan, route declarations, RLS and production-mode tests.
- [README walkthroughs](../README.md#demo-walkthrough) describe the consumer and sourcing cases. Use separate sessions for each demo role, and reset to clean fixture data before rerunning a walkthrough.
- Native setup from a fresh local clone and an empty PostgreSQL database took 20.5 seconds on the verification host, with prerequisites already installed. The setup applied migrations and seeded the demo in one command. The built app served the web assets, six demo human roles signed in with route checks, the standalone worker expired a quote, and the records persisted after restart.
- The load test publishes 30,000 rows during a wave of 100 authenticated buyer searches. It verifies overlap with the actual database write transaction and reports elapsed publication time and the 95th-percentile HTTP latency. The limits are 15 seconds and 500 milliseconds.
- Run `node scripts/scan-secrets.mjs` and `npm audit` for a current security scan. The secret scan reports file names and rule names without printing matched values.

See [release evidence](RELEASE_CHECKLIST.md) for the final gate and the PRD definition of done.
