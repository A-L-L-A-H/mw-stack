# Cloud Business Stack

Composable-first infrastructure bundle built from existing upstream open-source services.

This directory is isolated from the existing MoonWitness PaaS profiles in the repository root. It does not replace `mw-cp`, reimplement an AI router, or add Cloudflare Tunnel.

## Principles

- Upstream engines only; no reimplementation of databases, gateways, storage, DNS, CI, or proxies.
- Docker Compose is the initial deployment substrate.
- Admin interfaces bind to loopback by default. Traefik routes the Console and Logto sign-in endpoint through HTTPS/Let's Encrypt; an optional OmniRoute router exposes only /v1 inference after explicit enablement.
- Logto OSS is the bundled OIDC identity provider; the Console uses the official Logto Next.js SDK. No custom identity server.
- One operational owner per resource.
- The default installer starts the baseline and the selected AI/storage profiles; CI remains opt-in.

## Included baseline

| Service | Role | Default |
|---|---|---|
| Next.js Console + Fastify API | Customer/operator control plane, organization JWT authorization, tenant resources and durable provisioning API | Core |
| Traefik + restricted Docker socket proxy | Edge reverse proxy | Core |
| PostgreSQL | Control-plane metadata foundation + isolated Logto database | Core |
| Logto OSS | Email/password identity, OIDC and user sessions | Core |
| Valkey | Cache/job-queue foundation | Core |
| OmniRoute | Self-hosted AI router with private management API and per-tenant inference keys | Core |
| Forgejo | Git forge | Core |
| Prometheus + Grafana + Loki | Observability | Core |
| 9Router | Coding-agent router | Core install |
| FreeLLMAPI | Free-tier/provider aggregator | Core install |
| Woodpecker | CI server + agent | `ci` profile; requires GitHub OAuth |

Logto is the identity provider for this stack. The installer creates a dedicated `logto` database and PostgreSQL role on the existing PostgreSQL instance, so no extra database container is added. The Console login is wired to Logto OIDC; the initial admin setup, email connector, sign-in policy and OIDC application credentials must be configured once through Logto Admin Console. Keep admin interfaces loopback-only. Coolify is deliberately not installed on this same node by default: its installer manages its own proxy and can conflict with a separately-owned Traefik on ports 80/443. Install Coolify on a dedicated application worker, or make it the ingress owner on a node without this Traefik instance.

## Quick install

Requirements: fresh Linux VPS, Docker Engine, Docker Compose v2, and OpenSSL. Ports 80/443 must be free; do not install beside the existing mw-stack Caddy ingress on the same host.

```bash
git clone --branch cloud-business/bootstrap https://github.com/A-L-L-A-H/mw-stack.git
cd mw-stack/cloud-business
sudo bash install.sh
```

The installer generates secrets, checks port conflicts, starts PostgreSQL, creates the isolated Logto database and tenant API/worker roles, applies versioned tenant migrations, validates Compose, builds the Next.js/Fastify control plane, and starts the baseline plus AI and single-node storage profiles. Provisioning workers remain disabled unless explicitly enabled. It never prints secret values.

## Included services and optional CI

The installer starts Logto, OmniRoute, 9Router, FreeLLMAPI, Garage, Forgejo, PostgreSQL, Valkey, Traefik, Prometheus, Grafana, and Loki. 9Router and FreeLLMAPI are admin-only tools, not tenant-facing gateways.

Woodpecker is intentionally opt-in. Configure GitHub OAuth and a public HTTPS callback in `.env`, then run:

```bash
docker compose --profile ci up -d
```

Read the generated 9Router initial password and Garage S3 credentials from the protected `.env` file; do not paste them into chat or commit them. Use `sudo bash scripts/doctor.sh` for diagnostics and `sudo bash scripts/backup.sh` for a local backup. The backup directory contains secrets and must be copied to encrypted off-host storage.

## Identity setup (required before public exposure)

1. Open Logto Admin Console through SSH forwarding: `ssh -L 3012:127.0.0.1:3012 user@your-server`, then visit `http://127.0.0.1:3012`. Complete the one-time first administrator setup.
2. Configure an Email connector under **Connectors → Email and SMS connectors**. Use an SMTP provider you control and test delivery. Logto OSS does not include Logto Cloud's built-in email delivery.
3. Under **Sign-in & account → Sign-up and sign-in**, enable email address registration, mandatory email verification, password creation, email/password sign-in, and email verification for password reset.
4. Create a **Traditional web** application for Cloud Business. Set the redirect URI to the exact value of `CONSOLE_BASE_URL` followed by `/callback`, and the post sign-out URI to the exact `CONSOLE_BASE_URL` with a trailing `/`.
5. Copy its app ID and app secret into `.env` as `LOGTO_APP_ID` and `LOGTO_APP_SECRET`. Keep `LOGTO_COOKIE_SECRET` generated by the installer (at least 32 characters).
6. Set `CONSOLE_DOMAIN`, `LOGTO_DOMAIN`, `ACME_EMAIL`, `CONSOLE_BASE_URL`, and `LOGTO_ENDPOINT` to your real domains and HTTPS URLs. Point both DNS records to this VPS; Traefik obtains certificates automatically. Keep `LOGTO_ADMIN_ENDPOINT` private and access it through SSH/VPN.

The Console refuses to show host inventory until the user authenticates through Logto and has the global `cloud_admin` role. Assign that role only to trusted platform operators. Customer accounts use Logto organization access tokens; Fastify verifies their signature, issuer, audience, organization claim, and scopes, while PostgreSQL FORCE RLS isolates tenant data. Application provisioning and OmniRoute AI inference-key provisioning are available behind explicit operator feature flags. A separate worker performs Coolify lifecycle actions, AI key creation, and runtime reconciliation. Each AI resource receives its own OmniRoute inference key, explicit model allowlist, per-key request limit, monthly USD budget, and AES-256-GCM encrypted storage. Per-key cost, token, and request usage is imported from OmniRoute management analytics and shown in the customer portal. Email verification and password reset depend on a working SMTP connector.

## Tenant and provider provisioning

The customer portal supports tenant-scoped application requests and OmniRoute AI inference keys. Provisioning is disabled by default.

1. In Logto, create an API resource matching `LOGTO_API_RESOURCE`; add `resource:read`, `resource:create`, and `resource:manage` permissions and assign them to organization roles.
2. For each customer, create a dedicated Coolify project, server/environment mapping, and a least-privilege API token. Register it with:
   ```bash
   bash scripts/bind-tenant-provider.sh <organization-id> <project-uuid> <server-uuid> <environment-uuid>
   ```
3. Set `PROVISIONING_ENABLED=true` to enable application requests.
4. Configure upstream provider connections in the private OmniRoute dashboard. Create a dedicated management API key with the `manage` scope and set `OMNIROUTE_MANAGEMENT_TOKEN`. Set `OMNIROUTE_ALLOWED_MODELS_JSON` to an explicit, non-empty list of exact model IDs. The default per-key budget is USD 5/month and the default request limit is 60 requests/minute.
5. Set `AI_PROVISIONING_ENABLED=true` to enable tenant AI keys. The worker verifies OmniRoute API-key enforcement, creates a per-resource key, applies model/rate/budget policy, and stores the issued key encrypted.
6. Configure DNS for `AI_DOMAIN`; only after verifying inference-key enforcement should you set `AI_PUBLIC_ENABLED=true`. The public router exposes only `/v1/*`; OmniRoute dashboard and `/api/*` management routes remain private.

Default tenant quotas are 3 applications, 2 AI gateway resources, and USD 5/month AI budget. Operators can override them with `bash scripts/set-tenant-quota.sh <organization-id> <max-apps> <max-ai-keys> <monthly-ai-budget-usd>`. The `cloud_worker` database role has BYPASSRLS but is non-superuser and exists only for the isolated worker. Do not grant its credentials to the API or Console. See [customer-tenancy.md](docs/customer-tenancy.md) for the complete security and provider setup.

## Admin access

All admin ports bind to loopback. Use SSH forwarding from your workstation:

```bash
ssh -L 3005:127.0.0.1:3005 -L 3012:127.0.0.1:3012 -L 3011:127.0.0.1:3011 -L 4400:127.0.0.1:4400 -L 3000:127.0.0.1:3000 -L 3001:127.0.0.1:3001 -L 8081:127.0.0.1:8081 -L 20128:127.0.0.1:20128 -L 3002:127.0.0.1:3002 -L 9090:127.0.0.1:9090 -L 3100:127.0.0.1:3100 -L 3900:127.0.0.1:3900 -L 3903:127.0.0.1:3903 user@your-server
```

## Operations

```bash
sudo bash scripts/doctor.sh
sudo bash scripts/backup.sh
```

The backup utility creates a local PostgreSQL dump and archives active persistent volumes. It is not an off-site backup service.

## Control-plane and tenant boundary

The Next.js Console and Fastify API provide the customer/operator control plane. Logto organization access tokens are verified against the configured JWKS, issuer, audience, expiry, organization claim, and required scopes. PostgreSQL FORCE RLS isolates customer resources, provisioning jobs, audit events, provider bindings, quotas, and usage events. The API connects with the restricted `cloud_api` role; a separate private worker uses the non-superuser `cloud_worker` role for cross-tenant jobs.

Application requests are executed by the Coolify adapter using an operator-managed project/environment binding per organization. AI gateway requests create OmniRoute inference API keys with explicit model allowlists, per-key request limits, and monthly USD budgets. Keys are encrypted at rest and can only be revealed by authorized organization members. AI cost, token, and request usage is imported from OmniRoute management analytics. The worker reconciles provider state and retries recoverable jobs.

The optional public AI route exposes only OmniRoute `/v1/*`; it is disabled by default. OmniRoute dashboard and `/api/*` management endpoints, Logto Admin, and other operator interfaces remain private. The Docker socket proxy is restricted to read-only inventory and is not used to provision workloads. All workload changes go through the owning provider API.

This is a single-node Compose control plane, not yet a generally available managed cloud, global CDN, multi-region platform, or HA cluster. Self-service tenant creation, private Git credentials, build secrets, custom domains, resource deletion, non-AI usage metering, subscription billing, payment processing, and multi-node scheduling are not implemented.

Before public production exposure, configure DNS, TLS routing, Logto email connector and OIDC client, provider credentials and tenant bindings, firewall rules, off-host backups, alerting, pinned image digests, rate limits/bot protection, and tested restores. See [production-readiness.md](docs/production-readiness.md) and the [operator handover checklist](docs/operator-handover.md).

## Licensing

This orchestration bundle is MIT-licensed. Each upstream service retains its own license and terms. See [catalog/services.yaml](catalog/services.yaml); verify current licenses before commercial distribution.
