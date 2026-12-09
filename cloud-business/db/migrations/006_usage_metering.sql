-- Metered OmniRoute API-key usage events. Content is never stored here.
BEGIN;
CREATE TABLE IF NOT EXISTS tenant_usage_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id TEXT NOT NULL,
  resource_id UUID REFERENCES tenant_resources(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  quantity NUMERIC(20,6) NOT NULL DEFAULT 1,
  unit TEXT NOT NULL,
  amount_usd NUMERIC(20,8) NOT NULL DEFAULT 0,
  occurred_at TIMESTAMPTZ NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source, source_event_id)
);
CREATE INDEX IF NOT EXISTS tenant_usage_events_org_time_idx
  ON tenant_usage_events (organization_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS tenant_usage_events_resource_time_idx
  ON tenant_usage_events (resource_id, occurred_at DESC);
ALTER TABLE tenant_usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_usage_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_usage_events_isolation ON tenant_usage_events;
CREATE POLICY tenant_usage_events_isolation ON tenant_usage_events
  USING (organization_id = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id = current_setting('app.current_organization_id', true));
REVOKE ALL ON tenant_usage_events FROM cloud_api;
GRANT SELECT ON tenant_usage_events TO cloud_api;
GRANT SELECT, INSERT, UPDATE ON tenant_usage_events TO cloud_worker;
CREATE TABLE IF NOT EXISTS tenant_usage_sync_state (
  source TEXT PRIMARY KEY,
  last_window_end TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON tenant_usage_sync_state FROM cloud_api;
GRANT SELECT, INSERT, UPDATE ON tenant_usage_sync_state TO cloud_worker;
COMMIT;
