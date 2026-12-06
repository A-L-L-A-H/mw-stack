-- Cloud Business tenant data foundation. Run as the cloud_business schema owner.
BEGIN;
CREATE TABLE IF NOT EXISTS tenant_resources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind TEXT NOT NULL CHECK (kind IN ('application', 'database', 'ai_gateway', 'object_storage')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'provisioning', 'ready', 'stopped', 'failed', 'deleting', 'deleted')),
  provider TEXT,
  external_id TEXT,
  configuration JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);
CREATE INDEX IF NOT EXISTS tenant_resources_org_created_idx ON tenant_resources (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tenant_resources_org_status_idx ON tenant_resources (organization_id, status);
ALTER TABLE tenant_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_resources FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_resources_isolation ON tenant_resources;
CREATE POLICY tenant_resources_isolation ON tenant_resources
  USING (organization_id = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id = current_setting('app.current_organization_id', true));

CREATE TABLE IF NOT EXISTS provisioning_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id TEXT NOT NULL,
  resource_id UUID NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('create', 'update', 'start', 'stop', 'restart', 'delete', 'reconcile')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  idempotency_key TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, idempotency_key),
  FOREIGN KEY (organization_id, resource_id) REFERENCES tenant_resources (organization_id, id)
);
CREATE INDEX IF NOT EXISTS provisioning_jobs_queue_idx ON provisioning_jobs (status, created_at) WHERE status IN ('queued', 'failed');
ALTER TABLE provisioning_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE provisioning_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS provisioning_jobs_isolation ON provisioning_jobs;
CREATE POLICY provisioning_jobs_isolation ON provisioning_jobs
  USING (organization_id = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id = current_setting('app.current_organization_id', true));

CREATE TABLE IF NOT EXISTS tenant_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id TEXT NOT NULL,
  actor_subject TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_id UUID,
  request_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('accepted', 'denied', 'succeeded', 'failed')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tenant_audit_org_created_idx ON tenant_audit_events (organization_id, created_at DESC);
ALTER TABLE tenant_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_audit_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_audit_isolation ON tenant_audit_events;
CREATE POLICY tenant_audit_isolation ON tenant_audit_events
  USING (organization_id = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id = current_setting('app.current_organization_id', true));

GRANT USAGE ON SCHEMA public TO cloud_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_resources, provisioning_jobs, tenant_audit_events TO cloud_api;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO cloud_api;
COMMIT;
