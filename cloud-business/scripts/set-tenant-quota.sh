#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ $# -ne 4 ]]; then
  echo "Usage: $0 <logto-organization-id> <max-applications> <max-ai-gateways> <monthly-ai-budget-usd>" >&2
  exit 2
fi
if [[ ! -f .env ]]; then
  echo "Run install.sh first; .env is missing." >&2
  exit 1
fi
if [[ ! "$1" =~ ^[A-Za-z0-9_-]{2,128}$ || ! "$2" =~ ^[0-9]{1,4}$ || ! "$3" =~ ^[0-9]{1,4}$ || ! "$4" =~ ^[0-9]{1,6}([.][0-9]{1,4})?$ ]]; then
  echo "Invalid quota values." >&2
  exit 2
fi
if ! awk -v value="$4" 'BEGIN { exit !(value > 0) }'; then
  echo "Monthly AI budget must be greater than zero." >&2
  exit 2
fi

docker compose --env-file .env -f compose.yaml exec -T postgres psql \
  -U cloud_business -d cloud_business -v ON_ERROR_STOP=1 \
  -v organization_id="$1" -v max_applications="$2" -v max_ai_gateways="$3" -v monthly_ai_budget="$4" \
  -c "WITH updated AS (INSERT INTO tenant_quotas (organization_id, max_applications, max_ai_gateways, max_monthly_ai_usd, updated_by) VALUES (:'organization_id', :'max_applications'::int, :'max_ai_gateways'::int, :'monthly_ai_budget'::numeric, 'operator') ON CONFLICT (organization_id) DO UPDATE SET max_applications = EXCLUDED.max_applications, max_ai_gateways = EXCLUDED.max_ai_gateways, max_monthly_ai_usd = EXCLUDED.max_monthly_ai_usd, updated_by = 'operator', updated_at = now() RETURNING *) INSERT INTO tenant_audit_events (organization_id, actor_subject, action, outcome, metadata) SELECT organization_id, 'operator', 'quota.update', 'succeeded', jsonb_build_object('maxApplications', max_applications, 'maxAiGateways', max_ai_gateways, 'maxMonthlyAiUsd', max_monthly_ai_usd) FROM updated"

echo "Tenant quotas updated."
