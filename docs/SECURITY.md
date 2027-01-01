# Security and release review

## Access boundaries

Each application route registers through a checked interface. Route registration fails without a declared session role or an explicit credential policy. Buyer and merchant mutations require the session's CSRF token. Operators use read and review routes and cannot take transactional actions even if an account also carries a transactional role.

| Non-role endpoint | Policy |
| --- | --- |
| `GET /healthz` | Public, database connectivity status only |
| `POST /api/v1/auth/login` | Public, Postgres email and peer lockout, plus a production peer quota |
| `POST /api/v1/auth/merchant-register` | Public, pending merchant onboarding, plus the shared production peer quota |
| `POST /agent/v1/tools/:tool` | Opaque token, active profile, tool scope, and persistent per-profile quota |
| `PATCH /api/v1/merchant/offers/stock` | Merchant public key, Ed25519 signature and bounded signed batch |
| `POST /api/v1/integrations/payment-events` | HMAC, time window, amount and approved payment checks |
| `POST /api/v1/integrations/refund-events` | HMAC, time window, order ownership and reserved refund allocation checks |
| `GET /return-photos/:id` | Expiring signed URL on a separate origin |

Buyer, merchant and company scopes use PostgreSQL RLS. The integration suite inspects every public tenant table and checks that the app role has neither superuser nor RLS bypass privileges. Price opening and cross-tenant operations use narrow database functions. Access to the database administrator account also gives access to stored quotations and tenant data. Protect the database network and administrative credentials.

## Production configuration

Set `NODE_ENV=production` and the exact HTTPS `APP_ORIGIN`. Run the app behind a TLS endpoint. Requests carrying an Origin header must match the configured origin. The API does not grant cross-origin CORS access. Session cookies are Secure, HttpOnly and SameSite=Strict. Production rejects the demo clock and demo code switches and disables simulator payment and demo code delivery. The production login and registration routes share 30 requests per peer per minute, with the existing email and peer login lockout also applied. A client cannot set its apparent peer by sending forwarding headers under the default configuration. Configure `TRUST_PROXY_HOPS` only if a trusted proxy fixes the forwarding headers and direct access is blocked.

The security test exercises cookie flags, origin rejection, the quota and reset, and rejection of demo settings. OWASP provides background on the cookie and CSRF controls. [Session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html), [CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

## Review results and fixes

- `node scripts/scan-secrets.mjs` scanned tracked and unignored files, reachable Git blobs, and reachable commit messages for recognizable token, credential URL, private-key and environment-file patterns. It reported zero findings in the reviewed tree and history. Matched values are omitted. Ignored local files and unreachable Git objects are outside this scan. Pattern-based scanning cannot verify the absence of arbitrary credentials.
- `npm audit` queried advisories for the full dependency tree and returned zero known vulnerabilities in the installed lockfile at verification time.
- The access review found implicit operator prefix protection and inline credential checks without a common declaration. The 147 registered app and private-media route entries now declare one of the eight explicit credential or public exceptions above, or a session role. The routing test verifies the exceptions and rejects an undeclared route.
- Agent search previously retained free-text query and delivery PIN in search-history records. New agent search history keeps structured non-contact filters and the ranking evidence. The agent activity log stores normalized tool names and hashed request identifiers and arguments. Current exposed tools are tested with synthetic phone, email and address fixtures in input and merchant data.
- The remaining operator and settlement limitations are recorded in [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md). Before a real pilot, arrange independent tenant-isolation review, configure live notification and payment adapters, and set a retention policy for historical search records. Historical search records may contain previously retained text or PINs.
