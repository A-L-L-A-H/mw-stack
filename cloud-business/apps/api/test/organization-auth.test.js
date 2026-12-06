import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import Fastify from "fastify";
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, jwtVerify } from "jose";
import { createOrganizationAuthenticator, requireOrganizationPermission } from "../src/auth.js";

const apps = [];
const issuer = "https://auth.example.com/oidc";
const audience = "https://api.example.com";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), alg: "RS256", use: "sig" };
const localJwks = createLocalJWKSet({ keys: [jwk] });
const authenticate = createOrganizationAuthenticator({
  issuer, audience,
  verifyToken: (token) => jwtVerify(token, localJwks, {
    issuer, audience, algorithms: ["RS256"], requiredClaims: ["sub", "iat", "exp"]
  })
});

async function token(overrides = {}, signingKey = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    organization_id: "org-alpha",
    scope: "resource:read resource:create",
    ...overrides
  }).setProtectedHeader({ alg: "RS256" })
    .setIssuer(overrides.iss || issuer)
    .setAudience(overrides.aud || audience)
    .setSubject(overrides.sub || "user-1")
    .setIssuedAt(overrides.iat ?? now)
    .setExpirationTime(overrides.exp ?? now + 300)
    .sign(signingKey);
}

async function createApp() {
  const app = Fastify();
  apps.push(app);
  app.get("/tenant", { preHandler: [authenticate] }, async (request) => ({
    organizationId: request.organizationAuth.organizationId,
    subject: request.organizationAuth.subject
  }));
  app.get("/tenant/write", {
    preHandler: [authenticate, requireOrganizationPermission("resource:create")]
  }, async () => ({ ok: true }));
  await app.ready();
  return app;
}

afterEach(async () => Promise.all(apps.splice(0).map((app) => app.close())));

test("organization token is cryptographically verified and yields its tenant context", async () => {
  const app = await createApp();
  const response = await app.inject({ url: "/tenant", headers: { authorization: `Bearer ${await token()}` } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { organizationId: "org-alpha", subject: "user-1" });
});

test("missing organization token is rejected", async () => {
  const app = await createApp();
  const response = await app.inject({ url: "/tenant" });
  assert.equal(response.statusCode, 401);
});

test("wrong issuer is rejected", async () => {
  const app = await createApp();
  const response = await app.inject({ url: "/tenant", headers: { authorization: `Bearer ${await token({ iss: "https://attacker.invalid/oidc" })}` } });
  assert.equal(response.statusCode, 401);
});

test("wrong audience is rejected", async () => {
  const app = await createApp();
  const response = await app.inject({ url: "/tenant", headers: { authorization: `Bearer ${await token({ aud: "https://other.example.com" })}` } });
  assert.equal(response.statusCode, 401);
});

test("expired token is rejected", async () => {
  const app = await createApp();
  const now = Math.floor(Date.now() / 1000);
  const response = await app.inject({ url: "/tenant", headers: { authorization: `Bearer ${await token({ iat: now - 120, exp: now - 60 })}` } });
  assert.equal(response.statusCode, 401);
});

test("token signed by an untrusted key is rejected", async () => {
  const app = await createApp();
  const attacker = await generateKeyPair("RS256");
  const response = await app.inject({ url: "/tenant", headers: { authorization: `Bearer ${await token({}, attacker.privateKey)}` } });
  assert.equal(response.statusCode, 401);
});

test("token without organization context is rejected", async () => {
  const app = await createApp();
  const response = await app.inject({ url: "/tenant", headers: { authorization: `Bearer ${await token({ organization_id: undefined })}` } });
  assert.equal(response.statusCode, 403);
});

test("missing organization permission is denied", async () => {
  const app = await createApp();
  const response = await app.inject({ url: "/tenant/write", headers: { authorization: `Bearer ${await token({ scope: "resource:read" })}` } });
  assert.equal(response.statusCode, 403);
});
