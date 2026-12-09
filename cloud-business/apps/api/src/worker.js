import pg from "pg";
import { setTimeout as sleep } from "node:timers/promises";
import { createCoolifyAdapter } from "./providers/coolify.js";
import { createOmniRouteAdapter } from "./providers/omniroute.js";
import { encryptSecret } from "./secrets.js";

function permanentError(code) {
  const error = new Error(code);
  error.code = code;
  error.retryable = false;
  return error;
}

export async function processNextJob({ pool, adapter, omniRouteAdapter, secretKey, maxAttempts = 5 }) {
  const client = await pool.connect();
  let job;
  try {
    await client.query("BEGIN");
    const claimed = await client.query(
      "WITH candidate AS (SELECT id FROM provisioning_jobs WHERE ((status = 'queued' AND available_at <= now()) OR (status = 'running' AND locked_at < now() - interval '10 minutes')) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE provisioning_jobs AS j SET status = 'running', attempts = j.attempts + 1, locked_at = now(), updated_at = now() FROM candidate WHERE j.id = candidate.id RETURNING j.*"
    );
    job = claimed.rows[0];
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  if (!job) return false;

  let provider = null;
  let externalId = null;
  let nextStatus = "provisioning";
  let providerStatus = null;
  let encryptedConfiguration = null;
  try {
    const result = await pool.query(
      "SELECT r.id, r.name, r.kind, r.external_id, r.configuration, r.provider AS resource_provider, b.provider AS coolify_binding_provider, b.coolify_project_uuid, b.coolify_server_uuid, b.coolify_environment_uuid, q.max_monthly_ai_usd FROM tenant_resources r LEFT JOIN tenant_provider_bindings b ON b.organization_id = r.organization_id LEFT JOIN tenant_quotas q ON q.organization_id = r.organization_id WHERE r.id = $1 AND r.organization_id = $2",
      [job.resource_id, job.organization_id]
    );
    const context = result.rows[0];
    if (!context) throw permanentError("tenant_resource_not_found");
    externalId = context.external_id;

    if (job.operation === "create" && context.kind === "application") {
      if (!adapter || context.resource_provider !== "coolify" || context.coolify_binding_provider !== "coolify") {
        throw permanentError("tenant_coolify_provider_not_ready");
      }
      const created = await adapter.createPublicApplication(context, {
        ...job.payload, idempotencyTag: "cloud-business-" + job.resource_id
      });
      provider = "coolify";
      externalId = created.externalId;
      nextStatus = "provisioning";
    } else if (job.operation === "create" && context.kind === "ai_gateway") {
      if (!omniRouteAdapter) throw permanentError("tenant_omniroute_provider_not_ready");
      if (!secretKey) throw permanentError("omniroute_key_encryption_not_configured");
      const budgetUsd = Number(context.max_monthly_ai_usd || process.env.DEFAULT_AI_MONTHLY_BUDGET_USD || 5);
      const created = await omniRouteAdapter.createVirtualKey({
        organizationId: job.organization_id,
        resourceId: job.resource_id,
        budgetUsd,
        name: job.payload.name || context.name
      });
      provider = "omniroute";
      externalId = created.externalId;
      nextStatus = "ready";
      providerStatus = "active";
      encryptedConfiguration = JSON.stringify({
        credential: {
          ...encryptSecret(created.key, secretKey),
          keyPrefix: created.key.slice(0, 10)
        },
        allowedModels: created.allowedModels
      });
    } else if (["start", "stop", "restart"].includes(job.operation)) {
      if (!adapter || context.resource_provider !== "coolify" || !externalId) {
        throw permanentError("provider_resource_not_created");
      }
      await adapter.action(externalId, job.operation);
      provider = "coolify";
      nextStatus = job.operation === "stop" ? "stopped" : "provisioning";
    } else {
      throw permanentError("unsupported_provisioning_operation");
    }

    await pool.query(
      "UPDATE tenant_resources SET provider = $1, external_id = $2, status = $3, provider_status = COALESCE($4, provider_status), configuration = CASE WHEN $5::jsonb IS NULL THEN configuration ELSE configuration || $5::jsonb END, updated_at = now() WHERE id = $6 AND organization_id = $7",
      [provider, externalId, nextStatus, providerStatus, encryptedConfiguration, job.resource_id, job.organization_id]
    );
    await pool.query(
      "UPDATE provisioning_jobs SET status = 'succeeded', last_error_code = NULL, locked_at = NULL, updated_at = now() WHERE id = $1",
      [job.id]
    );
    await pool.query(
      "INSERT INTO tenant_audit_events (organization_id, actor_subject, action, resource_id, outcome, metadata) VALUES ($1, 'cloud-worker', $2, $3, 'succeeded', $4::jsonb)",
      [job.organization_id, "provisioning." + job.operation, job.resource_id, JSON.stringify({ provider, jobId: job.id })]
    );
  } catch (error) {
    const code = typeof error?.code === "string" ? error.code.slice(0, 80) : "provisioning_failed";
    const retry = error?.retryable === true && job.attempts < maxAttempts;
    await pool.query(
      "UPDATE provisioning_jobs SET status = $1, available_at = CASE WHEN $1 = 'queued' THEN now() + interval '30 seconds' ELSE available_at END, locked_at = NULL, last_error_code = $2, updated_at = now() WHERE id = $3",
      [retry ? "queued" : "failed", code, job.id]
    );
    if (!retry) {
      await pool.query(
        "UPDATE tenant_resources SET status = 'failed', updated_at = now() WHERE id = $1 AND organization_id = $2",
        [job.resource_id, job.organization_id]
      );
    }
    await pool.query(
      "INSERT INTO tenant_audit_events (organization_id, actor_subject, action, resource_id, outcome, metadata) VALUES ($1, 'cloud-worker', $2, $3, 'failed', $4::jsonb)",
      [job.organization_id, "provisioning." + job.operation, job.resource_id, JSON.stringify({ provider: provider || "unresolved", jobId: job.id, errorCode: code, retryScheduled: retry })]
    );
  }
  return true;
}

export async function reconcileProviderResources({ pool, adapter, limit = 50 }) {
  if (!adapter) return 0;
  const resources = await pool.query(
    "SELECT id, organization_id, external_id, status, provider_status FROM tenant_resources WHERE provider = 'coolify' AND external_id IS NOT NULL AND status IN ('provisioning', 'ready', 'stopped') ORDER BY updated_at ASC LIMIT $1",
    [limit]
  );
  let changed = 0;
  for (const resource of resources.rows) {
    try {
      const upstream = await adapter.getApplication(resource.external_id);
      const providerStatus = String(upstream.status || "unknown").slice(0, 120);
      const normalized = providerStatus.toLowerCase();
      let status = "provisioning";
      if (normalized.includes("running") || normalized.includes("healthy")) status = "ready";
      else if (normalized.includes("stopped") || normalized.includes("exited")) status = "stopped";
      else if (normalized.includes("failed") || normalized.includes("error")) status = "failed";
      if (status !== resource.status || providerStatus !== resource.provider_status) {
        await pool.query(
          "UPDATE tenant_resources SET status = $1, provider_status = $2, updated_at = now() WHERE id = $3 AND organization_id = $4",
          [status, providerStatus, resource.id, resource.organization_id]
        );
        await pool.query(
          "INSERT INTO tenant_audit_events (organization_id, actor_subject, action, resource_id, outcome, metadata) VALUES ($1, 'cloud-worker', 'resource.reconcile', $2, 'succeeded', $3::jsonb)",
          [resource.organization_id, resource.id, JSON.stringify({ provider: "coolify", providerStatus, status })]
        );
        changed += 1;
      }
    } catch (error) {
      console.warn("[cloud-worker] resource reconciliation deferred", error?.code || "provider_read_failed");
    }
  }
  return changed;
}

export async function reconcileOmniRouteBudgets({ pool, adapter, defaultBudget = 5 }) {
  if (!adapter) return 0;
  const keys = await pool.query(
    "SELECT r.external_id, COALESCE(q.max_monthly_ai_usd, $1)::numeric AS budget_usd FROM tenant_resources r LEFT JOIN tenant_quotas q ON q.organization_id = r.organization_id WHERE r.provider = 'omniroute' AND r.external_id IS NOT NULL",
    [defaultBudget]
  );
  let updated = 0;
  for (const key of keys.rows) {
    try {
      await adapter.setKeyBudget(key.external_id, Number(key.budget_usd));
      updated += 1;
    } catch (error) {
      console.warn("[cloud-worker] OmniRoute key budget sync deferred", error?.code || "budget_sync_failed");
    }
  }
  return updated;
}

export async function reconcileOmniRouteUsage({ pool, adapter, now = Date.now() }) {
  if (!adapter) return 0;
  const date = new Date(now);
  const monthStart = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const monthStartIso = monthStart.toISOString();
  const monthKey = monthStartIso.slice(0, 7);
  const resources = await pool.query(
    "SELECT id, organization_id, external_id FROM tenant_resources WHERE provider = 'omniroute' AND external_id IS NOT NULL AND kind = 'ai_gateway'"
  );
  let synced = 0;
  for (const resource of resources.rows) {
    try {
      const usage = await adapter.getUsage(resource.external_id, monthStartIso);
      if (![usage.requests, usage.inputTokens, usage.outputTokens, usage.totalTokens, usage.costUsd].every(Number.isFinite)) {
        throw permanentError("omniroute_invalid_usage_values");
      }
      const eventId = resource.external_id + ":" + monthKey;
      const metadata = {
        apiKeyId: resource.external_id,
        upstreamRequests: usage.requests,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalTokens: usage.totalTokens,
        firstRequest: usage.firstRequest,
        lastRequest: usage.lastRequest,
        periodStart: monthStartIso
      };
      await pool.query(
        "INSERT INTO tenant_usage_events (organization_id, resource_id, source, source_event_id, metric, quantity, unit, amount_usd, occurred_at, metadata) VALUES ($1, $2, 'omniroute_api', $3, 'ai_monthly_usage', $4, 'request', $5, now(), $6::jsonb) ON CONFLICT (source, source_event_id) DO UPDATE SET quantity = EXCLUDED.quantity, amount_usd = EXCLUDED.amount_usd, occurred_at = EXCLUDED.occurred_at, metadata = EXCLUDED.metadata",
        [resource.organization_id, resource.id, eventId, usage.requests, usage.costUsd, JSON.stringify(metadata)]
      );
      synced += 1;
    } catch (error) {
      console.warn("[cloud-worker] OmniRoute usage sync deferred", error?.code || "usage_sync_failed");
    }
  }
  await pool.query(
    "INSERT INTO tenant_usage_sync_state (source, last_window_end) VALUES ('omniroute_api', now()) ON CONFLICT (source) DO UPDATE SET last_window_end = EXCLUDED.last_window_end, updated_at = now()"
  );
  return synced;
}

async function main() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4, idleTimeoutMillis: 30000 });
  const hasCoolify = Boolean(process.env.COOLIFY_BASE_URL && process.env.COOLIFY_WRITE_API_TOKEN);
  const hasOmniRoute = process.env.AI_PROVISIONING_ENABLED === "true";
  let adapter = null;
  let omniRouteAdapter = null;
  let secretKey = null;
  if (hasCoolify) {
    adapter = createCoolifyAdapter({
      baseUrl: process.env.COOLIFY_BASE_URL,
      token: process.env.COOLIFY_WRITE_API_TOKEN
    });
  }
  if (hasOmniRoute) {
    secretKey = process.env.OMNIROUTE_KEY_ENCRYPTION_KEY;
    omniRouteAdapter = createOmniRouteAdapter({
      baseUrl: process.env.OMNIROUTE_BASE_URL || "http://omniroute:20128",
      inferenceBaseUrl: process.env.OMNIROUTE_INFERENCE_BASE_URL || "http://omniroute:20129",
      managementToken: process.env.OMNIROUTE_MANAGEMENT_TOKEN,
      allowedModels: process.env.OMNIROUTE_ALLOWED_MODELS_JSON,
      monthlyBudget: process.env.DEFAULT_AI_MONTHLY_BUDGET_USD,
      requestLimit: process.env.OMNIROUTE_DEFAULT_REQUEST_LIMIT
    });
    if (!secretKey) throw new Error("OMNIROUTE_KEY_ENCRYPTION_KEY is required for AI provisioning");
    await omniRouteAdapter.ensureInferenceAuth();
  }
  if (!adapter && !omniRouteAdapter) throw new Error("Enable application or AI provisioning and configure its provider credentials");

  const pollMs = Math.max(500, Number(process.env.WORKER_POLL_MS || 1500));
  const maxAttempts = Math.max(1, Number(process.env.WORKER_MAX_ATTEMPTS || 5));
  let stopping = false;
  process.on("SIGTERM", () => { stopping = true; });
  process.on("SIGINT", () => { stopping = true; });
  let nextReconcileAt = 0;
  let nextUsageSyncAt = 0;
  let nextBudgetSyncAt = 0;
  console.info("[cloud-worker] provisioning worker started");
  try {
    while (!stopping) {
      try {
        if (omniRouteAdapter && Date.now() >= nextBudgetSyncAt) {
          try {
            await reconcileOmniRouteBudgets({ pool, adapter: omniRouteAdapter, defaultBudget: process.env.DEFAULT_AI_MONTHLY_BUDGET_USD || 5 });
          } catch (budgetError) {
            console.warn("[cloud-worker] OmniRoute budget sync deferred", budgetError?.code || "budget_sync_failed");
          }
          nextBudgetSyncAt = Date.now() + 300000;
        }
        if (omniRouteAdapter && Date.now() >= nextUsageSyncAt) {
          try {
            await reconcileOmniRouteUsage({ pool, adapter: omniRouteAdapter });
          } catch (usageError) {
            console.warn("[cloud-worker] OmniRoute usage sync deferred", usageError?.code || "usage_sync_failed");
          }
          nextUsageSyncAt = Date.now() + 60000;
        }
        const processed = await processNextJob({ pool, adapter, omniRouteAdapter, secretKey, maxAttempts });
        if (!processed) {
          if (Date.now() >= nextReconcileAt) {
            await reconcileProviderResources({ pool, adapter });
            nextReconcileAt = Date.now() + 30000;
          }
          await sleep(pollMs);
        }
      } catch (error) {
        console.error("[cloud-worker] queue cycle failed", error?.code || error?.message || "unknown_error");
        await sleep(Math.max(pollMs, 3000));
      }
    }
  } finally {
    await pool.end();
    console.info("[cloud-worker] stopped");
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error("[cloud-worker] startup failed", error?.message || "unknown_error");
    process.exit(1);
  });
}
