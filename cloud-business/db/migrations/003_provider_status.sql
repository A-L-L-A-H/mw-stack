-- Preserve the upstream runtime state separately from Cloud Business lifecycle state.
BEGIN;
ALTER TABLE tenant_resources ADD COLUMN IF NOT EXISTS provider_status TEXT;
COMMIT;
