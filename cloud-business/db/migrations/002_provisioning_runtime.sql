-- Provider binding and durable provisioning retry metadata.
BEGIN;
CREATE TABLE IF NOT EXISTS tenant_provider_bindings (
  organization_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('coolify')),
  coolify_project_uuid TEXT NOT NULL,
  coolify_server_uuid TEXT NOT NULL,
  coolify_environment_uuid TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE tenant_provider_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_provider_bindings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_provider_bindings_isolation ON tenant_provider_bindings;
CREATE POLICY tenant_provider_bindings_isolation ON tenant_provider_bindings
  USING (organization_id = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id = current_setting('app.current_organization_id', true));

ALTER TABLE provisioning_jobs
  ADD COLUMN IF NOT EXISTS available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;

GRANT SELECT ON tenant_provider_bindings TO cloud_api;
GRANT USAGE ON SCHEMA public TO cloud_worker;
GRANT SELECT, INSERT, UPDATE ON tenant_resources, provisioning_jobs, tenant_audit_events, tenant_provider_bindings TO cloud_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cloud_worker;
COMMIT;
