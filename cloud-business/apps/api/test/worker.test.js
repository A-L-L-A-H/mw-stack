import assert from "node:assert/strict";
import { test } from "node:test";
import { processNextJob, reconcileOmniRouteBudgets, reconcileOmniRouteUsage, reconcileProviderResources } from "../src/worker.js";

function makePool(job, context) {
  const calls = [];
  return {
    calls,
    async connect() {
      return {
        async query(sql) {
          calls.push({ sql, params: [] });
          if (sql.includes("RETURNING j.*")) return { rows: job ? [job] : [] };
          return { rows: [] };
        },
        release() {}
      };
    },
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.startsWith("SELECT r.id")) return { rows: context ? [context] : [] };
      return { rows: [] };
    }
  };
}

const job = {
  id: "job-1",
  resource_id: "resource-1",
  organization_id: "org-alpha",
  operation: "create",
  attempts: 1,
  payload: { name: "demo", gitRepository: "https://github.com/example/demo", gitBranch: "main", buildPack: "nixpacks" }
};
const context = {
  id: "resource-1",
  name: "demo",
  kind: "application",
  external_id: null,
  configuration: {},
  resource_provider: "coolify",
  coolify_binding_provider: "coolify",
  coolify_project_uuid: "project-alpha",
  coolify_server_uuid: "server-alpha",
  coolify_environment_uuid: "environment-alpha"
};

test("worker claims a job and persists the Coolify resource reference", async () => {
  const pool = makePool(job, context);
  let adapterInput;
  const adapter = {
    async createPublicApplication(binding, input) {
      adapterInput = { binding, input };
      return { externalId: "coolify-app-1" };
    },
    async action() { throw new Error("not expected"); }
  };
  const processed = await processNextJob({ pool, adapter, maxAttempts: 5 });
  assert.equal(processed, true);
  assert.equal(adapterInput.binding.coolify_project_uuid, "project-alpha");
  assert.equal(adapterInput.input.idempotencyTag, "cloud-business-resource-1");
  assert.equal(pool.calls.some((call) => call.sql.startsWith("UPDATE tenant_resources SET provider") && call.params[1] === "coolify-app-1"), true);
  assert.equal(pool.calls.some((call) => call.sql.includes("status = 'succeeded'")), true);
});

test("worker does not call providers when the queue is empty", async () => {
  const pool = makePool(null, null);
  const adapter = {
    async createPublicApplication() { throw new Error("must not run"); },
    async action() { throw new Error("must not run"); }
  };
  assert.equal(await processNextJob({ pool, adapter }), false);
});

test("worker schedules retryable upstream failures without marking resource failed", async () => {
  const pool = makePool(job, context);
  const adapter = {
    async createPublicApplication() {
      const error = new Error("upstream timeout");
      error.code = "coolify_timeout";
      error.retryable = true;
      throw error;
    },
    async action() {}
  };
  await processNextJob({ pool, adapter, maxAttempts: 5 });
  const retry = pool.calls.find((call) => call.sql.includes("available_at = CASE"));
  assert.equal(retry.params[0], "queued");
  assert.equal(retry.params[1], "coolify_timeout");
  assert.equal(pool.calls.some((call) => call.sql.includes("SET status = 'failed'")), false);
});

test("worker permanently fails jobs after max attempts", async () => {
  const pool = makePool({ ...job, attempts: 5 }, context);
  const adapter = {
    async createPublicApplication() {
      const error = new Error("invalid upstream request");
      error.code = "coolify_http_422";
      error.retryable = false;
      throw error;
    },
    async action() {}
  };
  await processNextJob({ pool, adapter, maxAttempts: 5 });
  const failure = pool.calls.find((call) => call.sql.includes("available_at = CASE"));
  assert.equal(failure.params[0], "failed");
  assert.equal(pool.calls.some((call) => call.sql.includes("SET status = 'failed'")), true);
});

test("worker reconciles upstream running state into tenant resource state", async () => {
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.startsWith("SELECT id, organization_id")) {
        return { rows: [{ id: "resource-1", organization_id: "org-alpha", external_id: "app-123", status: "provisioning", provider_status: null }] };
      }
      return { rows: [] };
    }
  };
  const adapter = { async getApplication() { return { status: "running:healthy" }; } };
  const changed = await reconcileProviderResources({ pool, adapter });
  assert.equal(changed, 1);
  const update = calls.find((call) => call.sql.startsWith("UPDATE tenant_resources"));
  assert.equal(update.params[0], "ready");
  assert.equal(update.params[1], "running:healthy");
});

test("worker preserves last known state when provider status lookup fails", async () => {
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.startsWith("SELECT id, organization_id")) {
        return { rows: [{ id: "resource-1", organization_id: "org-alpha", external_id: "app-123", status: "provisioning", provider_status: null }] };
      }
      return { rows: [] };
    }
  };
  const adapter = { async getApplication() { throw Object.assign(new Error("offline"), { code: "coolify_network_error" }); } };
  const changed = await reconcileProviderResources({ pool, adapter });
  assert.equal(changed, 0);
  assert.equal(calls.some((call) => call.sql.startsWith("UPDATE tenant_resources")), false);
});

test("worker provisions an OmniRoute inference key and stores only encrypted credential material", async () => {
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql) {
          calls.push({ sql, params: [] });
          if (sql.includes("RETURNING j.*")) return { rows: [{
            id: "job-ai", resource_id: "resource-ai", organization_id: "org-alpha",
            operation: "create", attempts: 1, payload: { name: "tenant-ai" }
          }] };
          return { rows: [] };
        },
        release() {}
      };
    },
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.startsWith("SELECT r.id")) return { rows: [{
        id: "resource-ai", name: "tenant-ai", kind: "ai_gateway", external_id: null,
        configuration: {}, resource_provider: "omniroute", max_monthly_ai_usd: "7"
      }] };
      return { rows: [] };
    }
  };
  let keyArgs;
  const omniRouteAdapter = {
    async createVirtualKey(args) {
      keyArgs = args;
      return { externalId: "omni-key-1", key: "sk-tenant-super-secret", allowedModels: ["openai/gpt-4.1-mini"] };
    }
  };
  const processed = await processNextJob({
    pool, omniRouteAdapter, secretKey: "a".repeat(64), maxAttempts: 5
  });
  assert.equal(processed, true);
  assert.equal(keyArgs.organizationId, "org-alpha");
  assert.equal(keyArgs.resourceId, "resource-ai");
  assert.equal(keyArgs.budgetUsd, 7);
  const update = calls.find((call) => call.sql.startsWith("UPDATE tenant_resources SET provider"));
  assert.equal(update.params[0], "omniroute");
  assert.equal(update.params[1], "omni-key-1");
  assert.equal(update.params[2], "ready");
  assert.equal(update.params[4].includes("sk-tenant-super-secret"), false);
  assert.equal(update.params[4].includes("ciphertext"), true);
  assert.deepEqual(JSON.parse(update.params[4]).allowedModels, ["openai/gpt-4.1-mini"]);
});

test("worker imports per-key OmniRoute cost, tokens, and request counts", async () => {
  const poolCalls = [];
  const pool = {
    async query(sql, params = []) {
      poolCalls.push({ sql, params });
      if (sql.startsWith("SELECT id, organization_id, external_id")) {
        return { rows: [{ id: "resource-ai", organization_id: "org-alpha", external_id: "omni-key-1" }] };
      }
      if (sql.startsWith("INSERT INTO tenant_usage_events")) return { rowCount: 1, rows: [] };
      if (sql.startsWith("INSERT INTO tenant_usage_sync_state")) return { rowCount: 1, rows: [] };
      throw new Error("unexpected query: " + sql);
    }
  };
  let usageArgs;
  const adapter = {
    async getUsage(...args) {
      usageArgs = args;
      return {
        requests: 12, inputTokens: 120, outputTokens: 80, totalTokens: 200,
        costUsd: 0.25, firstRequest: "2026-12-01T00:00:00.000Z", lastRequest: "2026-12-06T00:00:00.000Z"
      };
    }
  };
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const synced = await reconcileOmniRouteUsage({ pool, adapter, now });
  assert.equal(synced, 1);
  assert.equal(usageArgs[0], "omni-key-1");
  assert.equal(usageArgs[1], "2026-12-01T00:00:00.000Z");
  const insert = poolCalls.find((call) => call.sql.startsWith("INSERT INTO tenant_usage_events"));
  assert.equal(insert.params[0], "org-alpha");
  assert.equal(insert.params[1], "resource-ai");
  assert.equal(insert.params[2], "omni-key-1:2026-12");
  assert.equal(insert.params[3], 12);
  assert.equal(insert.params[4], 0.25);
  const metadata = JSON.parse(insert.params[5]);
  assert.equal(metadata.inputTokens, 120);
  assert.equal(metadata.outputTokens, 80);
  assert.equal(metadata.totalTokens, 200);
  assert.equal(metadata.upstreamRequests, 12);
});

test("worker reconciles tenant monthly budget to each OmniRoute API key", async () => {
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      if (sql.startsWith("SELECT r.external_id")) return {
        rows: [{ external_id: "omni-key-1", budget_usd: "12.5" }]
      };
      throw new Error("unexpected query: " + sql);
    }
  };
  const adapter = {
    async setKeyBudget(id, budget) { calls.push([id, budget]); }
  };
  const updated = await reconcileOmniRouteBudgets({ pool, adapter, defaultBudget: 5 });
  assert.equal(updated, 1);
  assert.deepEqual(calls, [["omni-key-1", 12.5]]);
});
