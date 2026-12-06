#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
[[ -f .env ]] || { echo ".env missing; run install.sh first" >&2; exit 1; }
docker compose --env-file .env -f compose.yaml ps
echo
echo "Listening admin endpoints (loopback only):"
for item in "Console:3005" "Logto auth:3011" "Logto admin:3012" "Forgejo:3000" "Grafana:3001" "OmniRoute:20129" "Prometheus:9090" "Loki:3100" "9Router:20128" "FreeLLMAPI:3002" "Garage S3:3900"; do
  name="${item%%:*}"
  port="${item##*:}"
  if curl -fsS --max-time 2 "http://127.0.0.1:$port" >/dev/null 2>&1; then
    printf "  OK   %s (%s)\n" "$name" "$port"
  else
    printf "  INFO %s (%s) — no generic HTTP response; inspect container health/logs\n" "$name" "$port"
  fi
done

echo
echo "OmniRoute inference bridge authentication:"
if docker compose --env-file .env -f compose.yaml exec -T omniroute node -e 'fetch("http://127.0.0.1:20129/v1/models").then((r) => process.exit([401, 403].includes(r.status) ? 0 : 1)).catch(() => process.exit(1))'; then
  echo "  OK   anonymous inference requests are rejected"
else
  echo "  FAIL anonymous inference request was not rejected; keep AI_PROVISIONING_ENABLED=false" >&2
  exit 1
fi
