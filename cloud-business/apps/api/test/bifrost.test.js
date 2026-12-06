import assert from "node:assert/strict";
import { test } from "node:test";
import { createBifrostAdapter, parseProviderConfigs } from "../src/providers/bifrost.js";

const providerConfigs = [{ provider: "openai", allowed_models: ["gpt-4.1-mini"], key_ids: ["openai-default"] }];

test("Bifrost admin adapter enforces virtual-key authentication and creates a tenant customer", async () => {
  const calls = [];
  const adapter = createBifrostAdapter({
    baseUrl: "http://bifrost:8080",
    username: "cloud-admin",
    password: "admin-secret",
    providerConfigs,
    monthlyBudget: 5,
    fetchImpl: async (url, options) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
      if (url.endsWith("/api/config") && options.method === "PUT") return new Response("{}", { status: 200 });
      if (url.endsWith("/api/config") && options.method === "GET") return new Response(JSON.stringify({ client: { enforce_auth_on_inference: true } }), { status: 200 });
      if (url.endsWith("/api/governance/customers")) return new Response(JSON.stringify({ customers: [{ id: "customer-1", name: "cloud-business-org-alpha" }] }), { status: 200 });
      return new Response("{}", { status: 200 });
    }
  });
  await adapter.ensureInferenceAuth();
  const customerId = await adapter.ensureCustomer("org-alpha");
  assert.equal(customerId, "customer-1");
  assert.equal(calls[0].options.headers.Authorization, "Basic " + Buffer.from("cloud-admin:admin-secret").toString("base64"));
  assert.deepEqual(calls[0].body, { client_config: { enforce_auth_on_inference: true } });
});

test("Bifrost virtual key is scoped to the tenant customer with fixed platform budgets", async () => {
  const calls = [];
  const adapter = createBifrostAdapter({
    baseUrl: "http://bifrost:8080",
    username: "admin",
    password: "secret",
    providerConfigs,
    monthlyBudget: 7,
    requestLimit: 30,
    tokenLimit: 50000,
    fetchImpl: async (url, options) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
      if (url.includes("/api/governance/virtual-keys?")) return new Response(JSON.stringify({ virtual_keys: [] }), { status: 200 });
      if (url.endsWith("/api/governance/virtual-keys")) return new Response(JSON.stringify({ virtual_key: { id: "vk-1", value: "sk-bf-tenant-secret" } }), { status: 201 });
      return new Response("{}", { status: 200 });
    }
  });
  const result = await adapter.createVirtualKey({
    organizationId: "org-alpha",
    resourceId: "resource-1",
    customerId: "customer-1",
    name: "alpha-key"
  });
  assert.deepEqual(result, { externalId: "vk-1", key: "sk-bf-tenant-secret" });
  const create = calls.find((call) => call.url.endsWith("/api/governance/virtual-keys"));
  assert.equal(create.body.customer_id, "customer-1");
  assert.equal(create.body.disable_content_logging, true);
  assert.deepEqual(create.body.provider_configs, [{ ...providerConfigs[0], weight: 1 }]);
  assert.deepEqual(create.body.budgets, [{ max_limit: 7, reset_duration: "1M" }]);
  assert.equal(create.body.rate_limit.request_max_limit, 30);
  assert.equal(create.body.rate_limit.token_max_limit, 50000);
  assert.equal(create.body.metadata.cloud_business_org_id, "org-alpha");
  assert.equal(create.body.metadata.cloud_business_resource_id, "resource-1");
});

test("Bifrost provider configuration must be explicit and non-empty", () => {
  assert.throws(() => parseProviderConfigs("[]"), /at least one explicit provider configuration/);
  assert.throws(() => parseProviderConfigs("not-json"), /valid JSON/);
  assert.throws(() => parseProviderConfigs([{ provider: "openai" }]), /requires provider/);
});

test("Bifrost admin errors are sanitized and retry classification is explicit", async () => {
  const adapter = createBifrostAdapter({
    baseUrl: "http://bifrost:8080",
    username: "admin",
    password: "secret",
    providerConfigs,
    fetchImpl: async () => new Response(JSON.stringify({ error: "private detail" }), { status: 503 })
  });
  await assert.rejects(adapter.ensureInferenceAuth(), (error) => {
    assert.equal(error.code, "bifrost_http_503");
    assert.equal(error.retryable, true);
    assert.equal(error.message.includes("private detail"), false);
    return true;
  });
});

test("Bifrost tenant customer receives an aggregate monthly budget", async () => {
  const calls = [];
  const adapter = createBifrostAdapter({
    baseUrl: "http://bifrost:8080",
    username: "admin",
    password: "secret",
    providerConfigs,
    monthlyBudget: 9,
    fetchImpl: async (url, options) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
      if (options.method === "GET") return new Response(JSON.stringify({ governance: { customers: [] } }), { status: 200 });
      return new Response(JSON.stringify({ customer: { id: "customer-new" } }), { status: 201 });
    }
  });
  const id = await adapter.ensureCustomer("org-beta");
  assert.equal(id, "customer-new");
  const create = calls.find((call) => call.options.method === "POST");
  assert.equal(create.body.name, "cloud-business-org-beta");
  assert.deepEqual(create.body.budget, { max_limit: 9, reset_duration: "1M" });
});
