#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ $# -ne 4 ]]; then
  echo "Usage: $0 <logto-organization-id> <coolify-project-uuid> <coolify-server-uuid> <coolify-environment-uuid>" >&2
  exit 2
fi
if [[ ! -f .env ]]; then
  echo "Run install.sh first; .env is missing." >&2
  exit 1
fi
for value in "$@"; do
  if [[ ! "$value" =~ ^[A-Za-z0-9_-]{2,128}$ ]]; then
    echo "Invalid identifier: identifiers may contain only letters, digits, underscore, and hyphen." >&2
    exit 2
  fi
done

docker compose --env-file .env -f compose.yaml exec -T postgres psql \
  -U cloud_business -d cloud_business -v ON_ERROR_STOP=1 \
  -v organization_id="$1" -v project_uuid="$2" -v server_uuid="$3" -v environment_uuid="$4" \
  -c "INSERT INTO tenant_provider_bindings (organization_id, provider, coolify_project_uuid, coolify_server_uuid, coolify_environment_uuid, created_by) VALUES (:'organization_id', 'coolify', :'project_uuid', :'server_uuid', :'environment_uuid', 'operator') ON CONFLICT (organization_id) DO UPDATE SET provider = EXCLUDED.provider, coolify_project_uuid = EXCLUDED.coolify_project_uuid, coolify_server_uuid = EXCLUDED.coolify_server_uuid, coolify_environment_uuid = EXCLUDED.coolify_environment_uuid, updated_at = now()"

echo "Tenant Coolify binding saved. The organization now has a dedicated project/environment mapping."
