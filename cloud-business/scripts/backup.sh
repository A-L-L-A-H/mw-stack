#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

command -v docker >/dev/null 2>&1 || { echo "docker is required" >&2; exit 1; }
[[ -f .env ]] || { echo ".env not found; run install.sh first" >&2; exit 1; }

BACKUP_DIR="${BACKUP_DIR:-$ROOT/backups}"
mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
chmod 700 "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
umask 077

echo "[cloud-business] Dumping PostgreSQL..."
docker compose --env-file .env -f compose.yaml exec -T postgres \
  pg_dump -U cloud_business -d cloud_business | gzip -9 > "$BACKUP_DIR/$STAMP-postgres-cloud-business.sql.gz"
docker compose --env-file .env -f compose.yaml exec -T postgres pg_dump -U logto -d logto | gzip -9 > "$BACKUP_DIR/$STAMP-postgres-logto.sql.gz"

echo "[cloud-business] Archiving active persistent volumes..."
for service in valkey omniroute forgejo prometheus grafana loki nine-router freellmapi garage logto traefik; do
  container="$(docker compose --env-file .env -f compose.yaml ps -q "$service" 2>/dev/null || true)"
  [[ -n "$container" ]] || continue
  while IFS= read -r volume; do
    [[ -n "$volume" ]] || continue
    docker run --rm -v "$volume:/source:ro" -v "$BACKUP_DIR:/backup" alpine:3.21 \
      sh -c 'tar czf "/backup/$1" -C /source .' sh "$STAMP-$service-$volume.tgz"
  done < <(docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{"\n"}}{{end}}{{end}}' "$container")
done

cp .env "$BACKUP_DIR/$STAMP.env"
cp compose.yaml "$BACKUP_DIR/$STAMP-compose.yaml"
cp -a config "$BACKUP_DIR/$STAMP-config"
chmod -R go-rwx "$BACKUP_DIR"
echo "[cloud-business] Local backup written to $BACKUP_DIR"
echo "Copy it to an encrypted off-host destination. This script does not provide off-site replication."
