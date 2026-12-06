import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import Fastify from "fastify";
import { encryptSecret } from "../src/secrets.js";
import { registerTenantRoutes } from "../src/tenant.js";

const apps = [];
const orgId = "org-alpha";
const resourceId = "11111111-1111-4111-8111-111111111111";
const encryptionKey = "a".repeat(64);

function makePool({ resource, aiCount = 0, usage = null } = {}) {
  const calls = [];
  return {
    calls,
    async connect() {
      return {
        async query(sql, params = []) {
          calls.push({ sql, params });
          if (sql.startsWith("SELECT count(*)")) return { rows: [{ total: aiCount }] };
          if (sql.startsWith("SELECT COALESCE(sum(quantity)")) return { rows: [usage || { upstream_requests: "8", cost_usd: "1.25", input_tokens: "1000", output_tokens: "500", total_tokens: "1500" }] };
          if (sql.includes("SELECT r.id, r.name")) return { rows: [] };
          if (sql.startsWith("SELECT id, kind, status, configuration")) return { rows: resource ? [resource] : [] };
          if (sql.startsWith("INSERT INTO tenant_resources")) return {
            rows: [{ id: resourceId, name: "tenant-ai", kind: "ai_gateway", status: "pending", provider: "omniroute", created_at: "2026-12-06", updated_at: "2026-12-06" }]
          };
          if (sql.startsWith("INSERT INTO provisioning_jobs")) return { rows: [{ id: "job-ai-1" }] };
          return { rows: [] };
        },
        release() {}
      };
    }
  };
}

async function createApp(pool, aiProvisioningEnabled = true, scopes = ["resource:read", "resource:create", "resource:manage"], aiPublicEnabled = true) {
  const app = Fastify();
  apps.push(app);
  const authenticateOrganization = async (request) => {
    request.organizationAuth = { subject: "user-alpha", organizationId: orgId, scopes: new Set(scopes) };
  };
  await registerTenantRoutes(app, {
    pool, authenticateOrganization, aiProvisioningEnabled, aiPublicEnabled,
    omniRoutePublicBaseUrl: "https://ai.example.com/v1"
  });
  await app.ready();
  return app;
}

afterEach(async () => Promise.all(apps.splice(0).map((app) => app.close())));

test("AI gateway resource requests are tenant-scoped and queued", async () => {
  const pool = makePool();
  const app = await createApp(pool);
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/tenant/ai-keys",
    headers: { "idempotency-key": "ai-key-request-0001" },
    payload: { name: "tenant-ai" }
  });
  assert.equal(response.statusCode, 202);
  assert.equal(response.json().resource.kind, "ai_gateway");
  assert.equal(response.json().jobId, "job-ai-1");
  const insert = pool.calls.find((call) => call.sql.startsWith("INSERT INTO tenant_resources"));
  assert.equal(insert.params[0], orgId);
  assert.equal(insert.params[2], "user-alpha");
});

test("AI gateway provisioning remains disabled until configured", async () => {
  const pool = makePool();
  const app = await createApp(pool, false);
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/tenant/ai-keys",
    headers: { "idempotency-key": "ai-key-request-0002" },
    payload: { name: "tenant-ai" }
  });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), { error: "ai_provisioning_not_enabled" });
  assert.equal(pool.calls.length, 0);
});

test("tenant owner can retrieve only its encrypted OmniRoute credential", async () => {
  process.env.OMNIROUTE_KEY_ENCRYPTION_KEY = encryptionKey;
  const encrypted = encryptSecret("sk-tenant-secret", encryptionKey);
  const pool = makePool({
    resource: {
      id: resourceId,
      kind: "ai_gateway",
      status: "ready",
      configuration: { credential: encrypted }
    }
  });
  const app = await createApp(pool);
  const response = await app.inject({ url: "/api/v1/tenant/resources/" + resourceId + "/credential" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().key, "sk-tenant-secret");
  assert.equal(response.json().baseUrl, "https://ai.example.com/v1");
  assert.equal(response.headers["cache-control"], "no-store");
  const query = pool.calls.find((call) => call.sql.startsWith("SELECT id, kind"));
  assert.deepEqual(query.params, [resourceId, orgId]);
});

test("credential retrieval requires resource management permission", async () => {
  const pool = makePool();
  const app = await createApp(pool, true, ["resource:read"]);
  const response = await app.inject({ url: "/api/v1/tenant/resources/" + resourceId + "/credential" });
  assert.equal(response.statusCode, 403);
});

test("AI credential is withheld until the public inference route is enabled", async () => {
  process.env.OMNIROUTE_KEY_ENCRYPTION_KEY = encryptionKey;
  const pool = makePool({
    resource: {
      id: resourceId,
      kind: "ai_gateway",
      status: "ready",
      configuration: { credential: encryptSecret("sk-tenant-secret", encryptionKey) }
    }
  });
  const app = await createApp(pool, true, ["resource:read", "resource:manage"], false);
  const response = await app.inject({ url: "/api/v1/tenant/resources/" + resourceId + "/credential" });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), { error: "ai_public_endpoint_not_enabled" });
  assert.equal(pool.calls.length, 0);
});

test("tenant AI gateway quota is enforced before creating a OmniRoute key", async () => {
  const pool = makePool({ aiCount: 2 });
  const app = await createApp(pool);
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/tenant/ai-keys",
    headers: { "idempotency-key": "ai-key-request-0003" },
    payload: { name: "tenant-ai" }
  });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.json(), { error: "tenant_quota_exceeded", resourceKind: "ai_gateway", limit: 2 });
  assert.equal(pool.calls.some((call) => call.sql.startsWith("INSERT INTO tenant_resources")), false);
});

test("tenant usage summary returns only the current organization AI metrics", async () => {
  const pool = makePool({
    usage: { upstream_requests: "8", cost_usd: "1.25", input_tokens: "1000", output_tokens: "500", total_tokens: "1500" }
  });
  const app = await createApp(pool);
  const response = await app.inject({ url: "/api/v1/tenant/usage" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().upstreamRequests, 8);
  assert.equal(response.json().inputTokens, 1000);
  assert.equal(response.json().outputTokens, 500);
  assert.equal(response.json().totalTokens, 1500);
  assert.equal(response.json().costUsd, 1.25);
  assert.equal(response.json().budgetUsd, 5);
  assert.equal(response.json().remainingUsd, 3.75);
  const query = pool.calls.find((call) => call.sql.startsWith("SELECT COALESCE(sum(quantity)"));
  assert.deepEqual(query.params, [orgId]);
});
