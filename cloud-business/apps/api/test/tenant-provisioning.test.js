import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import Fastify from "fastify";
import { registerTenantRoutes } from "../src/tenant.js";

const apps = [];
function makePool({ binding = true, existing = null, applicationCount = 0 } = {}) {
  const calls = [];
  const pool = {
    calls,
    async connect() {
      return {
        async query(sql, params = []) {
          calls.push({ sql, params });
          if (sql.startsWith("SELECT count(*)")) return { rows: [{ total: applicationCount }] };
          if (sql.includes("SELECT r.id, r.name")) return { rows: existing ? [existing] : [] };
          if (sql.includes("SELECT provider FROM tenant_provider_bindings")) return { rows: binding ? [{ provider: "coolify" }] : [] };
          if (sql.startsWith("INSERT INTO tenant_resources")) return {
            rows: [{ id: "11111111-1111-4111-8111-111111111111", name: "demo-app", kind: "application", status: "pending", provider: "coolify", created_at: "2026-12-06", updated_at: "2026-12-06" }]
          };
          if (sql.startsWith("INSERT INTO provisioning_jobs")) return { rows: [{ id: "job-123" }] };
          return { rows: [] };
        },
        release() {}
      };
    }
  };
  return pool;
}

const authenticate = async (request) => {
  request.organizationAuth = {
    subject: "user-alpha",
    organizationId: "org-alpha",
    scopes: new Set(["resource:read", "resource:create", "resource:manage"])
  };
};

async function createApp(pool, provisioningEnabled = true) {
  const app = Fastify();
  apps.push(app);
  await registerTenantRoutes(app, { pool, authenticateOrganization: authenticate, provisioningEnabled });
  await app.ready();
  return app;
}

const headers = { "idempotency-key": "request-key-00000001" };
const body = {
  name: "demo-app",
  kind: "application",
  gitRepository: "https://github.com/example/demo-app",
  gitBranch: "main",
  buildPack: "nixpacks",
  portsExposes: "3000"
};

afterEach(async () => Promise.all(apps.splice(0).map((app) => app.close())));

test("tenant application create is queued with an organization-bound idempotency key", async () => {
  const pool = makePool();
  const app = await createApp(pool);
  const response = await app.inject({ method: "POST", url: "/api/v1/tenant/resources", headers, payload: body });
  assert.equal(response.statusCode, 202);
  assert.equal(response.json().resource.id, "11111111-1111-4111-8111-111111111111");
  assert.equal(response.json().jobId, "job-123");
  const resourceInsert = pool.calls.find((entry) => entry.sql.startsWith("INSERT INTO tenant_resources"));
  assert.equal(resourceInsert.params[0], "org-alpha");
  assert.equal(resourceInsert.params[4], "user-alpha");
  const jobInsert = pool.calls.find((entry) => entry.sql.startsWith("INSERT INTO provisioning_jobs"));
  assert.equal(jobInsert.params[0], "org-alpha");
  assert.equal(jobInsert.params[2], headers["idempotency-key"]);
});

test("tenant cannot provision before an operator binds a Coolify project", async () => {
  const pool = makePool({ binding: false });
  const app = await createApp(pool);
  const response = await app.inject({ method: "POST", url: "/api/v1/tenant/resources", headers, payload: body });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.json(), { error: "tenant_provider_not_ready" });
  assert.equal(pool.calls.some((entry) => entry.sql.startsWith("INSERT INTO tenant_resources")), false);
});

test("provisioning remains disabled until explicitly enabled", async () => {
  const pool = makePool();
  const app = await createApp(pool, false);
  const response = await app.inject({ method: "POST", url: "/api/v1/tenant/resources", headers, payload: body });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), { error: "provisioning_not_enabled" });
  assert.equal(pool.calls.length, 0);
});

test("repository host allowlist rejects arbitrary hosts", async () => {
  const pool = makePool();
  const app = await createApp(pool);
  const response = await app.inject({
    method: "POST", url: "/api/v1/tenant/resources", headers,
    payload: { ...body, gitRepository: "https://attacker.example/evil/repo" }
  });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(response.json(), { error: "invalid_git_source" });
  assert.equal(pool.calls.length, 0);
});

test("repeated idempotency key returns the original tenant resource", async () => {
  const pool = makePool({
    existing: { id: "11111111-1111-4111-8111-111111111111", name: "demo-app", kind: "application", status: "provisioning", provider: "coolify", created_at: "2026-12-06", updated_at: "2026-12-06", job_id: "job-original" }
  });
  const app = await createApp(pool);
  const response = await app.inject({ method: "POST", url: "/api/v1/tenant/resources", headers, payload: body });
  assert.equal(response.statusCode, 202);
  assert.equal(response.json().idempotent, true);
  assert.equal(response.json().jobId, "job-original");
  assert.equal(pool.calls.some((entry) => entry.sql.startsWith("INSERT INTO tenant_resources")), false);
});

test("tenant application quota is enforced before creating a resource", async () => {
  const pool = makePool({ applicationCount: 3 });
  const app = await createApp(pool);
  const response = await app.inject({ method: "POST", url: "/api/v1/tenant/resources", headers, payload: body });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.json(), { error: "tenant_quota_exceeded", resourceKind: "application", limit: 3 });
  assert.equal(pool.calls.some((entry) => entry.sql.startsWith("INSERT INTO tenant_resources")), false);
});
