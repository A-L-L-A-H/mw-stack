-- OmniRoute is a shared router instance; each customer AI resource owns a separate inference API key.
-- The actual key ID is stored on tenant_resources.external_id; plaintext is stored only as an encrypted credential.
BEGIN;
CREATE TABLE IF NOT EXISTS tenant_ai_bindings (
  organization_id TEXT PRIMARY KEY,
  omniroute_instance_id TEXT NOT NULL DEFAULT 'default',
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
