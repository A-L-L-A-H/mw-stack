import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerIntegrationRoutes } from "../src/integrations.js";

test("integration registry reports unconfigured optional integrations", async () => {
  const previous = {
    coolifyUrl: process.env.COOLIFY_BASE_URL,
    coolifyToken: process.env.COOLIFY_API_TOKEN,
    bifrostUrl: process.env.BIFROST_BASE_URL
  };
  delete process.env.COOLIFY_BASE_URL;
  delete process.env.COOLIFY_API_TOKEN;
  delete process.env.BIFROST_BASE_URL;
  const app = Fastify();
  await registerIntegrationRoutes(app);
  const response = await app.inject({ method: "GET", url: "/api/v1/integrations" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.integrations.find((item) => item.id === "coolify").configured, false);
  assert.equal(body.integrations.find((item) => item.id === "bifrost").configured, false);
  await app.close();
  if (previous.coolifyUrl === undefined) delete process.env.COOLIFY_BASE_URL; else process.env.COOLIFY_BASE_URL = previous.coolifyUrl;
  if (previous.coolifyToken === undefined) delete process.env.COOLIFY_API_TOKEN; else process.env.COOLIFY_API_TOKEN = previous.coolifyToken;
  if (previous.bifrostUrl === undefined) delete process.env.BIFROST_BASE_URL; else process.env.BIFROST_BASE_URL = previous.bifrostUrl;
});

test("Coolify adapter fails closed when credentials are missing", async () => {
  const previousUrl = process.env.COOLIFY_BASE_URL;
  const previousToken = process.env.COOLIFY_API_TOKEN;
  delete process.env.COOLIFY_BASE_URL;
  delete process.env.COOLIFY_API_TOKEN;
  const app = Fastify();
  await registerIntegrationRoutes(app);
  const response = await app.inject({ method: "GET", url: "/api/v1/integrations/coolify" });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().status, "not-configured");
  await app.close();
  if (previousUrl !== undefined) process.env.COOLIFY_BASE_URL = previousUrl;
  if (previousToken !== undefined) process.env.COOLIFY_API_TOKEN = previousToken;
});
