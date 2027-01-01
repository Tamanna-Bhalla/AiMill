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
