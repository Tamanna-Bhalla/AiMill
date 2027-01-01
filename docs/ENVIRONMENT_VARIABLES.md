# Environment variables

Use `env.example` for native setup or `.env.compose.example` for local Compose setup. These templates omit working credentials.

| Name | Used by | Value |
| --- | --- | --- |
| `ADMIN_DATABASE_URL` | Migration and seed | Admin PostgreSQL URL. Keep it out of app and worker environments in production |
| `DATABASE_URL` | API, worker and tests | PostgreSQL URL for `shop_app` |
| `SHOP_APP_PASSWORD` | Migration, Compose | Password for the cluster-wide app login. Match the app URL |
| `ADOPT_BASELINE` | Migration | Optional `1` for a known legacy database with only the original foundation schema already applied |
| `NODE_ENV` | API, worker and seed | `production` enables secure runtime settings and rejects demo switches |
| `APP_ORIGIN` | Production API and worker startup | Exact HTTPS origin without a trailing slash, such as `https://shop.example.test` |
| `TRUST_PROXY_HOPS` | API | Trusted forwarding hops, default `0`. Set only behind a correctly configured proxy |
| `PORT` | API | HTTP listener, default `3000` |
| `WEB_DIST` | API | Vite build directory, default `dist` |
| `WORKER_MODE` | API | `inline` by default or `external` with a separate worker |
| `RETURN_MEDIA_ORIGIN`, `RETURN_MEDIA_PORT` | API | Optional dedicated media origin and local listener port, default `3001` |
| `DEMO_CLOCK_START` | Local API, worker and seed | Case-study ISO timestamp. The demo clock advances while the API is running |
| `DEMO_MERCHANT_PASSWORD`, `DEMO_BUYER_PASSWORD` | Seed | Distinct passwords of at least 12 characters |
| `DEMO_OPERATOR_PASSWORD`, `DEMO_SOURCING_PASSWORD` | Seed | Passwords of at least 12 characters to add the operator or company and supplier accounts |
| `DEMO_AGENT_TOKEN` | Seed and Mitra script | Random URL-safe token of at least 32 characters. Seeded tokens expire after 30 minutes |
| `SIMULATED_PAYMENT_SECRET` | API | Random secret of at least 32 characters for signed payment and refund events and the local simulator |
| `DEMO_LIMIT_CODES`, `DEMO_MERCHANT_CODES` | Local API | `1` enables terminal-only demo delivery for the corresponding codes |
| `BUYER_MODEL_PROVIDER` | API | `mock` by default, `off` for fallback, or `http` |
| `BUYER_MODEL_URL`, `BUYER_MODEL_TOKEN` | API | Vendor-neutral HTTP endpoint and optional bearer token. Production requires HTTPS |
| `SHOPSHERPA_URL` | Mitra script | Web/API origin. Set it to the built app URL such as `http://localhost:3000` |
| `POSTGRES_DB`, `POSTGRES_PASSWORD` | Compose | Database name and PostgreSQL admin password. Use URL-safe random credentials |
| `DEMO_PORT` | Compose | Host loopback port, default `3000` |

The sourcing assistants and Catalogue Helper use in-process mock providers in the runtime. Tests can inject alternatives without exposing an endpoint for model-driven business actions.
