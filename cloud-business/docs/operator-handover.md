# Cloud Business operator handover

## Handover status

The code and CI work for the Compose-based Cloud Business bootstrap is prepared for an operator-controlled staging installation. It is not a production launch approval. The feature branch and draft PR are intentionally not merged or deployed.

- Repository: https://github.com/A-L-L-A-H/mw-stack
- Branch: `cloud-business/bootstrap`
- Pull request: https://github.com/A-L-L-A-H/mw-stack/pull/21
- Deployment root: `cloud-business/`
- CI must be green on the latest PR head before merge.

## What the code provides

- Logto OSS authentication with operator and organization-scoped customer views.
- Fastify JWT verification and organization permission checks.
- PostgreSQL tenant isolation using FORCE RLS, with separate API and worker database roles.
- Tenant resource/job/audit/usage/quota data and a durable provisioning queue.
- Coolify application create/start/stop/restart adapter and provider reconciliation.
- OmniRoute AI router integration: per-resource inference keys, model allowlists, rate limits, monthly USD budgets, encrypted credentials, and management API access kept private.
- AI usage aggregation from OmniRoute per-key analytics.
- Optional public AI ingress restricted to OmniRoute `/v1/*` through its internal API bridge; the dashboard remains loopback-only and rate-limit/cache state uses Valkey.
- Compose deployment, installer, doctor, backup, quota, and provider-binding scripts.

## Deliberately not included

- No VPS deployment, DNS changes, external provider setup, or live service smoke test has been performed.
- No automatic customer organization creation/invitations.
- No private Git repository credentials, build secrets, custom domains, safe resource deletion, or application-provider alternatives.
- No automatic upstream provider connection creation inside OmniRoute; operators add provider credentials in the private OmniRoute dashboard.
- No non-AI compute/storage usage billing, subscription plans, invoices, payment gateway, or payment suspension.
- No managed database/Valkey tenant provisioning, Garage tenant bucket/key provisioning, WAF/CDN, multi-node scheduling, HA, or automated disaster recovery.

## Stage 1 — prepare the host

1. Select a fresh VPS or a host with confirmed free ports and no conflicting proxy. Do not install over the existing MoonWitness root Compose/PaaS stack without a separate port, network, and proxy review.
2. Install Docker Engine with Compose v2, Git, OpenSSL, and curl.
3. Point DNS A/AAAA records for the future Console and Logto hostnames to the VPS. Do not enable the public AI hostname yet.
4. Confirm firewall exposure is limited to TCP 80/443 and SSH. Admin ports bind to loopback.
5. Make an encrypted off-host backup destination available before accepting customer data.

## Stage 2 — install with all provisioning flags disabled

```bash
git clone --branch cloud-business/bootstrap https://github.com/A-L-L-A-H/mw-stack.git
cd mw-stack/cloud-business
sudo bash install.sh
```

The installer generates local secrets and starts the baseline Compose services, including OmniRoute. Keep these flags false in `.env`:

```dotenv
PROVISIONING_ENABLED=false
AI_PROVISIONING_ENABLED=false
AI_PUBLIC_ENABLED=false
```

Do not publish or paste `.env`. Keep its mode 0600 and store an encrypted copy off-host.

## Stage 3 — configure Logto and Console

1. Set `CONSOLE_DOMAIN`, `LOGTO_DOMAIN`, `CONSOLE_BASE_URL`, `LOGTO_ENDPOINT`, and `ACME_EMAIL` to the actual hostnames and email.
2. Set `LOGTO_ISSUER`, `LOGTO_JWKS_URI`, and `LOGTO_API_RESOURCE` to the exact values for the Logto instance and API resource.
3. Recreate/restart Compose after the domain changes and verify Let's Encrypt certificates.
4. Open Logto Admin through SSH forwarding to port 3012. Complete first-run setup.
5. Create a Traditional web app with callback `https://<console-host>/callback` and post-logout URI `https://<console-host>/`. Set `LOGTO_APP_ID` and `LOGTO_APP_SECRET`.
6. Configure an SMTP connector and verify registration, email verification, password reset, login, callback, and logout.
7. Create the API resource matching `LOGTO_API_RESOURCE`. Add `resource:read`, `resource:create`, and `resource:manage`.
8. Create a global `cloud_admin` role for trusted platform operators only. Create organization roles with least privilege; never grant customer users the global operator role.

## Stage 4 — validate tenant isolation

1. Create two test organizations and users with different organization permissions.
2. Verify customer A cannot read customer B resources, jobs, quota, audit, usage, or credentials by changing IDs or request parameters.
3. Verify missing, expired, wrong-issuer, wrong-audience, invalid-signature, and insufficient-scope tokens are rejected.
4. Verify global host inventory is visible only to `cloud_admin`.
5. Keep provider provisioning disabled until these checks pass against the running stack.

## Stage 5 — enable Coolify applications (optional)

1. Create a separate Coolify project and production environment per organization.
2. Create a least-privilege token scoped to that tenant project/team. Set `COOLIFY_BASE_URL` and `COOLIFY_WRITE_API_TOKEN`; keep the read token separate.
3. Bind each organization to its own project, server, and environment:

```bash
bash scripts/bind-tenant-provider.sh <organization-id> <project-uuid> <server-uuid> <environment-uuid>
```

4. Review `GIT_HOST_ALLOWLIST`; only public HTTPS repositories on those hosts are accepted.
5. Test create, duplicate idempotency key, retry, worker restart/recovery, start, stop, restart, and provider reconciliation with a disposable application.
6. Only then set `PROVISIONING_ENABLED=true` and restart the worker.

## Stage 6 — configure OmniRoute and enable tenant AI (optional)

1. Open OmniRoute at `http://127.0.0.1:20129` through SSH port forwarding. Complete setup using the generated `OMNIROUTE_INITIAL_PASSWORD`.
2. Add upstream provider connections and credentials in the OmniRoute dashboard. Confirm that the intended model IDs appear in the model catalog.
3. Create a dedicated OmniRoute API key in the private API Manager dashboard and grant it only the `manage` scope. Set its value as `OMNIROUTE_MANAGEMENT_TOKEN` in the protected `.env`. Never pass this key to the browser or customer.
4. Set `OMNIROUTE_ALLOWED_MODELS_JSON` to a non-empty JSON array of exact model IDs, for example:

```dotenv
OMNIROUTE_ALLOWED_MODELS_JSON='["openai/gpt-4.1-mini","anthropic/claude-sonnet-4-5"]'
```

5. Keep OmniRoute `REQUIRE_API_KEY=true`. The worker checks that anonymous inference is rejected before it accepts AI provisioning jobs.
6. Test AI key create, model restriction, request rate limit, monthly USD budget, usage analytics, retry after worker interruption, and revocation with a disposable organization.
7. Only after those tests set `AI_PROVISIONING_ENABLED=true` and restart the worker.

## Stage 7 — expose inference only after key enforcement

1. Point `AI_DOMAIN` to the VPS and set `AI_PUBLIC_BASE_URL` to the HTTPS origin.
2. Confirm the Traefik router forwards only `/v1/*` to the internal OmniRoute API bridge (container port 20129); the dashboard (container port 20128) and `/api/*` management routes must remain private.
3. Verify unauthenticated inference is rejected and a valid tenant inference key works.
4. Only then set `AI_PUBLIC_ENABLED=true`.

## Operations and recovery

- Status: `sudo bash scripts/doctor.sh`
- Local backup: `sudo bash scripts/backup.sh`
- Tenant provider binding: `bash scripts/bind-tenant-provider.sh <org> <project> <server> <environment>`
- Tenant quota: `bash scripts/set-tenant-quota.sh <org> <max-apps> <max-ai-gateways> <monthly-ai-budget-usd>`
- Store backups encrypted off-host and test a full restore on a separate host before production.
- Do not rotate `OMNIROUTE_KEY_ENCRYPTION_KEY` without a tested re-encryption procedure.
- Keep Logto Admin, OmniRoute dashboard and management API, Grafana, Forgejo, Prometheus, Loki, and provider management interfaces private.

## Final handover checklist

- [ ] Owner has reviewed PR #21 and latest CI checks.
- [ ] Staging host, firewall, free ports, and DNS are confirmed.
- [ ] Encrypted off-host backup and restore test are complete.
- [ ] Logto OIDC, SMTP, API resource, and roles are verified.
- [ ] Two-tenant isolation tests pass on the running stack.
- [ ] Each Coolify organization binding and token scope is verified.
- [ ] OmniRoute provider connections, model allowlist, budgets, and inference-key enforcement are verified.
- [ ] Public AI inference route is tested with both invalid and valid keys.
- [ ] External security review and load test are complete.
- [ ] Only after all relevant gates pass: merge PR and enable the approved provisioning flags.

**Handover decision:** code/CI work can be handed to the operator for controlled staging setup. Production launch remains blocked on the host, DNS, SMTP, Logto, Coolify, OmniRoute provider configuration, tenant isolation smoke tests, and restore/security gates above.
