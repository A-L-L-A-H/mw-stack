# Customer tenancy, provisioning, and authorization

## Implemented security boundary

- Logto Organizations are the customer tenant identity boundary.
- Console obtains organization access tokens for the Cloud Business API resource; it does not use an ID token as an API credential.
- Fastify verifies RS256/ES256 signatures using the configured Logto JWKS, exact issuer, audience, expiry, issued-at, and required organization_id.
- Tenant API derives the organization only from the verified token. A tenant ID in a path, query, or body is never trusted.
- resource:read, resource:create, and resource:manage are checked server-side.
- PostgreSQL tenant tables use FORCE ROW LEVEL SECURITY and transaction-local organization context.
- The API connects as cloud_api, a non-owner, non-superuser, non-BYPASSRLS role.
- The separate cloud-worker uses cloud_worker, a non-superuser role with BYPASSRLS, because it must process queued work across organizations. It is private on cloud-internal and has no public route.
- Tenant resources, provisioning jobs, audit events, Coolify bindings, and Bifrost customer bindings are persisted in PostgreSQL.
- Every resource create/action request uses an organization-bound idempotency key and creates its job and audit event in one transaction.

## Logto setup

1. Create a Logto API resource whose identifier exactly matches LOGTO_API_RESOURCE (default example: https://api.example.com).
2. Set LOGTO_ISSUER to the issuer returned by Logto discovery (default example: https://auth.example.com/oidc) and LOGTO_JWKS_URI to the matching JWKS URI.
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
   ~~~bash
   bash scripts/bind-tenant-provider.sh <organization-id> <coolify-project-uuid> <server-uuid> <environment-uuid>
   ~~~
5. Set PROVISIONING_ENABLED=true. The installer starts the isolated worker.
6. Customer application requests accept public HTTPS Git repositories on GIT_HOST_ALLOWLIST (default: GitHub, GitLab, Codeberg). Customer input cannot select a Coolify project, server, environment, or provider credential.
7. The worker supports create, start, stop, and restart. It retries transient upstream errors, recovers stale leases, and tags Coolify applications to prevent duplicate creation after a worker crash.
8. The worker reconciles upstream runtime state back into the tenant resource record.

Not yet supported: private repository credentials, build secrets, custom domains, delete operations, multiple application providers, or automated creation of per-tenant Coolify projects.

## Bifrost AI gateway provisioning

1. Configure provider API keys in Bifrost first.
2. Configure BIFROST_DEFAULT_PROVIDER_CONFIGS_JSON with explicit provider entries containing provider, allowed_models, and key_ids. Do not use allow_all_providers; an empty config intentionally denies all providers.
3. Default limits are USD 5/month per customer and per virtual key, 60 requests/minute, and 100,000 tokens/hour. Adjust these platform defaults in .env before enabling provisioning.
4. Bifrost management API and dashboard use Basic authentication with BIFROST_ADMIN_USERNAME / BIFROST_ADMIN_PASSWORD. They are never routed publicly.
5. Bifrost inference enforces virtual keys; admin Basic auth is disabled on inference, so customers only need their issued sk-bf-* key.
6. The worker creates one Bifrost customer per Logto organization and one virtual key per AI resource. The API stores the virtual key encrypted with AES-256-GCM; only organization members with resource:manage can reveal it.
7. Content logging is disabled by default.
8. Set AI_PROVISIONING_ENABLED=true to enable key creation. The worker verifies inference-key enforcement before processing AI jobs.
9. Configure DNS for AI_DOMAIN; only then set AI_PUBLIC_ENABLED=true. Traefik exposes only /v1/* at the public AI domain. Bifrost /api/*, dashboard, and admin endpoints remain private.

Keep BIFROST_ENCRYPTION_KEY and BIFROST_KEY_ENCRYPTION_KEY backed up with the database. Losing either prevents recovery of stored provider data or tenant virtual keys. Do not rotate them without a planned re-encryption migration.

## Tenant quotas

New organizations inherit defaults from DEFAULT_MAX_APPLICATIONS (3), DEFAULT_MAX_AI_GATEWAYS (2), and DEFAULT_AI_MONTHLY_BUDGET_USD (USD 5/month). Failed resources do not consume application/AI resource slots. Operators can override a tenant quota with:

~~~bash
bash scripts/set-tenant-quota.sh <organization-id> <max-applications> <max-ai-gateways> <monthly-ai-budget-usd>
~~~

The API enforces resource-count quotas inside the tenant transaction and uses advisory locks to avoid concurrent over-allocation. The worker reconciles changed monthly AI budgets to existing Bifrost customers and virtual keys every five minutes. The AI monthly ceiling is applied to the Bifrost customer and each virtual key. A private worker imports per-virtual-key cost, input/output tokens, and upstream-call counters from Prometheus in five-minute windows. It keeps a durable sync cursor, overlaps the last completed window, upserts deterministic event IDs to correct late samples, and can catch up to 14 days after downtime. The customer portal shows current-month AI spend, tokens, calls, and remaining Bifrost budget. Compute/storage metering and consolidated cross-provider invoicing are not implemented.

## Remaining production gates

- Verify the Logto API resource, issuer, JWKS, organization template, and role permissions in the live Logto instance.
- Verify each tenant has its own Coolify project/environment binding before enabling application provisioning.
- Configure explicit Bifrost provider key IDs and model allowlists before enabling AI provisioning.
- Test public DNS, Let's Encrypt issuance, Bifrost inference with a tenant virtual key, and denial of requests without a key.
- Extend RLS tests to cover all future tenant-owned tables and restore/upgrade tests.
- Add resource deletion only after explicit confirmation, authorization, audit, and provider reconciliation are implemented.
- Customer self-service beyond resource requests, consolidated usage metering, platform subscription billing/payment, quotas outside Bifrost budgets, and payment suspension are not implemented.

## Release gate

A green CI run proves code and database tests, not the live configuration of Logto, Coolify, Bifrost, DNS, SMTP, or the VPS. Keep public provisioning flags disabled until their provider configuration has been verified in an isolated runtime test. Do not merge or launch as production until the restore drill and external integration smoke tests pass.
