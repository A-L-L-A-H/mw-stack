import Fastify from "fastify";
import pg from "pg";
import { readFile } from "node:fs/promises";
import { registerIntegrationRoutes } from "./integrations.js";
import { createOrganizationAuthenticator, registerInternalApiAuth } from "./auth.js";
import { registerTenantRoutes } from "./tenant.js";

const app = Fastify({ logger: true, trustProxy: false });
const port = Number(process.env.PORT || 4400);
const host = process.env.HOST || "0.0.0.0";
const dockerApi = (process.env.DOCKER_API_URL || "http://socket-proxy:2375").replace(/\/$/, "");
const catalogPath = process.env.CATALOG_PATH || new URL("../catalog.json", import.meta.url);

registerInternalApiAuth(app, process.env.CLOUD_API_INTERNAL_TOKEN || "");

const databaseUrl = process.env.DATABASE_URL;
const logtoIssuer = process.env.LOGTO_ISSUER;
const logtoAudience = process.env.LOGTO_API_RESOURCE;
const tenantPool = databaseUrl ? new pg.Pool({ connectionString: databaseUrl, max: 10, idleTimeoutMillis: 30000 }) : null;
if (tenantPool && logtoIssuer && logtoAudience && process.env.LOGTO_JWKS_URI) {
  const authenticateOrganization = createOrganizationAuthenticator({ issuer: logtoIssuer, audience: logtoAudience, jwksUri: process.env.LOGTO_JWKS_URI });
  await registerTenantRoutes(app, { pool: tenantPool, authenticateOrganization, provisioningEnabled: process.env.PROVISIONING_ENABLED === "true", aiProvisioningEnabled: process.env.AI_PROVISIONING_ENABLED === "true", aiPublicEnabled: process.env.AI_PUBLIC_ENABLED === "true", omniRoutePublicBaseUrl: (process.env.AI_PUBLIC_BASE_URL || "https://ai.example.com").replace(/\\/$/, "") + "/v1" });
} else {
  for (const path of ["/api/v1/tenant/context", "/api/v1/tenant/resources"]) {
    app.get(path, async (_request, reply) => {
      reply.code(503);
      return { error: "tenant_api_not_configured" };
    });
  }
}
app.addHook("onClose", async () => { await tenantPool?.end(); });

async function loadCatalog() {
  const raw = await readFile(catalogPath, "utf8");
  const parsed = JSON.parse(raw);
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.services)) {
    throw new Error("Unsupported service catalog schema");
  }
  return parsed.services;
}

async function loadContainers() {
  const response = await fetch(`${dockerApi}/containers/json?all=1`, {
    signal: AbortSignal.timeout(2500)
  });
  if (!response.ok) throw new Error(`Docker API returned HTTP ${response.status}`);
  const containers = await response.json();
  return containers.map((container) => ({
    id: container.Id,
    image: container.Image,
    state: container.State,
    status: container.Status,
    names: container.Names || [],
    service: container.Labels?.["com.docker.compose.service"] || null,
    project: container.Labels?.["com.docker.compose.project"] || null
  }));
}

app.get("/health", async () => ({ status: "ok", service: "cloud-business-api" }));

await registerIntegrationRoutes(app);

app.get("/api/v1/catalog", async (_request, reply) => {
  try {
    return { services: await loadCatalog() };
  } catch (error) {
    reply.code(500);
    return { error: "catalog_unavailable", message: error.message };
  }
});

app.get("/api/v1/services", async (_request, reply) => {
  const catalog = await loadCatalog();
  let containers;
  try {
    containers = await loadContainers();
  } catch (error) {
    reply.code(503);
    return {
      error: "runtime_unavailable",
      message: error.message,
      services: catalog.map((service) => ({ ...service, state: "unknown", status: "Runtime API unavailable" }))
    };
  }

  const services = catalog.map((service) => {
    const matches = containers.filter((container) => container.service === service.containerService);
    const active = matches.find((container) => container.state === "running") || matches[0];
    return {
      ...service,
      state: active?.state || "not-created",
      status: active?.status || "Not installed / not started",
      image: active?.image || null,
      containerIds: matches.map((container) => container.id.slice(0, 12))
    };
  });

  return {
    services,
    summary: {
      total: services.length,
      running: services.filter((service) => service.state === "running").length,
      stopped: services.filter((service) => service.state === "exited").length,
      unavailable: services.filter((service) => service.state === "not-created").length
    }
  };
});

app.get("/api/v1/services/:id", async (request, reply) => {
  const catalog = await loadCatalog();
  const service = catalog.find((entry) => entry.id === request.params.id);
  if (!service) {
    reply.code(404);
    return { error: "service_not_found" };
  }

  try {
    const containers = await loadContainers();
    const matches = containers.filter((container) => container.service === service.containerService);
    return {
      ...service,
      containers: matches.map(({ id, image, state, status, names }) => ({
        id: id.slice(0, 12), image, state, status, names
      }))
    };
  } catch (error) {
    reply.code(503);
    return { error: "runtime_unavailable", message: error.message };
  }
});

app.setNotFoundHandler((_request, reply) => {
  reply.code(404).send({ error: "not_found" });
});

try {
  await app.listen({ host, port });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
