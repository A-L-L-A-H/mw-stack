# Production readiness

Cloud Business is a single-node Compose bootstrap with a tenant-aware control plane. It is not yet a public production cloud platform or an HA deployment.

## Implemented

- Logto OSS OIDC authentication with separate operator and customer views.
- Organization access-token verification in Fastify (JWKS signature, issuer, audience, expiry, organization claim, and scopes).
- PostgreSQL FORCE RLS for tenant resources, provisioning jobs, audit events, and provider bindings.
- Separate cloud_api and cloud_worker database roles. The worker is non-superuser but has BYPASSRLS; it runs as a separate private container.
- Durable, idempotent PostgreSQL provisioning queue with retry, stale-lease recovery, and audit events.
- Coolify application create/start/stop/restart adapter with provider-state reconciliation. Application provisioning is disabled by default and requires a separate project/environment per organization.
- Bifrost customer and virtual-key provisioning with provider/model allowlists, budgets, rate limits, encrypted credential storage, Basic-auth management endpoints, and mandatory virtual-key inference auth. AI provisioning and public inference ingress are disabled by default.
- Public AI router, when explicitly enabled, exposes only /v1/*; Bifrost dashboard and /api/* management endpoints remain private.
- Prometheus scrapes Bifrost metrics using Basic auth.
- General CI and Cloud Business CI validate API security, tenant database RLS, worker/provider behavior, Compose, shell scripts, and the Next.js production build.

## Operator setup before public exposure

- Configure real Console and Logto domains, DNS A/AAAA records, ACME email, Logto app ID/secret, and SMTP. Verify sign-up, email verification, sign-in, callback, logout, and password reset.
- Create the Logto API resource matching LOGTO_API_RESOURCE and assign resource:read, resource:create, and resource:manage to the intended organization roles.
- Create a Logto global cloud_admin role and assign it only to trusted platform operators.
- Configure Bifrost provider keys and BIFROST_DEFAULT_PROVIDER_CONFIGS_JSON with explicit provider, allowed_models, and key_ids. Keep allow_all_providers disabled.
- Keep BIFROST_ENCRYPTION_KEY and BIFROST_KEY_ENCRYPTION_KEY in protected backups. Do not rotate without re-encryption.
- For each customer, create a dedicated Coolify project/environment and register it with scripts/bind-tenant-provider.sh.
- Enable PROVISIONING_ENABLED only after Coolify permissions and per-tenant bindings are verified.
- Enable AI_PROVISIONING_ENABLED only after Bifrost admin auth, provider allowlists, and budgets are configured.
- Configure AI_DOMAIN DNS. Set AI_PUBLIC_ENABLED=true only after verifying that only /v1/* is routed and that requests without a virtual key are rejected.
- Keep Logto Admin, Bifrost Admin, Grafana, Forgejo, Prometheus, Loki, 9Router, FreeLLMAPI, and Woodpecker admin interfaces private. Only Console, Logto auth, and optionally the AI inference route should be public.
- Pin every image to a tested immutable digest before production.
- Configure firewall rules; expose only 80/443 and explicitly required service ports.
- Run scripts/backup.sh for local snapshots, then copy them to encrypted off-host storage. The script itself is not off-site backup.
- Test restore on a separate host, including Logto, PostgreSQL, Bifrost data, Garage volumes, Traefik certificates, and all encryption keys.
- Review each upstream license and provider terms before reselling any service.

## Not implemented

- Live runtime smoke tests against the user's DNS, SMTP, Logto tenant, Coolify instance, and Bifrost provider configuration.
- Automated creation of Coolify projects/environments per organization; the current binding command is operator-managed.
- Private Git repository credentials, application build secrets, custom domains, resource deletion, and multiple application providers.
- Bifrost provider credential onboarding and automatic provider/model catalog management.
- Consolidated usage metering across compute, storage, and AI; platform subscription plans, invoices, payment processing, and payment-based suspension.
- Managed PostgreSQL/Valkey tenant provisioning, object-storage bucket/key provisioning, DNS control plane (PowerDNS), WAF, and CDN.
- Garage is a single-node bootstrap; production S3 requires a multi-node topology, public endpoint, bucket/key provisioning, and off-host backups.
- Multi-node scheduling, replication, HA, worker failover, and disaster recovery automation.
- External security audit, load test, restore drill, and VPS runtime deployment.

## Release policy

A green CI run proves code and database tests, not external service configuration or runtime behavior. Keep provisioning flags disabled until each provider has passed an isolated end-to-end smoke test. Keep PR #21 draft until the runtime checks, restore drill, and security review pass.
