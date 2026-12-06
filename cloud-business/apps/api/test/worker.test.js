import assert from "node:assert/strict";
import { test } from "node:test";
import { processNextJob, reconcileBifrostBudgets, reconcileBifrostUsage, reconcileProviderResources } from "../src/worker.js";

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

test("worker provisions Bifrost AI keys and stores only encrypted credential material", async () => {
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
        configuration: {}, resource_provider: "bifrost", coolify_binding_provider: null
      }] };
      if (sql.startsWith("SELECT bifrost_customer_id")) return { rows: [] };
      return { rows: [] };
    }
  };
  let customerOrg;
  let keyArgs;
  const bifrostAdapter = {
    async ensureCustomer(orgId) { customerOrg = orgId; return "bifrost-customer-1"; },
    async createVirtualKey(args) { keyArgs = args; return { externalId: "vk-1", key: "sk-bf-super-secret" }; }
  };
  const processed = await processNextJob({
    pool, bifrostAdapter, secretKey: "a".repeat(64), maxAttempts: 5
  });
  assert.equal(processed, true);
  assert.equal(customerOrg, "org-alpha");
  assert.equal(keyArgs.customerId, "bifrost-customer-1");
  assert.equal(keyArgs.resourceId, "resource-ai");
  const update = calls.find((call) => call.sql.startsWith("UPDATE tenant_resources SET provider"));
  assert.equal(update.params[0], "bifrost");
  assert.equal(update.params[1], "vk-1");
  assert.equal(update.params[2], "ready");
  assert.equal(update.params[4].includes("sk-bf-super-secret"), false);
  assert.equal(update.params[4].includes("ciphertext"), true);
});

test("worker meters Bifrost cost, tokens and upstream calls per tenant virtual key", async () => {
  const now = 1800000000000;
  const windowEnd = Math.floor(now / 300000) * 300 - 300;
  const queries = [];
  const inserts = [];
  const pool = {
    async query(sql, params = []) {
      if (sql.startsWith("SELECT last_window_end")) return { rows: [] };
      if (sql.startsWith("SELECT id, organization_id, external_id")) {
        return { rows: [{ id: "resource-ai", organization_id: "org-alpha", external_id: "vk-1" }] };
      }
      if (sql.startsWith("INSERT INTO tenant_usage_events")) {
        inserts.push({ sql, params });
        return { rowCount: 1, rows: [] };
      }
      if (sql.startsWith("INSERT INTO tenant_usage_sync_state")) return { rowCount: 1, rows: [] };
      throw new Error("unexpected query: " + sql);
    }
  };
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    const query = parsed.searchParams.get("query");
    queries.push(query);
    let value = "0";
    if (query.includes("bifrost_cost_total")) value = "0.25";
    else if (query.includes("bifrost_input_tokens_total")) value = "120";
    else if (query.includes("bifrost_output_tokens_total")) value = "80";
    else if (query.includes("bifrost_upstream_requests_total")) value = "2";
    return new Response(JSON.stringify({
      status: "success",
      data: { result: [{
        metric: { customer_id: "customer-1", virtual_key_id: "vk-1" },
        values: [[String(windowEnd), value]]
      }] }
    }), { status: 200 });
  };
  const inserted = await reconcileBifrostUsage({ pool, prometheusBaseUrl: "http://prometheus:9090", fetchImpl, now });
  assert.equal(inserted, 1);
  assert.equal(queries.length, 4);
  assert.equal(inserts.length, 1);
  const params = inserts[0].params;
  assert.equal(params[0], "org-alpha");
  assert.equal(params[1], "resource-ai");
  assert.equal(params[2], "customer-1:vk-1:" + windowEnd);
  assert.equal(params[3], 2);
  assert.equal(params[4], 0.25);
  const metadata = JSON.parse(params[6]);
  assert.equal(metadata.inputTokens, 120);
  assert.equal(metadata.outputTokens, 80);
  assert.equal(metadata.totalTokens, 200);
  assert.equal(metadata.upstreamRequests, 2);
  assert.equal(JSON.stringify(metadata).includes("prompt"), false);
});

test("worker skips Bifrost usage for keys not owned by Cloud Business tenants", async () => {
  const now = 1800000000000;
  const pool = {
    async query(sql) {
      if (sql.startsWith("SELECT last_window_end")) return { rows: [] };
      if (sql.startsWith("SELECT id, organization_id, external_id")) return { rows: [] };
      if (sql.startsWith("INSERT INTO tenant_usage_sync_state")) return { rowCount: 1, rows: [] };
      throw new Error("usage should not be inserted for an unknown key");
    }
  };
  const fetchImpl = async (url) => {
    const query = new URL(url).searchParams.get("query");
    const value = query.includes("bifrost_cost_total") ? "1" : "0";
    return new Response(JSON.stringify({
      status: "success",
      data: { result: [{ metric: { customer_id: "manual", virtual_key_id: "manual-key" }, values: [["1799999700", value]] }] }
    }), { status: 200 });
  };
  const inserted = await reconcileBifrostUsage({ pool, prometheusBaseUrl: "http://prometheus:9090", fetchImpl, now });
  assert.equal(inserted, 0);
});

test("worker applies per-tenant AI budget overrides to Bifrost customers and keys", async () => {
  const calls = [];
  const pool = {
    async query(sql) {
      if (sql.startsWith("SELECT b.organization_id")) return {
        rows: [{ organization_id: "org-alpha", bifrost_customer_id: "customer-1", budget_usd: "12.5" }]
      };
      if (sql.startsWith("SELECT r.external_id")) return {
        rows: [{ external_id: "vk-1", budget_usd: "12.5" }]
      };
      throw new Error("unexpected query: " + sql);
    }
  };
  const adapter = {
    async setCustomerBudget(id, budget) { calls.push(["customer", id, budget]); },
    async setVirtualKeyBudget(id, budget) { calls.push(["key", id, budget]); }
  };
  const updated = await reconcileBifrostBudgets({ pool, adapter, defaultBudget: 5 });
  assert.equal(updated, 2);
  assert.deepEqual(calls, [["customer", "customer-1", 12.5], ["key", "vk-1", 12.5]]);
});
