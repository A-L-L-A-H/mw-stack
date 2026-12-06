import assert from "node:assert/strict";
import { test } from "node:test";
import { createOmniRouteAdapter, parseAllowedModels } from "../src/providers/omniroute.js";

const models = ["openai/gpt-4.1-mini", "anthropic/claude-sonnet-4-5"];

test("OmniRoute requires an explicit, unique model allowlist", () => {
  assert.deepEqual(parseAllowedModels(JSON.stringify(models)), models);
  assert.throws(() => parseAllowedModels("[]"), /non-empty explicit model allowlist/);
  assert.throws(() => parseAllowedModels("not-json"), /valid JSON/);
  assert.throws(() => parseAllowedModels(["gpt-4.1", "gpt-4.1"]), /duplicate/);
  assert.throws(() => parseAllowedModels([123]), /non-empty strings/);
});

test("OmniRoute refuses provisioning unless inference API-key auth is enforced", async () => {
  let requestedUrl;
  const adapter = createOmniRouteAdapter({
    baseUrl: "http://omniroute:20128",
    inferenceBaseUrl: "http://omniroute:20129",
    managementToken: "oma_live_management",
    allowedModels: models,
    fetchImpl: async (url) => {
      requestedUrl = url;
      return new Response("{}", { status: 200 });
    }
  });
  await assert.rejects(adapter.ensureInferenceAuth(), /omniroute_inference_auth_not_enforced/);
  assert.equal(requestedUrl, "http://omniroute:20129/v1/models");
});

test("OmniRoute creates a least-privilege key, model allowlist, rate limit, and monthly USD budget", async () => {
  const calls = [];
  const adapter = createOmniRouteAdapter({
    baseUrl: "http://omniroute:20128/",
    managementToken: "oma_live_management",
    allowedModels: models,
    requestLimit: 45,
    monthlyBudget: 5,
    fetchImpl: async (url, options) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
      if (url.endsWith("/api/keys")) {
        if (options.method === "GET") return new Response(JSON.stringify({ keys: [] }), { status: 200 });
        return new Response(JSON.stringify({ id: "key-1", key: "sk-tenant-secret" }), { status: 201 });
      }
      if (url.endsWith("/api/keys/key-1")) return new Response(JSON.stringify({ message: "updated" }), { status: 200 });
      if (url.endsWith("/api/usage/budget")) return new Response(JSON.stringify({ success: true }), { status: 200 });
      return new Response("{}", { status: 404 });
    }
  });
  const result = await adapter.createVirtualKey({
    organizationId: "org-alpha",
    resourceId: "resource-1",
    name: "customer-key",
    budgetUsd: 7
  });
  assert.deepEqual(result, {
    externalId: "key-1",
    key: "sk-tenant-secret",
    allowedModels: models
  });
  const create = calls.find((call) => call.url.endsWith("/api/keys") && call.options.method === "POST");
  assert.equal(create.options.headers.Authorization, "Bearer oma_live_management");
  assert.deepEqual(create.body, {
    name: "cloud-business-org-alpha-resource-1",
    noLog: true,
    scopes: []
  });
  const update = calls.find((call) => call.url.endsWith("/api/keys/key-1"));
  assert.deepEqual(update.body, {
    name: "cloud-business-org-alpha-resource-1",
    allowedModels: models,
    rateLimits: [{ limit: 45, window: 60 }],
    noLog: true,
    isActive: true,
    scopes: []
  });
  const budget = calls.find((call) => call.url.endsWith("/api/usage/budget"));
  assert.deepEqual(budget.body, {
    apiKeyId: "key-1",
    monthlyLimitUsd: 7,
    warningThreshold: 0.8,
    resetInterval: "monthly",
    resetTime: "00:00"
  });
});

test("OmniRoute cleans up orphaned keys before retrying a crashed provisioning job", async () => {
  const calls = [];
  const adapter = createOmniRouteAdapter({
    baseUrl: "http://omniroute:20128",
    managementToken: "oma_live_management",
    allowedModels: models,
    fetchImpl: async (url, options) => {
      calls.push({ url, method: options.method, body: options.body ? JSON.parse(options.body) : null });
      if (url.endsWith("/api/keys") && options.method === "GET") {
        return new Response(JSON.stringify({ keys: [{ id: "orphan", name: "cloud-business-org-alpha-resource-1" }] }), { status: 200 });
      }
      if (url.endsWith("/api/keys/orphan") && options.method === "DELETE") return new Response("{}", { status: 200 });
      if (url.endsWith("/api/keys") && options.method === "POST") return new Response(JSON.stringify({ id: "new-key", key: "sk-new-secret" }), { status: 201 });
      if (url.endsWith("/api/keys/new-key") && options.method === "PATCH") return new Response("{}", { status: 200 });
      if (url.endsWith("/api/usage/budget") && options.method === "POST") return new Response("{}", { status: 200 });
      return new Response("{}", { status: 200 });
    }
  });
  const result = await adapter.createVirtualKey({ organizationId: "org-alpha", resourceId: "resource-1" });
  assert.equal(result.externalId, "new-key");
  assert.ok(calls.findIndex((call) => call.url.endsWith("/api/keys/orphan")) < calls.findIndex((call) => call.url.endsWith("/api/keys") && call.method === "POST"));
});

test("OmniRoute removes a newly created key if policy or budget configuration fails", async () => {
  const deleted = [];
  const adapter = createOmniRouteAdapter({
    baseUrl: "http://omniroute:20128",
    managementToken: "oma_live_management",
    allowedModels: models,
    fetchImpl: async (url, options) => {
      if (url.endsWith("/api/keys") && options.method === "GET") return new Response(JSON.stringify({ keys: [] }), { status: 200 });
      if (url.endsWith("/api/keys") && options.method === "POST") return new Response(JSON.stringify({ id: "key-1", key: "sk-secret" }), { status: 201 });
      if (url.endsWith("/api/keys/key-1") && options.method === "PATCH") return new Response("{}", { status: 200 });
      if (url.endsWith("/api/usage/budget")) return new Response("{}", { status: 503 });
      if (url.endsWith("/api/keys/key-1") && options.method === "DELETE") { deleted.push("key-1"); return new Response("{}", { status: 200 }); }
      return new Response("{}", { status: 200 });
    }
  });
  await assert.rejects(adapter.createVirtualKey({ organizationId: "org-alpha", resourceId: "resource-1" }), /omniroute_http_503/);
  assert.deepEqual(deleted, ["key-1"]);
});

test("OmniRoute usage is read by exact API-key ID and normalized", async () => {
  let requested;
  const adapter = createOmniRouteAdapter({
    baseUrl: "http://omniroute:20128",
    managementToken: "oma_live_management",
    allowedModels: models,
    fetchImpl: async (url) => {
      requested = url;
      return new Response(JSON.stringify({ summary: {
        totalRequests: 12, promptTokens: 100, completionTokens: 50, totalTokens: 150, totalCost: 0.42
      } }), { status: 200 });
    }
  });
  const usage = await adapter.getUsage("key-1", "2026-12-01T00:00:00.000Z");
  assert.deepEqual(usage, {
    requests: 12, inputTokens: 100, outputTokens: 50, totalTokens: 150,
    costUsd: 0.42, firstRequest: null, lastRequest: null
  });
  const url = new URL(requested);
  assert.equal(url.pathname, "/api/usage/analytics");
  assert.equal(url.searchParams.get("apiKeyIds"), "key-1");
  assert.equal(url.searchParams.get("startDate"), "2026-12-01T00:00:00.000Z");
});
