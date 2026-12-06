#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

for bin in docker openssl; do
  command -v "$bin" >/dev/null 2>&1 || {
    echo "[cloud-business] Missing prerequisite: $bin" >&2
    exit 1
  }
done

docker compose version >/dev/null 2>&1 || {
  echo "[cloud-business] Docker Compose v2 is required." >&2
  exit 1
}

if [[ ! -f .env ]]; then
  cp .env.example .env
  set_secret() {
    local key="$1" value="$2"
    sed -i "s|^${key}=.*|${key}=${value}|" .env
  }
  set_secret POSTGRES_PASSWORD "$(openssl rand -hex 32)"
  set_secret LOGTO_DB_PASSWORD "$(openssl rand -hex 32)"
  set_secret VALKEY_PASSWORD "$(openssl rand -hex 32)"
  set_secret GRAFANA_ADMIN_PASSWORD "$(openssl rand -hex 24)"
  set_secret NINE_ROUTER_JWT_SECRET "$(openssl rand -hex 32)"
  set_secret NINE_ROUTER_INITIAL_PASSWORD "$(openssl rand -hex 24)"
  set_secret FREELLMAPI_ENCRYPTION_KEY "$(openssl rand -hex 32)"
  set_secret GARAGE_RPC_SECRET "$(openssl rand -hex 32)"
  set_secret GARAGE_ADMIN_TOKEN "$(openssl rand -hex 32)"
  set_secret GARAGE_METRICS_TOKEN "$(openssl rand -hex 32)"
  set_secret GARAGE_DEFAULT_ACCESS_KEY "$(openssl rand -hex 10)"
  set_secret GARAGE_DEFAULT_SECRET_KEY "$(openssl rand -hex 32)"
  set_secret WOODPECKER_AGENT_SECRET "$(openssl rand -hex 32)"
  set_secret LOGTO_COOKIE_SECRET "$(openssl rand -hex 32)"
  chmod 600 .env
  echo "[cloud-business] Generated .env and cryptographic secrets."
else
  chmod 600 .env
  echo "[cloud-business] Preserving existing .env."
fi


# Upgrade older .env files in place without overwriting existing credentials.
ensure_env_value() {
  local key="$1" value="$2"
  if grep -q "^${key}=" .env; then
    if ! grep -q "^${key}=[^[:space:]]" .env; then
      sed -i "s|^${key}=.*|${key}=${value}|" .env
    fi
  else
    printf '%s=%s\n' "$key" "$value" >> .env
  fi
}
ensure_env_value LOGTO_COOKIE_SECRET "$(openssl rand -hex 32)"
ensure_env_value CLOUD_API_INTERNAL_TOKEN "$(openssl rand -hex 32)"
ensure_env_value CLOUD_API_DB_PASSWORD "$(openssl rand -hex 32)"
ensure_env_value CLOUD_WORKER_DB_PASSWORD "$(openssl rand -hex 32)"
ensure_env_value COOLIFY_BASE_URL ""
ensure_env_value COOLIFY_WRITE_API_TOKEN ""
ensure_env_value PROVISIONING_ENABLED "false"
ensure_env_value GIT_HOST_ALLOWLIST "github.com,gitlab.com,codeberg.org"
ensure_env_value OMNIROUTE_BASE_URL "http://omniroute:20128"
ensure_env_value OMNIROUTE_MANAGEMENT_TOKEN ""
ensure_env_value OMNIROUTE_ALLOWED_MODELS_JSON "'[]'"
ensure_env_value OMNIROUTE_DEFAULT_REQUEST_LIMIT "60"
ensure_env_value OMNIROUTE_KEY_ENCRYPTION_KEY "$(openssl rand -hex 32)"
ensure_env_value OMNIROUTE_INITIAL_PASSWORD "$(openssl rand -hex 24)"
ensure_env_value OMNIROUTE_WS_BRIDGE_SECRET "$(openssl rand -hex 32)"
ensure_env_value OMNIROUTE_MEMORY_MB "1024"
ensure_env_value AI_PROVISIONING_ENABLED "false"
ensure_env_value AI_PUBLIC_ENABLED "false"
ensure_env_value AI_DOMAIN "ai.example.com"
ensure_env_value AI_PUBLIC_BASE_URL "https://ai.example.com"
ensure_env_value DEFAULT_MAX_APPLICATIONS "3"
ensure_env_value DEFAULT_MAX_AI_GATEWAYS "2"
ensure_env_value DEFAULT_AI_MONTHLY_BUDGET_USD "5"
ensure_env_value LOGTO_ISSUER "https://auth.example.com/oidc"
ensure_env_value LOGTO_API_RESOURCE "https://api.example.com"
ensure_env_value LOGTO_JWKS_URI "https://auth.example.com/oidc/jwks"
ensure_env_value LOGTO_DB_PASSWORD "$(openssl rand -hex 32)"
ensure_env_value LOGTO_ENDPOINT "https://auth.example.com"
ensure_env_value LOGTO_ADMIN_ENDPOINT "http://127.0.0.1:3012"
ensure_env_value CONSOLE_BASE_URL "https://console.example.com"
ensure_env_value LOGTO_DOMAIN "auth.example.com"
ensure_env_value CONSOLE_DOMAIN "console.example.com"
ensure_env_value ACME_EMAIL "admin@example.com"
ensure_env_value LOGTO_APP_ID ""
ensure_env_value LOGTO_APP_SECRET ""
sed -i '/^MW_RID_ISSUER=/d; /^BIFROST_/d' .env
chmod 600 .env
# Garage reads a TOML file, so render its node-local secrets from the protected .env.
set -a
source .env
set +a
if [[ "$PROVISIONING_ENABLED" == "true" && ( -z "$COOLIFY_WRITE_API_TOKEN" || -z "$COOLIFY_BASE_URL" ) ]]; then
  echo "[cloud-business] Application provisioning requires COOLIFY_BASE_URL and COOLIFY_WRITE_API_TOKEN." >&2
  exit 1
fi
if [[ "$AI_PROVISIONING_ENABLED" == "true" ]]; then
  if [[ -z "$OMNIROUTE_MANAGEMENT_TOKEN" || -z "$OMNIROUTE_KEY_ENCRYPTION_KEY" ]]; then
    echo "[cloud-business] AI provisioning requires an OmniRoute management access token and credential encryption key." >&2
    exit 1
  fi
  if ! node -e 'const models = JSON.parse(process.argv[1]); if (!Array.isArray(models) || models.length === 0 || models.some((model) => typeof model !== "string" || !model.trim())) process.exit(1)' "$OMNIROUTE_ALLOWED_MODELS_JSON"; then
    echo "[cloud-business] AI provisioning requires OMNIROUTE_ALLOWED_MODELS_JSON with an explicit non-empty model allowlist." >&2
    exit 1
  fi
fi
cat > config/garage.toml <<EOF
metadata_dir = "/var/lib/garage/meta"
data_dir = "/var/lib/garage/data"
db_engine = "sqlite"
replication_factor = 1
rpc_bind_addr = "0.0.0.0:3901"
rpc_public_addr = "127.0.0.1:3901"
rpc_secret = "$GARAGE_RPC_SECRET"

[s3_api]
s3_region = "garage"
api_bind_addr = "0.0.0.0:3900"
root_domain = ".s3.garage.localhost"

[admin]
api_bind_addr = "0.0.0.0:3903"
admin_token = "$GARAGE_ADMIN_TOKEN"
metrics_token = "$GARAGE_METRICS_TOKEN"
metrics_require_token = true
EOF
chmod 600 config/garage.toml

# Traefik owns public ingress on this node; fail before changing anything if occupied.
if command -v ss >/dev/null 2>&1; then
  for port in 80 443 3000 3001 3002 3005 3011 3012 3100 3900 3903 4400 9090 20128 20129; do
    if ss -H -ltn "( sport = :$port )" | grep -q .; then
      echo "[cloud-business] Port $port is already listening. Stop the existing ingress or install this stack on a dedicated node." >&2
      exit 1
    fi
  done
fi

docker compose --env-file .env -f compose.yaml config -q
# Bring up the shared PostgreSQL engine first. Logto gets its own database on the same server.
docker compose --env-file .env -f compose.yaml up -d postgres
for attempt in $(seq 1 60); do
  if docker compose --env-file .env -f compose.yaml exec -T postgres pg_isready -U cloud_business -d cloud_business >/dev/null 2>&1; then
    break
  fi
  if [[ "$attempt" -eq 60 ]]; then
    echo "[cloud-business] PostgreSQL did not become ready." >&2
    exit 1
  fi
  sleep 2
done
if ! docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -tAc "SELECT 1 FROM pg_roles WHERE rolname='logto'" | grep -q 1; then
  docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -v ON_ERROR_STOP=1 -c "CREATE ROLE logto LOGIN PASSWORD '$LOGTO_DB_PASSWORD'"
else
  docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -v ON_ERROR_STOP=1 -c "ALTER ROLE logto WITH LOGIN PASSWORD '$LOGTO_DB_PASSWORD'"
fi
if ! docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -tAc "SELECT 1 FROM pg_database WHERE datname='logto'" | grep -q 1; then
  docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -v ON_ERROR_STOP=1 -c "CREATE DATABASE logto OWNER logto"
else
  docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -v ON_ERROR_STOP=1 -c "ALTER DATABASE logto OWNER TO logto"
fi

# Provision separate API and worker roles. Only the isolated worker receives BYPASSRLS.
docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -v ON_ERROR_STOP=1 -c "CREATE ROLE cloud_api LOGIN" || true
docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -v api_password="$CLOUD_API_DB_PASSWORD" -v ON_ERROR_STOP=1 -c "ALTER ROLE cloud_api WITH LOGIN PASSWORD :'api_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS"
docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -v ON_ERROR_STOP=1 -c "CREATE ROLE cloud_worker LOGIN" || true
docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -v worker_password="$CLOUD_WORKER_DB_PASSWORD" -v ON_ERROR_STOP=1 -c "ALTER ROLE cloud_worker WITH LOGIN PASSWORD :'worker_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS"
for migration in db/migrations/*.sql; do
  docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d cloud_business -v ON_ERROR_STOP=1 -f /dev/stdin < "$migration"
done

# Seed Logto only once, then apply forward-compatible schema alterations on every install/upgrade.
if [[ "$(docker compose --env-file .env -f compose.yaml exec -T postgres psql -U cloud_business -d logto -tAc "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public')")" != "t" ]]; then
  docker compose --env-file .env -f compose.yaml run --rm --no-deps logto npm run cli db seed -- --swe
fi
docker compose --env-file .env -f compose.yaml run --rm --no-deps -e CI=true logto npm run alteration deploy latest

# Install official Logto connectors into the persistent shared connector directory.
docker compose --env-file .env -f compose.yaml run --rm --no-deps logto sh -c 'if [ -z "$(ls -A /etc/logto/packages/core/connectors 2>/dev/null)" ]; then npm run cli connector add -- --official; fi'

docker compose --profile ai-dev --profile ai-free --profile storage --env-file .env -f compose.yaml pull --ignore-buildable
docker compose --profile ai-dev --profile ai-free --profile storage --env-file .env -f compose.yaml up -d --build
if [[ "$PROVISIONING_ENABLED" == "true" || "$AI_PROVISIONING_ENABLED" == "true" ]]; then
  docker compose --profile provisioning --env-file .env -f compose.yaml up -d --build cloud-worker
fi

echo
echo "[cloud-business] Cloud Console and infrastructure services started."
echo "Admin interfaces are bound to 127.0.0.1; use SSH port forwarding."
echo "Console:    http://127.0.0.1:${CLOUD_CONSOLE_PORT:-3005}"
echo "API:        http://127.0.0.1:${CLOUD_API_PORT:-4400}/health"
echo "OmniRoute:  http://127.0.0.1:${OMNIROUTE_PORT:-20129}"
echo "Forgejo:    http://127.0.0.1:${FORGEJO_HTTP_PORT:-3000}"
echo "Grafana:    http://127.0.0.1:${GRAFANA_PORT:-3001}"
echo "Prometheus: http://127.0.0.1:${PROMETHEUS_PORT:-9090}"
echo "Loki:       http://127.0.0.1:${LOKI_PORT:-3100}"
echo "9Router:   http://127.0.0.1:${NINE_ROUTER_PORT:-20128}"
echo "FreeLLMAPI:http://127.0.0.1:${FREELLMAPI_PORT:-3002}"
echo "Garage S3: http://127.0.0.1:3900"
echo
echo "Read generated admin credentials from the protected .env file."
echo
echo "Logto auth: http://127.0.0.1:${LOGTO_HTTP_PORT:-3011}"
echo "Logto admin: http://127.0.0.1:${LOGTO_ADMIN_PORT:-3012}"
echo "Next: set public HTTPS domains, configure Logto email/password + SMTP connector, and create the Cloud Business OIDC app."
