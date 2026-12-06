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
