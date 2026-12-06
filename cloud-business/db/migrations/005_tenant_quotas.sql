-- Per-organization resource and AI spend limits. Only the platform operator writes these rows.
BEGIN;
CREATE TABLE IF NOT EXISTS tenant_quotas (
  organization_id TEXT PRIMARY KEY,
  max_applications INTEGER NOT NULL DEFAULT 3 CHECK (max_applications >= 0),
  max_ai_gateways INTEGER NOT NULL DEFAULT 2 CHECK (max_ai_gateways >= 0),
  max_monthly_ai_usd NUMERIC(12,4) NOT NULL DEFAULT 5 CHECK (max_monthly_ai_usd > 0),
  updated_by TEXT NOT NULL DEFAULT 'operator',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE tenant_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_quotas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_quotas_isolation ON tenant_quotas;
CREATE POLICY tenant_quotas_isolation ON tenant_quotas
  USING (organization_id = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id = current_setting('app.current_organization_id', true));
REVOKE ALL ON tenant_quotas FROM cloud_api;
GRANT SELECT ON tenant_quotas TO cloud_api, cloud_worker;
COMMIT;
