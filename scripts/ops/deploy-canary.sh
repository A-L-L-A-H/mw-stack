#!/usr/bin/env bash
set -euo pipefail

STACK_DIR="${MW_STACK_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
PROFILE="${MW_PROFILE:-business}"
DRY_RUN=0
LOCAL_TAR=""
ROLLBACK=0
SOAK_SEC="${MW_CANARY_SOAK_SEC:-30}"

usage() { cat <<'EOF'
Usage: deploy-canary.sh [--profile <profile>] [--tar <archive.tar.gz>] [--soak <seconds>] [--rollback] [--dry-run]
Deploy a canary image bundle, verify health, and roll back on failure.
EOF
}
while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile|-p) PROFILE="${2:?profile required}"; shift 2;;
    --tar|--local-tar) LOCAL_TAR="${2:?archive required}"; shift 2;;
    --soak|--soak-seconds) SOAK_SEC="${2:?seconds required}"; shift 2;;
    --rollback) ROLLBACK=1; shift;;
    --dry-run) DRY_RUN=1; shift;;
    -h|--help) usage; exit 0;;
    *) echo "[canary] ERROR: unknown option: $1" >&2; usage >&2; exit 1;;
  esac
done
cd "$STACK_DIR"
if [[ -n "$LOCAL_TAR" && ! -f "$LOCAL_TAR" ]]; then echo "[canary] ERROR: archive not found: $LOCAL_TAR" >&2; exit 1; fi
restore_snapshot() {
  local snapshot="$1"
  if [[ ! -s "$snapshot" ]]; then
    echo "[canary] ERROR: digest snapshot is missing or empty: $snapshot" >&2
    return 1
  fi
  while IFS='|' read -r image digest; do
    [[ -z "$image" || -z "$digest" ]] && continue
    [[ "$digest" == sha256:* ]] || { echo "[canary] ERROR: invalid digest for $image: $digest" >&2; return 1; }
    echo "[canary] Restoring $image to $digest."
    docker image tag "${image}@${digest}" "$image"
  done < "$snapshot"
  docker compose --profile "$PROFILE" up -d --force-recreate --remove-orphans
}

SNAPSHOT="${MW_CANARY_DIGEST_SNAPSHOT:-$STACK_DIR/.canary-digests-before}"
if [[ "$ROLLBACK" == 1 ]]; then
  echo "[canary] Rolling back profile ${PROFILE}."
  (( DRY_RUN )) || restore_snapshot "$SNAPSHOT"
  exit 0
fi
if (( DRY_RUN )); then
  echo "[canary] [dry-run] profile=${PROFILE} soak=${SOAK_SEC}s"
  [[ -n "$LOCAL_TAR" ]] && echo "[canary] [dry-run] Would load local archive: $LOCAL_TAR"
  echo "[canary] [dry-run] Would snapshot digests, deploy canary, verify fleet, and roll back on failure."
  exit 0
fi
if [[ -n "$LOCAL_TAR" ]]; then gzip -dc "$LOCAL_TAR" | docker load; fi
SNAPSHOT="${MW_CANARY_DIGEST_SNAPSHOT:-$STACK_DIR/.canary-digests-before}"
docker compose --profile "$PROFILE" config --images | sort -u | while read -r image; do
  digest="$(docker image inspect --format '{{index .RepoDigests 0}}' "$image" 2>/dev/null || true)"
  [[ "$digest" == *@sha256:* ]] || { echo "[canary] ERROR: no immutable digest for $image" >&2; exit 1; }
  printf '%s|%s\n' "$image" "${digest##*@}"
done > "$SNAPSHOT"
[[ -s "$SNAPSHOT" ]] || { echo "[canary] ERROR: digest snapshot is empty" >&2; exit 1; }
docker compose --profile "$PROFILE" up -d --force-recreate --remove-orphans
if ! bash "$STACK_DIR/scripts/ci/verify-fleet.sh" --soak "$SOAK_SEC"; then
  echo "[canary] Health verification failed, rolling back." >&2
  restore_snapshot "$SNAPSHOT" || { echo "[canary] ERROR: digest rollback failed." >&2; exit 1; }
  exit 1
fi
echo "[canary] Canary deployment healthy."
