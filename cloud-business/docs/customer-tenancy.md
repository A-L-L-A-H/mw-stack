# Customer tenancy, provisioning, and authorization

## Implemented security boundary

- Logto Organizations are the customer tenant identity boundary.
- Console obtains organization access tokens for the Cloud Business API resource; it does not use an ID token as an API credential.
- Fastify verifies token signatures against Logto JWKS, exact issuer, audience, expiry, issued-at, and required organization claim.
- Tenant API derives the organization only from the verified token. A tenant ID in a path, query, or body is never trusted.
- resource:read, resource:create, and resource:manage are checked server-side.
- PostgreSQL tenant tables use FORCE ROW LEVEL SECURITY and transaction-local organization context.
- The API connects as cloud_api, a non-owner, non-superuser, non-BYPASSRLS role.
- The separate cloud-worker uses cloud_worker, a non-superuser role with BYPASSRLS, because it must process queued work across organizations. It is private on cloud-internal and has no public route.
- Tenant resources, provisioning jobs, audit events, provider bindings, quotas, and usage events are persisted in PostgreSQL.
- Every resource create/action request uses an organization-bound idempotency key and creates its job and audit event in one transaction.

## Logto setup

1. Create a Logto API resource whose identifier exactly matches LOGTO_API_RESOURCE.
2. Set LOGTO_ISSUER to the issuer returned by Logto discovery and LOGTO_JWKS_URI to the matching JWKS URI.
3. Add API permissions resource:read, resource:create, and resource:manage.
4. Create organization roles:
   - owner: all organization resource permissions.
   - admin: resource create/read/manage.
   - member: resource read only.
   - billing: reserved for future billing permissions.
5. Assign only the intended organization permissions to each role. Never grant global cloud_admin to customers.
6. Configure verified email registration and organization invitation policies before onboarding.

## Coolify application provisioning

1. Create one dedicated Coolify project and production environment per customer organization; never reuse a shared project across tenants.
2. Create a Coolify API token limited to the target team and the minimum required read, write, and deploy permissions. Do not grant root, delete, or read:sensitive.
3. Set COOLIFY_BASE_URL and COOLIFY_WRITE_API_TOKEN in the protected .env. The write token is passed only to cloud-worker, never to the API or Console.
4. Register the tenant mapping:
   ```bash
   bash scripts/bind-tenant-provider.sh <organization-id> <coolify-project-uuid> <server-uuid> <environment-uuid>
   ```
5. Set PROVISIONING_ENABLED=true. The installer starts the isolated worker.
6. Customer application requests accept public HTTPS Git repositories on GIT_HOST_ALLOWLIST (default: GitHub, GitLab, Codeberg). Customer input cannot select a Coolify project, server, environment, or provider credential.
7. The worker supports create, start, stop, and restart. It retries transient upstream errors, recovers stale leases, and tags Coolify applications to prevent duplicate creation after a worker crash.
8. The worker reconciles upstream runtime state back into the tenant resource record.

Not yet supported: private repository credentials, build secrets, custom domains, delete operations, multiple application providers, or automated creation of per-tenant Coolify projects.

## OmniRoute AI gateway provisioning

OmniRoute is the only AI router in this stack.

1. Start OmniRoute from Compose. Its dashboard is available only through the loopback binding (default host port 20129); do not publish the dashboard or management API through Traefik.
2. Open the dashboard over SSH port forwarding and complete first-run setup using OMNIROUTE_INITIAL_PASSWORD.
3. Add provider connections and credentials inside OmniRoute. Provider credentials remain in OmniRoute's persistent data volume; they are not copied into Cloud Business.
4. Create a dedicated OmniRoute API key in the private API Manager dashboard and grant it only the `manage` scope. Store that key as OMNIROUTE_MANAGEMENT_TOKEN in the protected .env. This credential is used only by cloud-worker for key management and usage administration; never put it in the Console or customer browser.
5. Set OMNIROUTE_ALLOWED_MODELS_JSON to an explicit, non-empty JSON array of exact model IDs that customers may use. Do not use an empty allowlist or wildcard.
6. The worker creates one OmniRoute inference API key per AI resource, then applies the exact model allowlist, a per-key request limit, no-log policy, and a monthly USD budget through OmniRoute's management API. The API key is encrypted at rest with AES-256-GCM using OMNIROUTE_KEY_ENCRYPTION_KEY.
7. OmniRoute's REQUIRE_API_KEY=true setting is mandatory. Before processing AI jobs, the worker checks that unauthenticated inference requests are rejected.
8. Only organization members with resource:manage can reveal their own encrypted inference key. The customer receives the public base URL ending in /v1 and their own inference key.
9. AI usage is polled per key ID from OmniRoute's management analytics API and upserted into tenant_usage_events. The customer portal shows current-month spend, requests, and token counts.
10. Enable AI_PROVISIONING_ENABLED=true only after the management token, explicit model allowlist, and encryption key are configured. Configure DNS for AI_DOMAIN and set AI_PUBLIC_ENABLED=true only after the public router has been verified to expose /v1/* only.

OmniRoute's dashboard and /api/* management endpoints remain private. The dashboard is loopback-bound; the separate API bridge listens only on the internal Docker network and is the Traefik target for the public /v1/* route. OmniRoute uses the existing Valkey service through its Redis-compatible REDIS_URL, so the stack does not add a second Redis database. Keep OMNIROUTE_INITIAL_PASSWORD, OMNIROUTE_WS_BRIDGE_SECRET, OMNIROUTE_MANAGEMENT_TOKEN, and OMNIROUTE_KEY_ENCRYPTION_KEY in protected backups. Do not rotate the encryption key without a tested re-encryption procedure.

## Tenant quotas

New organizations inherit defaults from DEFAULT_MAX_APPLICATIONS (3), DEFAULT_MAX_AI_GATEWAYS (2), and DEFAULT_AI_MONTHLY_BUDGET_USD (USD 5/month). Failed resources do not consume application/AI resource slots. Operators can override a tenant quota with:

```bash
bash scripts/set-tenant-quota.sh <organization-id> <max-applications> <max-ai-gateways> <monthly-ai-budget-usd>
```

The API enforces resource-count quotas inside the tenant transaction and uses advisory locks to avoid concurrent over-allocation. The worker reconciles changed monthly AI budgets to existing OmniRoute API keys every five minutes. OmniRoute enforces the monthly USD budget on each inference key; request-rate limits and allowed-model restrictions are applied to that same key. The worker imports per-key cost, input/output tokens, and request counts from OmniRoute's analytics API, then upserts one deterministic monthly usage record per key. Compute/storage metering and consolidated cross-provider invoicing are not implemented.

## Remaining production gates

- Verify the Logto API resource, issuer, JWKS, organization template, and role permissions in the live Logto instance.
- Verify each tenant has its own Coolify project/environment binding before enabling application provisioning.
- Configure provider connections in OmniRoute and verify every model in OMNIROUTE_ALLOWED_MODELS_JSON is actually available.
- Test OmniRoute key creation, model restriction, rate limiting, monthly budget enforcement, usage analytics, and key revocation against a disposable tenant.
- Test public DNS, Let's Encrypt issuance, OmniRoute inference with a tenant key, and denial of requests without a key.
- Extend RLS tests to cover all future tenant-owned tables and restore/upgrade tests.
- Add resource deletion only after explicit confirmation, authorization, audit, and provider reconciliation are implemented.
- Customer self-service beyond resource requests, consolidated usage metering, platform subscription billing/payment, quotas outside AI budgets, and payment suspension are not implemented.

## Release gate

A green CI run proves code and database tests, not the live configuration of Logto, Coolify, OmniRoute, DNS, SMTP, or the VPS. Keep public provisioning flags disabled until their provider configuration has been verified in an isolated runtime test. Do not merge or launch as production until the restore drill and external integration smoke tests pass.
