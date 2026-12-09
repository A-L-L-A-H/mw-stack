import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import Fastify from "fastify";
import { registerInternalApiAuth } from "../src/auth.js";

const apps = [];
async function createApp(token) {
  const app = Fastify();
  apps.push(app);
  registerInternalApiAuth(app, token);
  app.get("/health", async () => ({ status: "ok" }));
  app.get("/api/v1/private", async () => ({ data: "private" }));
  await app.ready();
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

test("health endpoint remains available without the service token", async () => {
  const app = await createApp("x".repeat(32));
  const response = await app.inject({ method: "GET", url: "/health" });
  assert.equal(response.statusCode, 200);
});

test("versioned API denies requests without an internal service token", async () => {
  const app = await createApp("x".repeat(32));
  const response = await app.inject({ method: "GET", url: "/api/v1/private" });
  assert.equal(response.statusCode, 401);
  assert.deepEqual(response.json(), { error: "internal_service_unauthorized" });
});

test("versioned API denies an incorrect internal service token", async () => {
  const app = await createApp("x".repeat(32));
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/private",
    headers: { "x-cloud-internal-token": "y".repeat(32) }
  });
  assert.equal(response.statusCode, 401);
});

test("versioned API accepts the configured internal service token", async () => {
  const token = "z".repeat(48);
  const app = await createApp(token);
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/private",
    headers: { "x-cloud-internal-token": token }
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { data: "private" });
});

test("an absent or weak server token fails closed", async () => {
  const app = await createApp("");
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/private",
    headers: { "x-cloud-internal-token": "anything" }
  });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), { error: "api_auth_not_configured" });
});
