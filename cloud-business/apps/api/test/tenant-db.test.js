import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pg from "pg";

test("PostgreSQL RLS isolates tenant data and grants cross-tenant access only to the worker", {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const admin = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 2 });
  let api;
  let worker;
  let ids = [];
  let orgIds = [];
  try {
    await admin.query("CREATE ROLE cloud_api LOGIN PASSWORD 'cloud-api-ci-test' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS")
      .catch(async (error) => {
        if (error.code !== "42710") throw error;
        await admin.query("ALTER ROLE cloud_api WITH LOGIN PASSWORD 'cloud-api-ci-test' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
      });
    await admin.query("CREATE ROLE cloud_worker LOGIN PASSWORD 'cloud-worker-ci-test' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS")
      .catch(async (error) => {
        if (error.code !== "42710") throw error;
        await admin.query("ALTER ROLE cloud_worker WITH LOGIN PASSWORD 'cloud-worker-ci-test' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS");
      });

    const foundation = await readFile(new URL("../../../db/migrations/001_tenant_foundation.sql", import.meta.url), "utf8");
    const provisioning = await readFile(new URL("../../../db/migrations/002_provisioning_runtime.sql", import.meta.url), "utf8");
    const aiMigration = await readFile(new URL("../../../db/migrations/004_bifrost_tenants.sql", import.meta.url), "utf8");
    const quotaMigration = await readFile(new URL("../../../db/migrations/005_tenant_quotas.sql", import.meta.url), "utf8");
    const usageMigration = await readFile(new URL("../../../db/migrations/006_usage_metering.sql", import.meta.url), "utf8");
    await admin.query(foundation);
    await admin.query(provisioning);
    await admin.query(aiMigration);
    await admin.query(quotaMigration);
    await admin.query(usageMigration);

    const suffix = Date.now();
    const alpha = "tenant-alpha-" + suffix;
    const beta = "tenant-beta-" + suffix;
    orgIds = [alpha, beta];
    const inserted = await admin.query(
      "INSERT INTO tenant_resources (organization_id, name, kind, created_by) VALUES ($1, 'alpha', 'application', 'test'), ($2, 'beta', 'application', 'test') RETURNING id",
      [alpha, beta]
    );
    ids = inserted.rows.map((row) => row.id);
    await admin.query("INSERT INTO tenant_quotas (organization_id, max_applications, max_ai_gateways, max_monthly_ai_usd) VALUES ($1, 2, 1, 7), ($2, 4, 2, 12)", [alpha, beta]);
    await admin.query(
      "INSERT INTO tenant_provider_bindings (organization_id, provider, coolify_project_uuid, coolify_server_uuid, coolify_environment_uuid, created_by) VALUES ($1, 'coolify', 'project-alpha', 'server-alpha', 'env-alpha', 'test'), ($2, 'coolify', 'project-beta', 'server-beta', 'env-beta', 'test')",
      [alpha, beta]
    );
    await admin.query(
      "INSERT INTO tenant_ai_bindings (organization_id, bifrost_customer_id) VALUES ($1, 'bifrost-alpha'), ($2, 'bifrost-beta')",
      [alpha, beta]
    );
    await admin.query(
      "INSERT INTO tenant_usage_events (organization_id, resource_id, source, source_event_id, metric, quantity, unit, amount_usd, occurred_at, metadata) VALUES ($1, $3, 'bifrost_prometheus', 'usage-alpha', 'ai_usage_window', 2, 'upstream_request', 0.25, now(), jsonb_build_object('totalTokens', 100)), ($2, $4, 'bifrost_prometheus', 'usage-beta', 'ai_usage_window', 3, 'upstream_request', 0.75, now(), jsonb_build_object('totalTokens', 200))",
      [alpha, beta, ids[0], ids[1]]
    );
    await admin.query(
      "INSERT INTO provisioning_jobs (organization_id, resource_id, operation, idempotency_key) VALUES ($1, $2, 'create', $3), ($4, $5, 'create', $6)",
      [alpha, ids[0], "job-alpha-" + suffix, beta, ids[1], "job-beta-" + suffix]
    );
    await admin.query(
      "INSERT INTO tenant_audit_events (organization_id, actor_subject, action, outcome) VALUES ($1, 'test', 'resource.create', 'accepted'), ($2, 'test', 'resource.create', 'accepted')",
      [alpha, beta]
    );

    const apiUrl = new URL(process.env.TEST_DATABASE_URL);
    apiUrl.username = "cloud_api";
    apiUrl.password = "cloud-api-ci-test";
    api = new pg.Pool({ connectionString: apiUrl.toString(), max: 2 });
    const role = await api.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
    assert.equal(role.rows[0].rolsuper, false);
    assert.equal(role.rows[0].rolbypassrls, false);
    const noAiBindingAccess = await api.query("SELECT has_table_privilege(current_user, 'tenant_ai_bindings', 'SELECT') AS allowed");
    assert.equal(noAiBindingAccess.rows[0].allowed, false);
    const noUsageWrite = await api.query("SELECT has_table_privilege(current_user, 'tenant_usage_events', 'UPDATE') AS allowed");
    assert.equal(noUsageWrite.rows[0].allowed, false);
    const noSyncStateAccess = await api.query("SELECT has_table_privilege(current_user, 'tenant_usage_sync_state', 'SELECT') AS allowed");
    assert.equal(noSyncStateAccess.rows[0].allowed, false);

    const client = await api.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_organization_id', $1, true)", [alpha]);
      const resources = await client.query("SELECT organization_id FROM tenant_resources ORDER BY name");
      assert.deepEqual(resources.rows.map((row) => row.organization_id), [alpha]);
      const jobs = await client.query("SELECT organization_id FROM provisioning_jobs");
      assert.deepEqual(jobs.rows.map((row) => row.organization_id), [alpha]);
      const audit = await client.query("SELECT organization_id FROM tenant_audit_events");
      assert.deepEqual(audit.rows.map((row) => row.organization_id), [alpha]);
      const usage = await client.query("SELECT amount_usd FROM tenant_usage_events ORDER BY amount_usd");
      assert.deepEqual(usage.rows.map((row) => Number(row.amount_usd)), [0.25]);
      const quotas = await client.query("SELECT max_monthly_ai_usd FROM tenant_quotas");
      assert.deepEqual(quotas.rows.map((row) => Number(row.max_monthly_ai_usd)), [7]);
      const binding = await client.query("SELECT coolify_project_uuid FROM tenant_provider_bindings");
      assert.deepEqual(binding.rows.map((row) => row.coolify_project_uuid), ["project-alpha"]);
      await client.query("ROLLBACK");

      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_organization_id', $1, true)", [alpha]);
      await assert.rejects(
        client.query("INSERT INTO tenant_resources (organization_id, name, kind, created_by) VALUES ($1, 'cross-resource', 'application', 'attacker')", [beta]),
        (error) => error.code === "42501"
      );
      await client.query("ROLLBACK");

      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_organization_id', $1, true)", [alpha]);
      await assert.rejects(
        client.query("INSERT INTO provisioning_jobs (organization_id, resource_id, operation, idempotency_key) VALUES ($1, $2, 'create', 'cross-job')", [beta, ids[1]]),
        (error) => error.code === "42501"
      );
      await client.query("ROLLBACK");

      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_organization_id', $1, true)", [alpha]);
      await assert.rejects(
        client.query("INSERT INTO tenant_audit_events (organization_id, actor_subject, action, outcome) VALUES ($1, 'attacker', 'cross-tenant', 'accepted')", [beta]),
        (error) => error.code === "42501"
      );
      await client.query("ROLLBACK");

      await client.query("BEGIN");
      const noContext = await client.query("SELECT id FROM tenant_resources");
      assert.equal(noContext.rowCount, 0);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }

    const workerUrl = new URL(process.env.TEST_DATABASE_URL);
    workerUrl.username = "cloud_worker";
    workerUrl.password = "cloud-worker-ci-test";
    worker = new pg.Pool({ connectionString: workerUrl.toString(), max: 1 });
    const workerRows = await worker.query("SELECT DISTINCT organization_id FROM tenant_resources ORDER BY organization_id");
    assert.deepEqual(workerRows.rows.map((row) => row.organization_id).sort(), [alpha, beta].sort());
    await worker.query("UPDATE tenant_usage_events SET amount_usd = 0.5 WHERE source_event_id = 'usage-alpha'");
    const reconciledUsage = await worker.query("SELECT amount_usd FROM tenant_usage_events WHERE source_event_id = 'usage-alpha'");
    assert.equal(Number(reconciledUsage.rows[0].amount_usd), 0.5);
    await worker.query("INSERT INTO tenant_usage_sync_state (source, last_window_end) VALUES ('bifrost_prometheus', now()) ON CONFLICT (source) DO UPDATE SET last_window_end = EXCLUDED.last_window_end");
    const syncState = await worker.query("SELECT source FROM tenant_usage_sync_state");
    assert.deepEqual(syncState.rows.map((row) => row.source), ["bifrost_prometheus"]);
    const workerAiBindings = await worker.query("SELECT bifrost_customer_id FROM tenant_ai_bindings ORDER BY bifrost_customer_id");
    const workerUsage = await worker.query("SELECT organization_id FROM tenant_usage_events ORDER BY organization_id");
    assert.deepEqual(workerUsage.rows.map((row) => row.organization_id), [alpha, beta].sort());
    const workerQuotas = await worker.query("SELECT organization_id FROM tenant_quotas ORDER BY organization_id");
    assert.deepEqual(workerQuotas.rows.map((row) => row.organization_id), [alpha, beta].sort());
    assert.deepEqual(workerAiBindings.rows.map((row) => row.bifrost_customer_id), ["bifrost-alpha", "bifrost-beta"]);
    const workerRole = await worker.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
    assert.equal(workerRole.rows[0].rolsuper, false);
    assert.equal(workerRole.rows[0].rolbypassrls, true);
  } finally {
    await worker?.end();
    await api?.end();
    if (orgIds.length) {
      await admin.query("DELETE FROM tenant_provider_bindings WHERE organization_id = ANY($1::text[])", [orgIds]);
      await admin.query("DELETE FROM tenant_ai_bindings WHERE organization_id = ANY($1::text[])", [orgIds]);
      await admin.query("DELETE FROM tenant_usage_events WHERE organization_id = ANY($1::text[])", [orgIds]);
      await admin.query("DELETE FROM tenant_quotas WHERE organization_id = ANY($1::text[])", [orgIds]);
      await admin.query("DELETE FROM provisioning_jobs WHERE organization_id = ANY($1::text[])", [orgIds]);
      await admin.query("DELETE FROM tenant_audit_events WHERE organization_id = ANY($1::text[])", [orgIds]);
    }
    if (ids.length) await admin.query("DELETE FROM tenant_resources WHERE id = ANY($1::uuid[])", [ids]);
    await admin.end();
  }
});
