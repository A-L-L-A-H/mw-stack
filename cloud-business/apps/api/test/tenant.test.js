import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import Fastify from "fastify";
import { registerTenantRoutes } from "../src/tenant.js";

const apps = [];
const statements = [];
const fakePool = {
  async connect() {
    return {
      async query(sql, params = []) {
        statements.push({ sql, params });
        if (sql.startsWith("SELECT id, name")) {
          return { rows: [{ id: "r1", name: "alpha-resource", kind: "application", status: "ready", provider: "coolify", created_at: "2026-12-01", updated_at: "2026-12-01" }] };
        }
        return { rows: [] };
      },
      release() {}
    };
  }
};
const authenticateOrganization = async (request, reply) => {
  const token = request.headers.authorization;
  if (token !== "Bearer signed-org-alpha") return reply.code(401).send({ error: "invalid_organization_token" });
  request.organizationAuth = {
    subject: "user-alpha",
    organizationId: "org-alpha",
    scopes: new Set(["resource:read"])
  };
};

afterEach(async () => {
  statements.length = 0;
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

test("tenant resource query derives organization from verified token, not request input", async () => {
  const app = Fastify();
  apps.push(app);
  await registerTenantRoutes(app, { pool: fakePool, authenticateOrganization });
  await app.ready();
  const response = await app.inject({
    url: "/api/v1/tenant/resources?organizationId=org-attacker",
    headers: { authorization: "Bearer signed-org-alpha" }
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().organizationId, "org-alpha");
  assert.equal(response.json().resources[0].name, "alpha-resource");
  assert.deepEqual(statements[1].params, ["org-alpha"]);
  assert.deepEqual(statements[2].params, ["org-alpha"]);
});

test("tenant resources require resource:read scope", async () => {
  const app = Fastify();
  apps.push(app);
  const noRead = async (request) => {
    request.organizationAuth = { subject: "u", organizationId: "org-alpha", scopes: new Set() };
  };
  await registerTenantRoutes(app, { pool: fakePool, authenticateOrganization: noRead });
  await app.ready();
  const response = await app.inject({ url: "/api/v1/tenant/resources" });
  assert.equal(response.statusCode, 403);
});
