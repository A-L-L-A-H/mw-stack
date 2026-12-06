-- Per-tenant Bifrost customer mapping. Worker-only access; customer API never sees Bifrost admin IDs.
BEGIN;
CREATE TABLE IF NOT EXISTS tenant_ai_bindings (
  organization_id TEXT PRIMARY KEY,
  bifrost_customer_id TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE tenant_ai_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_ai_bindings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_ai_bindings_isolation ON tenant_ai_bindings;
CREATE POLICY tenant_ai_bindings_isolation ON tenant_ai_bindings
  USING (organization_id = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id = current_setting('app.current_organization_id', true));
REVOKE ALL ON tenant_ai_bindings FROM cloud_api;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM cloud_api;
GRANT SELECT, INSERT, UPDATE ON tenant_ai_bindings TO cloud_worker;
COMMIT;
