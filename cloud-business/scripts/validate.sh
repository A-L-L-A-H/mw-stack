#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

for bin in docker openssl; do
  command -v "$bin" >/dev/null 2>&1 || { echo "missing $bin" >&2; exit 1; }
done
docker compose version >/dev/null

tmp_env="$(mktemp)"
garage_config_created=0
cleanup() {
  rm -f "$tmp_env"
  if [[ "$garage_config_created" -eq 1 ]]; then rm -f config/garage.toml; fi
}
trap cleanup EXIT
cp .env.example "$tmp_env"
set_secret() {
  local key="$1" value="$2"
  sed -i "s|^${key}=.*|${key}=${value}|" "$tmp_env"
}
set_secret POSTGRES_PASSWORD "$(openssl rand -hex 32)"
set_secret LOGTO_DB_PASSWORD "$(openssl rand -hex 32)"
set_secret CLOUD_API_INTERNAL_TOKEN "$(openssl rand -hex 32)"
set_secret CLOUD_API_DB_PASSWORD "$(openssl rand -hex 32)"
set_secret CLOUD_WORKER_DB_PASSWORD "$(openssl rand -hex 32)"
set_secret BIFROST_ADMIN_PASSWORD "$(openssl rand -hex 24)"
set_secret BIFROST_ENCRYPTION_KEY "$(openssl rand -hex 32)"
set_secret BIFROST_KEY_ENCRYPTION_KEY "$(openssl rand -hex 32)"
set_secret DEFAULT_MAX_APPLICATIONS "3"
set_secret DEFAULT_MAX_AI_GATEWAYS "2"
set_secret DEFAULT_AI_MONTHLY_BUDGET_USD "5"
set_secret VALKEY_PASSWORD "$(openssl rand -hex 32)"
set_secret GRAFANA_ADMIN_PASSWORD "$(openssl rand -hex 24)"
set_secret NINE_ROUTER_JWT_SECRET "$(openssl rand -hex 32)"
set_secret NINE_ROUTER_INITIAL_PASSWORD "$(openssl rand -hex 24)"
set_secret FREELLMAPI_ENCRYPTION_KEY "$(openssl rand -hex 32)"
set_secret WOODPECKER_AGENT_SECRET "$(openssl rand -hex 32)"
set_secret GARAGE_RPC_SECRET "$(openssl rand -hex 32)"
set_secret GARAGE_ADMIN_TOKEN "$(openssl rand -hex 32)"
set_secret GARAGE_METRICS_TOKEN "$(openssl rand -hex 32)"
set_secret GARAGE_DEFAULT_ACCESS_KEY "$(openssl rand -hex 10)"
set_secret GARAGE_DEFAULT_SECRET_KEY "$(openssl rand -hex 32)"

# Render the same Garage configuration shape as install.sh without retaining secrets.
if [[ ! -f config/garage.toml ]]; then garage_config_created=1; fi
if [[ "$garage_config_created" -eq 1 ]]; then
cat > config/garage.toml <<'EOF'
metadata_dir = "/var/lib/garage/meta"
data_dir = "/var/lib/garage/data"
db_engine = "sqlite"
replication_factor = 1
rpc_bind_addr = "0.0.0.0:3901"
rpc_public_addr = "127.0.0.1:3901"
rpc_secret = "validation-only"
[s3_api]
s3_region = "garage"
api_bind_addr = "0.0.0.0:3900"
root_domain = ".s3.garage.localhost"
[admin]
api_bind_addr = "0.0.0.0:3903"
admin_token = "validation-only"
metrics_token = "validation-only"
metrics_require_token = true
EOF
fi

bash -n install.sh
bash -n scripts/validate.sh
bash -n scripts/backup.sh
bash -n scripts/doctor.sh
node -e "JSON.parse(require(\x27node:fs\x27).readFileSync(\x27config/bifrost.json\x27, \x27utf8\x27))"
bash -n scripts/bind-tenant-provider.sh
bash -n scripts/set-tenant-quota.sh
node --check apps/api/src/server.js
docker compose --profile "*" --env-file "$tmp_env" -f compose.yaml config -q
echo "Cloud Business Compose validation passed."
