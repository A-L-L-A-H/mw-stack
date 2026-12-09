import assert from "node:assert/strict";
import { test } from "node:test";
import { createCoolifyAdapter } from "../src/providers/coolify.js";

test("Coolify create adapter uses only the tenant's bound project and server", async () => {
  let call;
  const adapter = createCoolifyAdapter({
    baseUrl: "https://coolify.example.com/",
    token: "test-token",
    fetchImpl: async (url, options) => {
      call = { url, options, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ uuid: "app-123", deployment_uuid: "dep-123" }), { status: 201 });
    }
  });
  const result = await adapter.createPublicApplication({
    coolify_project_uuid: "project-tenant-a",
    coolify_server_uuid: "server-worker-a",
    coolify_environment_uuid: "environment-prod"
  }, {
    name: "tenant-a-app",
    gitRepository: "https://github.com/example/app",
    gitBranch: "main",
    buildPack: "nixpacks"
  });
  assert.equal(result.externalId, "app-123");
  assert.equal(call.url, "https://coolify.example.com/api/v1/applications/public");
  assert.equal(call.options.method, "POST");
  assert.equal(call.options.headers.Authorization, "Bearer test-token");
  assert.equal(call.body.project_uuid, "project-tenant-a");
  assert.equal(call.body.server_uuid, "server-worker-a");
  assert.equal(call.body.environment_uuid, "environment-prod");
  assert.equal(call.body.is_auto_deploy_enabled, false);
  assert.equal(call.body.instant_deploy, true);
});

test("Coolify lifecycle adapter only permits start, stop, and restart", async () => {
  let url;
  const adapter = createCoolifyAdapter({
    baseUrl: "https://coolify.example.com",
    token: "test-token",
    fetchImpl: async (target) => {
      url = target;
      return new Response(JSON.stringify({ message: "queued" }), { status: 200 });
    }
  });
  await adapter.action("app-123", "stop");
  assert.equal(url, "https://coolify.example.com/api/v1/applications/app-123/stop");
  await assert.rejects(adapter.action("app-123", "delete"), /Unsupported Coolify lifecycle operation/);
});

test("Coolify network failures are marked retryable without leaking credentials", async () => {
  const adapter = createCoolifyAdapter({
    baseUrl: "https://coolify.example.com",
    token: "never-log-this",
    fetchImpl: async () => { throw new Error("socket reset"); }
  });
  await assert.rejects(adapter.action("app-123", "restart"), (error) => {
    assert.equal(error.code, "coolify_network_error");
    assert.equal(error.retryable, true);
    assert.equal(error.message.includes("never-log-this"), false);
    return true;
  });
});

test("Coolify validation errors are permanent and sanitized", async () => {
  const adapter = createCoolifyAdapter({
    baseUrl: "https://coolify.example.com",
    token: "test-token",
    fetchImpl: async () => new Response(JSON.stringify({ message: "sensitive upstream details" }), { status: 422 })
  });
  await assert.rejects(adapter.action("app-123", "start"), (error) => {
    assert.equal(error.code, "coolify_http_422");
    assert.equal(error.retryable, false);
    assert.equal(error.message.includes("sensitive upstream details"), false);
    return true;
  });
});

test("Coolify adapter reads the provider's application runtime state", async () => {
  let url;
  const adapter = createCoolifyAdapter({
    baseUrl: "https://coolify.example.com",
    token: "test-token",
    fetchImpl: async (target) => {
      url = target;
      return new Response(JSON.stringify({ uuid: "app-123", status: "running:healthy" }), { status: 200 });
    }
  });
  const application = await adapter.getApplication("app-123");
  assert.equal(url, "https://coolify.example.com/api/v1/applications/app-123");
  assert.equal(application.status, "running:healthy");
});
