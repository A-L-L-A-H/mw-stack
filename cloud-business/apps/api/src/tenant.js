import { requireOrganizationPermission } from "./auth.js";
import { decryptSecret } from "./secrets.js";

const resourceKinds = ["application"];
const buildPacks = ["nixpacks", "railpack", "static", "dockerfile", "dockercompose"];

function safeResource(row) {
  return {
    id: row.id, name: row.name, kind: row.kind, status: row.status,
    provider: row.provider, providerStatus: row.provider_status ?? null, hasExternalResource: Boolean(row.external_id), createdAt: row.created_at, updatedAt: row.updated_at
  };
}

function validGitRepository(value) {
  try {
    const url = new URL(value);
    const allowedHosts = new Set((process.env.GIT_HOST_ALLOWLIST || "github.com,gitlab.com,codeberg.org")
      .split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      !url.search && !url.hash && allowedHosts.has(url.hostname.toLowerCase()) &&
      url.pathname.split("/").filter(Boolean).length >= 2;
  } catch {
    return false;
  }
}

async function setOrganizationContext(client, organizationId) {
  await client.query("SELECT set_config('app.current_organization_id', $1, true)", [organizationId]);
}

async function lockIdempotency(client, organizationId, idempotencyKey) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))", [
    organizationId, idempotencyKey
  ]);
}

async function getTenantQuota(client, organizationId) {
  const result = await client.query(
    "SELECT max_applications, max_ai_gateways, max_monthly_ai_usd FROM tenant_quotas WHERE organization_id = $1",
    [organizationId]
  );
  const row = result.rows[0] || {};
  return {
    maxApplications: Number(row.max_applications ?? process.env.DEFAULT_MAX_APPLICATIONS ?? 3),
    maxAiGateways: Number(row.max_ai_gateways ?? process.env.DEFAULT_MAX_AI_GATEWAYS ?? 2),
    maxMonthlyAiUsd: Number(row.max_monthly_ai_usd ?? process.env.DEFAULT_AI_MONTHLY_BUDGET_USD ?? 5)
  };
}

async function lockTenantQuota(client, organizationId, kind) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1 || ':quota:' || $2, 0))", [organizationId, kind]);
}

async function countTenantResources(client, organizationId, kind) {
  const result = await client.query(
    "SELECT count(*)::int AS total FROM tenant_resources WHERE organization_id = $1 AND kind = $2 AND status <> 'failed'",
    [organizationId, kind]
  );
  return Number(result.rows[0]?.total || 0);
}

async function findIdempotentJob(client, organizationId, idempotencyKey) {
  const result = await client.query(
    "SELECT r.id, r.name, r.kind, r.status, r.provider, r.created_at, r.updated_at, j.id AS job_id FROM provisioning_jobs j JOIN tenant_resources r ON r.id = j.resource_id AND r.organization_id = j.organization_id WHERE j.organization_id = $1 AND j.idempotency_key = $2 LIMIT 1",
    [organizationId, idempotencyKey]
  );
  return result.rows[0] ?? null;
}

export async function registerTenantRoutes(app, { pool, authenticateOrganization, provisioningEnabled = false, aiProvisioningEnabled = false, aiPublicEnabled = false, omniRoutePublicBaseUrl = "" }) {
  if (!pool) throw new Error("Tenant routes require a PostgreSQL pool");

  app.get("/api/v1/tenant/context", { preHandler: [authenticateOrganization] }, async (request) => ({
    organizationId: request.organizationAuth.organizationId,
    subject: request.organizationAuth.subject,
    scopes: [...request.organizationAuth.scopes].sort()
  }));

  app.get("/api/v1/tenant/resources", {
    preHandler: [authenticateOrganization, requireOrganizationPermission("resource:read")]
  }, async (request, reply) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await setOrganizationContext(client, request.organizationAuth.organizationId);
      const result = await client.query(
        "SELECT id, name, kind, status, provider, provider_status, external_id, created_at, updated_at FROM tenant_resources WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 200",
        [request.organizationAuth.organizationId]
      );
      await client.query("COMMIT");
      return { organizationId: request.organizationAuth.organizationId, resources: result.rows.map(safeResource) };
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      reply.code(503);
      return { error: "tenant_resources_unavailable" };
    } finally {
      client.release();
    }
  });

  app.get("/api/v1/tenant/jobs", {
    preHandler: [authenticateOrganization, requireOrganizationPermission("resource:read")]
  }, async (request, reply) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await setOrganizationContext(client, request.organizationAuth.organizationId);
      const result = await client.query(
        "SELECT id, resource_id, operation, status, attempts, last_error_code, created_at, updated_at FROM provisioning_jobs WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 100",
        [request.organizationAuth.organizationId]
      );
      await client.query("COMMIT");
      return { jobs: result.rows };
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      reply.code(503);
      return { error: "tenant_jobs_unavailable" };
    } finally {
      client.release();
    }
  });

  app.get("/api/v1/tenant/usage", {
    preHandler: [authenticateOrganization, requireOrganizationPermission("resource:read")]
  }, async (request, reply) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await setOrganizationContext(client, request.organizationAuth.organizationId);
      const quota = await getTenantQuota(client, request.organizationAuth.organizationId);
      const result = await client.query(
        "SELECT COALESCE(sum(quantity), 0) AS upstream_requests, COALESCE(sum(amount_usd), 0) AS cost_usd, COALESCE(sum((metadata->>'inputTokens')::numeric), 0) AS input_tokens, COALESCE(sum((metadata->>'outputTokens')::numeric), 0) AS output_tokens, COALESCE(sum((metadata->>'totalTokens')::numeric), 0) AS total_tokens FROM tenant_usage_events WHERE organization_id = $1 AND source = 'omniroute_api' AND occurred_at >= date_trunc('month', now())",
        [request.organizationAuth.organizationId]
      );
      await client.query("COMMIT");
      const row = result.rows[0] || {};
      const costUsd = Number(row.cost_usd || 0);
      return {
        period: "current_month",
        upstreamRequests: Number(row.upstream_requests || 0),
        inputTokens: Number(row.input_tokens || 0),
        outputTokens: Number(row.output_tokens || 0),
        totalTokens: Number(row.total_tokens || 0),
        costUsd,
        budgetUsd: quota.maxMonthlyAiUsd,
        remainingUsd: Math.max(0, quota.maxMonthlyAiUsd - costUsd)
      };
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      reply.code(503);
      return { error: "tenant_usage_unavailable" };
    } finally {
      client.release();
    }
  });

  app.get("/api/v1/tenant/quotas", {
    preHandler: [authenticateOrganization, requireOrganizationPermission("resource:read")]
  }, async (request, reply) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await setOrganizationContext(client, request.organizationAuth.organizationId);
      const quota = await getTenantQuota(client, request.organizationAuth.organizationId);
      const [applications, aiGateways] = await Promise.all([
        countTenantResources(client, request.organizationAuth.organizationId, "application"),
        countTenantResources(client, request.organizationAuth.organizationId, "ai_gateway")
      ]);
      await client.query("COMMIT");
      return {
        organizationId: request.organizationAuth.organizationId,
        quotas: {
          applications: { used: applications, limit: quota.maxApplications },
          aiGateways: { used: aiGateways, limit: quota.maxAiGateways },
          monthlyAiUsd: { limit: quota.maxMonthlyAiUsd }
        }
      };
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      reply.code(503);
      return { error: "tenant_quotas_unavailable" };
    } finally {
      client.release();
    }
  });

  app.post("/api/v1/tenant/resources", {
    schema: {
      headers: {
        type: "object",
        required: ["idempotency-key"],
        properties: { "idempotency-key": { type: "string", minLength: 16, maxLength: 128 } },
        additionalProperties: true
      },
      body: {
        type: "object",
        required: ["name", "kind", "gitRepository", "gitBranch", "buildPack"],
        additionalProperties: false,
        properties: {
          name: { type: "string", minLength: 1, maxLength: 80, pattern: "^[a-zA-Z0-9][a-zA-Z0-9 ._-]*$" },
          kind: { type: "string", enum: resourceKinds },
          gitRepository: { type: "string", minLength: 12, maxLength: 512 },
          gitBranch: { type: "string", minLength: 1, maxLength: 128, pattern: "^[a-zA-Z0-9][a-zA-Z0-9._/-]*$" },
          buildPack: { type: "string", enum: buildPacks },
          portsExposes: { type: "string", maxLength: 128, pattern: "^[0-9, -]*$" }
        }
      }
    },
    preHandler: [authenticateOrganization, requireOrganizationPermission("resource:create")]
  }, async (request, reply) => {
    if (!provisioningEnabled) {
      reply.code(503);
      return { error: "provisioning_not_enabled" };
    }
    const input = request.body;
    if (!validGitRepository(input.gitRepository) || input.gitBranch.includes("..") || input.gitBranch.includes("//")) {
      reply.code(400);
      return { error: "invalid_git_source" };
    }
    const organizationId = request.organizationAuth.organizationId;
    const idempotencyKey = request.headers["idempotency-key"];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await setOrganizationContext(client, organizationId);
      await lockIdempotency(client, organizationId, idempotencyKey);
      const existing = await findIdempotentJob(client, organizationId, idempotencyKey);
      if (existing) {
        await client.query("COMMIT");
        reply.code(202);
        return { resource: safeResource(existing), jobId: existing.job_id, idempotent: true };
      }
      await lockTenantQuota(client, organizationId, "application");
      const quota = await getTenantQuota(client, organizationId);
      const applicationCount = await countTenantResources(client, organizationId, "application");
      if (applicationCount >= quota.maxApplications) {
        await client.query("ROLLBACK");
        reply.code(409);
        return { error: "tenant_quota_exceeded", resourceKind: "application", limit: quota.maxApplications };
      }
      const binding = await client.query(
        "SELECT provider FROM tenant_provider_bindings WHERE organization_id = $1 AND provider = 'coolify'",
        [organizationId]
      );
      if (!binding.rows.length) {
        await client.query("ROLLBACK");
        reply.code(409);
        return { error: "tenant_provider_not_ready" };
      }
      const configuration = {
        gitRepository: input.gitRepository,
        gitBranch: input.gitBranch,
        buildPack: input.buildPack,
        ...(input.portsExposes ? { portsExposes: input.portsExposes } : {})
      };
      const resource = await client.query(
        "INSERT INTO tenant_resources (organization_id, name, kind, status, provider, configuration, created_by) VALUES ($1, $2, $3, 'pending', 'coolify', $4::jsonb, $5) RETURNING id, name, kind, status, provider, created_at, updated_at",
        [organizationId, input.name, input.kind, JSON.stringify(configuration), request.organizationAuth.subject]
      );
      const job = await client.query(
        "INSERT INTO provisioning_jobs (organization_id, resource_id, operation, status, idempotency_key, payload) VALUES ($1, $2, 'create', 'queued', $3, $4::jsonb) RETURNING id",
        [organizationId, resource.rows[0].id, idempotencyKey, JSON.stringify({ name: input.name, ...configuration })]
      );
      await client.query(
        "INSERT INTO tenant_audit_events (organization_id, actor_subject, action, resource_id, request_id, outcome, metadata) VALUES ($1, $2, 'resource.create', $3, $4, 'accepted', $5::jsonb)",
        [organizationId, request.organizationAuth.subject, resource.rows[0].id, request.id, JSON.stringify({ kind: input.kind, provider: "coolify" })]
      );
      await client.query("COMMIT");
      reply.code(202);
      return { resource: safeResource(resource.rows[0]), jobId: job.rows[0].id, idempotent: false };
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      reply.code(503);
      return { error: "resource_request_unavailable" };
    } finally {
      client.release();
    }
  });

  app.post("/api/v1/tenant/ai-keys", {
    schema: {
      headers: {
        type: "object",
        required: ["idempotency-key"],
        properties: { "idempotency-key": { type: "string", minLength: 16, maxLength: 128 } },
        additionalProperties: true
      },
      body: {
        type: "object",
        required: ["name"],
        additionalProperties: false,
        properties: { name: { type: "string", minLength: 1, maxLength: 80, pattern: "^[a-zA-Z0-9][a-zA-Z0-9 ._-]*$" } }
      }
    },
    preHandler: [authenticateOrganization, requireOrganizationPermission("resource:create")]
  }, async (request, reply) => {
    if (!aiProvisioningEnabled) {
      reply.code(503);
      return { error: "ai_provisioning_not_enabled" };
    }
    const organizationId = request.organizationAuth.organizationId;
    const idempotencyKey = request.headers["idempotency-key"];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await setOrganizationContext(client, organizationId);
      await lockIdempotency(client, organizationId, idempotencyKey);
      const existing = await findIdempotentJob(client, organizationId, idempotencyKey);
      if (existing) {
        await client.query("COMMIT");
        reply.code(202);
        return { resource: safeResource(existing), jobId: existing.job_id, idempotent: true };
      }
      await lockTenantQuota(client, organizationId, "ai_gateway");
      const quota = await getTenantQuota(client, organizationId);
      const aiCount = await countTenantResources(client, organizationId, "ai_gateway");
      if (aiCount >= quota.maxAiGateways) {
        await client.query("ROLLBACK");
        reply.code(409);
        return { error: "tenant_quota_exceeded", resourceKind: "ai_gateway", limit: quota.maxAiGateways };
      }
      const resource = await client.query(
        "INSERT INTO tenant_resources (organization_id, name, kind, status, provider, configuration, created_by) VALUES ($1, $2, 'ai_gateway', 'pending', 'omniroute', '{}'::jsonb, $3) RETURNING id, name, kind, status, provider, created_at, updated_at",
        [organizationId, request.body.name, request.organizationAuth.subject]
      );
      const job = await client.query(
        "INSERT INTO provisioning_jobs (organization_id, resource_id, operation, status, idempotency_key, payload) VALUES ($1, $2, 'create', 'queued', $3, $4::jsonb) RETURNING id",
        [organizationId, resource.rows[0].id, idempotencyKey, JSON.stringify({ name: request.body.name })]
      );
      await client.query(
        "INSERT INTO tenant_audit_events (organization_id, actor_subject, action, resource_id, request_id, outcome, metadata) VALUES ($1, $2, 'ai_gateway.create', $3, $4, 'accepted', '{}'::jsonb)",
        [organizationId, request.organizationAuth.subject, resource.rows[0].id, request.id]
      );
      await client.query("COMMIT");
      reply.code(202);
      return { resource: safeResource(resource.rows[0]), jobId: job.rows[0].id, idempotent: false };
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      reply.code(503);
      return { error: "ai_gateway_request_unavailable" };
    } finally {
      client.release();
    }
  });

  app.get("/api/v1/tenant/resources/:id/credential", {
    schema: {
      params: { type: "object", required: ["id"], properties: { id: { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$" } } },
    },
    preHandler: [authenticateOrganization, requireOrganizationPermission("resource:manage")]
  }, async (request, reply) => {
    if (!aiPublicEnabled) {
      reply.code(503);
      return { error: "ai_public_endpoint_not_enabled" };
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await setOrganizationContext(client, request.organizationAuth.organizationId);
      const result = await client.query(
        "SELECT id, kind, status, configuration FROM tenant_resources WHERE id = $1 AND organization_id = $2",
        [request.params.id, request.organizationAuth.organizationId]
      );
      await client.query("COMMIT");
      const resource = result.rows[0];
      if (!resource || resource.kind !== "ai_gateway") {
        reply.code(404);
        return { error: "resource_not_found" };
      }
      if (resource.status !== "ready" || !resource.configuration?.credential) {
        reply.code(409);
        return { error: "credential_not_ready" };
      }
      const key = decryptSecret(resource.configuration.credential, process.env.OMNIROUTE_KEY_ENCRYPTION_KEY);
      reply.header("Cache-Control", "no-store");
      reply.header("Pragma", "no-cache");
      return { resourceId: resource.id, key, baseUrl: omniRoutePublicBaseUrl };
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      reply.code(503);
      return { error: "credential_unavailable" };
    } finally {
      client.release();
    }
  });

  app.post("/api/v1/tenant/resources/:id/actions", {
    schema: {
      headers: {
        type: "object",
        required: ["idempotency-key"],
        properties: { "idempotency-key": { type: "string", minLength: 16, maxLength: 128 } },
        additionalProperties: true
      },
      params: { type: "object", required: ["id"], properties: { id: { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$" } } },
      body: { type: "object", required: ["operation"], additionalProperties: false, properties: { operation: { type: "string", enum: ["start", "stop", "restart"] } } }
    },
    preHandler: [authenticateOrganization, requireOrganizationPermission("resource:manage")]
  }, async (request, reply) => {
    if (!provisioningEnabled) {
      reply.code(503);
      return { error: "provisioning_not_enabled" };
    }
    const organizationId = request.organizationAuth.organizationId;
    const idempotencyKey = request.headers["idempotency-key"];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await setOrganizationContext(client, organizationId);
      await lockIdempotency(client, organizationId, idempotencyKey);
      const existing = await findIdempotentJob(client, organizationId, idempotencyKey);
      if (existing) {
        await client.query("COMMIT");
        reply.code(202);
        return { resource: safeResource(existing), jobId: existing.job_id, idempotent: true };
      }
      const resource = await client.query(
        "SELECT id, external_id, provider FROM tenant_resources WHERE id = $1 AND organization_id = $2",
        [request.params.id, organizationId]
      );
      if (!resource.rowCount || resource.rows[0].provider !== "coolify" || !resource.rows[0].external_id) {
        await client.query("ROLLBACK");
        reply.code(404);
        return { error: "resource_not_found" };
      }
      const operation = request.body.operation;
      const job = await client.query(
        "INSERT INTO provisioning_jobs (organization_id, resource_id, operation, status, idempotency_key, payload) VALUES ($1, $2, $3, 'queued', $4, '{}'::jsonb) RETURNING id",
        [organizationId, request.params.id, operation, idempotencyKey]
      );
      await client.query(
        "INSERT INTO tenant_audit_events (organization_id, actor_subject, action, resource_id, request_id, outcome, metadata) VALUES ($1, $2, $3, $4, $5, 'accepted', '{}'::jsonb)",
        [organizationId, request.organizationAuth.subject, "resource." + operation, request.params.id, request.id]
      );
      await client.query("COMMIT");
      reply.code(202);
      return { resourceId: request.params.id, jobId: job.rows[0].id, status: "queued" };
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      reply.code(503);
      return { error: "resource_action_unavailable" };
    } finally {
      client.release();
    }
  });
}
