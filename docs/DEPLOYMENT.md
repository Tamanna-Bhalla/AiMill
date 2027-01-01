# Deployment

## Local demo with Compose

Copy `.env.compose.example` to `.env.compose` and fill in the required credentials. Keep the database passwords URL-safe. Run:

```sh
docker compose --env-file .env.compose config --quiet
docker compose --env-file .env.compose up --build -d
docker compose --env-file .env.compose ps
```

PostgreSQL is given a persistent volume and no published host port. A one-shot setup service waits for database health, runs migrations and seeds the demo data. The app and worker start after setup succeeds. The app binds to host loopback at port 3000 by default. Check `GET /healthz` for database connectivity. Use `docker compose logs setup app worker` with the same env file to diagnose startup. [Compose startup order](https://docs.docker.com/compose/how-tos/startup-order).

Stopping the services preserves the named volume. To replay the demo without the previous data, choose a new Compose project name and an unused host port. The official Compose CLI validated this configuration. The Docker engine was unavailable on the verification host.

## Native or managed runtime

1. Install the locked dependencies and build the web client with `npm run build`.
2. Run `npm run migrate` once with the administrative connection and app role password.
3. Pass only the app database credential to the API and worker. Run `npm start` for the built app. Set `WORKER_MODE=external` and run `npm run worker` when using a separate process.
4. For HTTPS deployment, set `NODE_ENV=production` and the exact `APP_ORIGIN` at startup. Route requests for the web and API through the same TLS origin. Leave demo settings disabled. See [security](SECURITY.md) for proxy trust and cookie behaviour.
5. If private evidence is enabled, proxy the media listener to a separate HTTPS origin. Keep database backups and verify restoring them before a customer pilot.

The Compose file is a local demo profile. Use your own deployment environment and secret store for production integration credentials. See [environment variables](ENVIRONMENT_VARIABLES.md) and [known limitations](KNOWN_LIMITATIONS.md).

## Low-cost hosted deployment on Render

Use one 512 MB Docker web service, one 512 MB Docker background worker and a Basic Render Postgres database in the same region and workspace. At published starting prices, budget about US$20 per month for compute plus database storage and any usage charges. The separate worker runs expiry, feed and fulfilment jobs when the web app receives no traffic. [Render pricing](https://render.com/pricing), [Background workers](https://render.com/docs/background-workers).

### Migrate and provision accounts

1. Create a PostgreSQL 16 or newer database named `shopsherpa`. Keep external access restricted to the administrator's IP during provisioning. Obtain the database owner's external connection URL and the private internal URL from the database's Connect panel. The owner used for migrations needs schema ownership, permission to install `citext`, and authority to create and manage `shop_app`. [Connect to Render Postgres](https://render.com/docs/postgresql-creating-connecting), [Supported extensions](https://render.com/docs/postgresql-extensions).
2. From a checkout of the commit being deployed, run `npm ci --include=dev`. In the local, ignored `.env.render-admin` file, set `ADMIN_DATABASE_URL` to the owner's full external URL with `sslmode=verify-full` and `SHOP_APP_PASSWORD` to a strong random password. Use a client that trusts the Render database certificate. `shop_app` is created by the migration runner on a fresh cluster. If you provision that role in advance, have the same owner create it with `LOGIN` and no elevated privileges. The runner grants the app permissions and sets its password.

   ```sh
   node --env-file=.env.render-admin --import tsx db/migrate.ts
   ```

3. Use approved accounts from your deployment's data for production sign-in checks. For a disposable walkthrough database, put its administrator URL, app password, and the `DEMO_*` values from `env.example` in a separate `.env.demo` with `NODE_ENV=development`. Run the commands below and use that database for the [local timed demo](DEMO_SCRIPT.md). The fixture seed, fixed clock, terminal codes and payment simulator belong to the demo environment.

   ```sh
   node --env-file=.env.demo --import tsx db/migrate.ts
   node --env-file=.env.demo --import tsx db/seed-demo.ts
   ```

### Start the app and worker

Create a **Web Service** and a **Background Worker** from the same Git repository and commit. Select **Docker** for both and use the repository's `Dockerfile`. Keep the web startup command from the image. Set the worker's **Docker Command** to `node --import tsx src/worker.ts`. Set the web service's **Health Check Path** to `/healthz`. Deploy the services after the migration succeeds. [Docker on Render](https://render.com/docs/docker), [Health checks](https://render.com/docs/health-checks).

| Setting | Web service | Background worker |
| --- | --- | --- |
| `NODE_ENV` | `production` | `production` |
| `APP_ORIGIN` | The exact assigned HTTPS URL, such as `https://your-service.onrender.com`, with no trailing slash | The same web origin |
| `DATABASE_URL` | The internal database URL using `shop_app` and its URL-encoded password | The same app-role URL |
| `WORKER_MODE` | `external` | Leave unset |
| `PORT` | Use Render's assigned port | Leave unset |
| `TRUST_PROXY_HOPS` | `0` until the deployed ingress and its forwarded-header handling are verified | Leave unset |

Keep the administrator URL and all demo variables out of both services. Keep the signed payment integration secret unset until an authorized partner is configured. Render redirects public HTTP to HTTPS and terminates TLS. Serve the web app and API from the same origin. With `TRUST_PROXY_HOPS=0`, the production sign-in quota may be shared across clients behind the same proxy. [Web services and HTTPS](https://render.com/docs/web-services), [Environment variables](ENVIRONMENT_VARIABLES.md).

### Verify the deployed configuration

1. Open the HTTPS home page and `GET /healthz`. Expect a loaded web app and `200` with `{"status":"ok"}`. Confirm the background worker stays running without database or job errors. In staging, verify a due quote expires while the web service runs with `WORKER_MODE=external`.
2. In the browser's Network panel, sign in with an authorized account on the assigned HTTPS origin. The `sid` cookie must carry `Secure`, `HttpOnly`, and `SameSite=Strict`. Keep the cookie value private.
3. Send a cross-origin preflight. Expect `403` and no `Access-Control-Allow-Origin` header. Confirm sign-in still works on the configured origin.

   ```sh
   curl -sS -D - -o /dev/null -X OPTIONS "$APP_ORIGIN/api/v1/auth/login" \
     -H 'Origin: https://untrusted.example' -H 'Access-Control-Request-Method: POST'
   ```

4. In the production-mode integration test, verify startup rejects the demo clock and code flags, code-delivery endpoints return `503`, and demo delivery receives zero calls. The same test asserts the cookie flags and foreign-origin rejection. Use the hosted smoke steps after deploy. [Production-mode integration test](../test/security.test.ts).

After provisioning, disable external database access or keep a narrow administrator allowlist. Apply future migrations from the administrator shell before deploying the matching app and worker commit. Keep the database password stable across schema-only deployments so existing processes can reconnect.
