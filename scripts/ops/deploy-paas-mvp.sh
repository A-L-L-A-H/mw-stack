#!/usr/bin/env bash
# MoonWitness PaaS MVP — Minimal Single-Command VPS Installer
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/scripts/ops/deploy-paas-mvp.sh | bash -s -- --domain apps.example.com --email ops@example.com
#   ./deploy-paas-mvp.sh --domain apps.example.com --email ops@example.com [--dir /opt/mw-paas] [--no-start]
#
# Environment overrides:
#   MW_STACK_REPO (default: https://github.com/A-L-L-A-H/mw-stack.git)
#   MW_STACK_BRANCH (default: main)
#   MW_IMAGE_REGISTRY (default: ghcr.io/a-l-l-a-h) — unused in paas-minimal (uses GHCR images)
#   MW_IMAGE_TAG (default: latest)
#
# Requirements: Linux VPS with root/sudo, DNS A record for *.domain pointing to VPS IP.

set -euo pipefail

# --- Defaults ---
REPO_URL="${MW_STACK_REPO:-https://github.com/A-L-L-A-H/mw-stack.git}"
BRANCH="${MW_STACK_BRANCH:-main}"
INSTALL_DIR="/opt/mw-paas"
PROFILE="paas-minimal"
DOMAIN=""
EMAIL=""
SKIP_START=0
SUDO=""

# --- Helpers ---
usage() {
  cat <<'EOF'
MoonWitness PaaS MVP Installer

Usage:
  deploy-paas-mvp.sh --domain <domain> [--email <email>] [--dir <path>] [--no-start]

Options:
  --domain <domain>   Public base domain (e.g., apps.example.com). REQUIRED.
                      DNS A @ and CNAME * must point to this VPS IP.
  --email <email>     ACME email for Let's Encrypt (default: ops@<domain>).
  --dir <path>        Install directory (default: /opt/mw-paas).
  --no-start          Configure only; do not start containers.
  -h, --help          Show this help.

Examples:
  curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/scripts/ops/deploy-paas-mvp.sh | bash -s -- --domain apps.example.com
  ./deploy-paas-mvp.sh --domain paas.mydomain.com --email admin@mydomain.com --dir /opt/mw-paas
EOF
}

log()   { printf '[mw-paas] %s\n' "$*"; }
err()   { printf '[mw-paas] ERROR: %s\n' "$*" >&2; }
die()   { err "$*"; exit 1; }
random_secret() { openssl rand -hex "${1:-32}"; }

get_env() {
  local file="$1" key="$2"
  [[ -f "$file" ]] && awk -F= -v wanted="$key" '$1 == wanted { sub(/^[^=]*=/, ""); print; exit }' "$file" || true
}

set_env() {
  local file="$1" key="$2" value="$3" tmp
  $SUDO mkdir -p "$(dirname "$file")"
  tmp="$($SUDO mktemp "${file}.XXXXXX")"
  if $SUDO test -f "$file"; then
    $SUDO awk -v wanted="$key" '$0 !~ ("^" wanted "=") { print }' "$file" > "$tmp"
  fi
  printf '%s=%s\n' "$key" "$value" | $SUDO tee -a "$tmp" >/dev/null
  $SUDO chmod 600 "$tmp"
  $SUDO mv "$tmp" "$file"
}

# --- Parse args ---
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email)  EMAIL="${2:-}"; shift 2 ;;
    --dir)    INSTALL_DIR="${2:-}"; shift 2 ;;
    --no-start) SKIP_START=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) err "Unknown option: $1"; usage >&2; exit 1 ;;
  esac
done

# --- Validate required ---
[[ -n "$DOMAIN" ]] || die "--domain is required (e.g., apps.example.com)"
[[ "$DOMAIN" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?\.)*[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$ ]] || die "Invalid domain format: $DOMAIN"
[[ -n "$EMAIL" ]] || EMAIL="ops@$DOMAIN"
[[ "$EMAIL" =~ ^[^@]+@[^@]+\.[^@]+$ ]] || die "Invalid email format: $EMAIL"

# --- Root/sudo ---
if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  command -v sudo >/dev/null 2>&1 || die "Root privileges or sudo required."
  SUDO="sudo"
fi

# --- Pre-flight checks ---
log "Checking prerequisites..."
for cmd in curl git openssl; do
  command -v "$cmd" >/dev/null 2>&1 || die "Missing required command: $cmd"
done

# DNS sanity check (non-blocking, warn only)
if command -v dig >/dev/null 2>&1; then
  vps_ip=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || curl -fsS --max-time 5 https://ifconfig.me 2>/dev/null || echo "")
  if [[ -n "$vps_ip" ]]; then
    a_records=$(dig +short A "$DOMAIN" 2>/dev/null || true)
    cname_records=$(dig +short CNAME "*"."$DOMAIN" 2>/dev/null || true)
    if [[ "$a_records" != *"$vps_ip"* ]]; then
      log "WARNING: DNS A record for $DOMAIN does not point to this VPS ($vps_ip). Caddy TLS may fail."
    fi
  fi
fi

# --- Install Docker & Compose v2 ---
ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    log "Installing Docker Engine..."
    curl -fsSL https://get.docker.com | $SUDO sh
  fi
  if command -v systemctl >/dev/null 2>&1; then
    $SUDO systemctl enable --now docker
  fi
  if ! docker compose version >/dev/null 2>&1; then
    log "Installing Docker Compose v2 plugin..."
    if command -v apt-get >/dev/null 2>&1; then
      $SUDO apt-get update -y && $SUDO apt-get install -y docker-compose-plugin
    elif command -v dnf >/dev/null 2>&1; then
      $SUDO dnf install -y docker-compose-plugin
    elif command -v yum >/dev/null 2>&1; then
      $SUDO yum install -y docker-compose-plugin
    else
      die "Docker Compose v2 required but package manager not detected."
    fi
  fi
  log "Docker OK: $(docker version --format '{{.Server.Version}}') | Compose: $(docker compose version --short)"
}

# --- Sync mw-stack repo ---
sync_stack() {
  log "Syncing mw-stack to $INSTALL_DIR (branch: $BRANCH)..."
  $SUDO mkdir -p "$(dirname "$INSTALL_DIR")"
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    $SUDO git -C "$INSTALL_DIR" fetch --all --prune
    $SUDO git -C "$INSTALL_DIR" checkout -q "$BRANCH"
    $SUDO git -C "$INSTALL_DIR" reset --hard "origin/$BRANCH"
  else
    $SUDO git clone --depth 1 -b "$BRANCH" "$REPO_URL" "$INSTALL_DIR"
  fi
  [[ -f "$INSTALL_DIR/docker-compose.yml" ]] || die "docker-compose.yml not found after sync"
}

# --- Generate / update .env ---
prepare_env() {
  local env_file="$INSTALL_DIR/.env"
  log "Preparing .env at $env_file..."
  $SUDO mkdir -p "$INSTALL_DIR"
  if ! $SUDO test -f "$env_file"; then
    $SUDO cp "$INSTALL_DIR/.env.example" "$env_file"
  fi

  # Generate or preserve secrets
  local api_secret jwt_secret enc_key pg_pass
  api_secret="$(get_env "$env_file" MW_API_SECRET)"; [[ -n "$api_secret" ]] || api_secret="$(random_secret 32)"
  jwt_secret="$(get_env "$env_file" MW_JWT_SECRET)"; [[ -n "$jwt_secret" ]] || jwt_secret="$(random_secret 32)"
  enc_key="$(get_env "$env_file" MW_ENCRYPTION_KEY)"; [[ -n "$enc_key" ]] || enc_key="$(random_secret 32)"
  pg_pass="$(get_env "$env_file" POSTGRES_PASSWORD)"; [[ -n "$pg_pass" ]] || pg_pass="$(random_secret 24)"

  set_env "$env_file" MW_PROFILE "$PROFILE"
  set_env "$env_file" MW_DOMAIN "$DOMAIN"
  set_env "$env_file" MW_PAAS_BASE_DOMAIN "$DOMAIN"
  set_env "$env_file" MW_ACME_EMAIL "$EMAIL"
  set_env "$env_file" MW_API_SECRET "$api_secret"
  set_env "$env_file" MW_JWT_SECRET "$jwt_secret"
  set_env "$env_file" MW_ENCRYPTION_KEY "$enc_key"
  set_env "$env_file" POSTGRES_PASSWORD "$pg_pass"
  set_env "$env_file" POSTGRES_USER "moonwitness"
  set_env "$env_file" POSTGRES_DB "moonwitness"
  # RID bootstrap secret (optional but useful)
  local rid_bs="$(get_env "$env_file" RID_BOOTSTRAP_SECRET)"
  [[ -n "$rid_bs" ]] || rid_bs="$(random_secret 32)"
  set_env "$env_file" RID_BOOTSTRAP_SECRET "$rid_bs"

  # Caddy on-demand TLS ask token (preserve if already set)
  local caddy_token="$(get_env "$env_file" MW_CADDY_ASK_TOKEN)"
  [[ -n "$caddy_token" ]] || caddy_token="$(random_secret 32)"
  set_env "$env_file" MW_CADDY_ASK_TOKEN "$caddy_token"

  # Dedicated web session signing secret (replaces legacy adminToken-derived key)
  local session_secret="$(get_env "$env_file" MW_SESSION_SECRET)"
  [[ -n "$session_secret" ]] || session_secret="$(random_secret 32)"
  set_env "$env_file" MW_SESSION_SECRET "$session_secret"

  # Image registry default (GHCR)
  local reg="$(get_env "$env_file" MW_IMAGE_REGISTRY)"
  [[ -n "$reg" ]] || reg="ghcr.io/a-l-l-a-h"
  set_env "$env_file" MW_IMAGE_REGISTRY "$reg"

  # Control-plane subnet (used by mw-cp Caddy ask handler)
  local subnet="$(get_env "$env_file" MW_CONTROL_SUBNET)"
  [[ -n "$subnet" ]] || subnet="172.18.0.0/16"
  set_env "$env_file" MW_CONTROL_SUBNET "$subnet"

  $SUDO chmod 600 "$env_file"
  log ".env ready (secrets generated/preserved)."
}

# --- Start the stack ---
start_stack() {
  local compose_files=(-f "$INSTALL_DIR/docker-compose.yml" -f "$INSTALL_DIR/docker-compose.proxy.yml")
  log "Starting PaaS stack (profile: $PROFILE)..."
  $SUDO docker compose "${compose_files[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" pull
  $SUDO docker compose "${compose_files[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" up -d --remove-orphans
  log "Containers started."
}

# --- Health verification ---
verify_health() {
  local compose_files=(-f "$INSTALL_DIR/docker-compose.yml" -f "$INSTALL_DIR/docker-compose.proxy.yml")
  log "Verifying service health..."

  # Wait for mw-cp (control plane) health endpoint
  local retries=60
  local cp_healthy=0
  while [[ $retries -gt 0 ]]; do
    if $SUDO docker compose "${compose_files[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" exec -T mw-cp curl -fsS http://127.0.0.1:4440/healthz >/dev/null 2>&1; then
      cp_healthy=1
      break
    fi
    sleep 2
    retries=$((retries - 1))
  done
  [[ $cp_healthy -eq 1 ]] || die "mw-cp health check failed after 120s"

  # Wait for mw-rid
  retries=30
  local rid_healthy=0
  while [[ $retries -gt 0 ]]; do
    if $SUDO docker compose "${compose_files[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" exec -T mw-rid wget -qO- http://127.0.0.1:4480/health >/dev/null 2>&1; then
      rid_healthy=1
      break
    fi
    sleep 2
    retries=$((retries - 1))
  done
  [[ $rid_healthy -eq 1 ]] || die "mw-rid health check failed after 60s"

  # Verify Caddy is running (port 80/443)
  retries=10
  local caddy_up=0
  while [[ $retries -gt 0 ]]; do
    if $SUDO docker compose "${compose_files[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
      caddy_up=1
      break
    fi
    sleep 2
    retries=$((retries - 1))
  done
  [[ $caddy_up -eq 1 ]] || die "Caddy health check failed"

  log "All core services healthy."
}

# --- Print summary ---
print_summary() {
  local compose_files=(-f "$INSTALL_DIR/docker-compose.yml" -f "$INSTALL_DIR/docker-compose.proxy.yml")
  local token
  token="$($SUDO docker compose "${compose_files[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" \
    exec -T mw-cp mw-cp setup token --regenerate 2>/dev/null | grep -oE '[0-9a-f]{64}' | head -1 || true)"

  cat <<EOF

============================================================
✅  MoonWitness PaaS installed successfully!
============================================================

  1. Open:   https://paas.$DOMAIN/#setup
  2. Paste:  ${token:-<token belum tersedia - jalankan: docker compose exec mw-cp mw-cp setup token --regenerate>}
  3. Register your super user (name, email, password)
  4. Done.

  Token berlaku 10 menit dan hanya bisa dipakai sekali.

DNS Required:
  A     @          → <VPS_PUBLIC_IP>
  CNAME *          → @

Manage stack:
  cd $INSTALL_DIR
  docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile $PROFILE ps
  docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile $PROFILE logs -f

CLI (mwctl):
  $SUDO install -m 0755 $INSTALL_DIR/mwctl /usr/local/bin/mwctl 2>/dev/null || true
  mwctl status
  mwctl backup-all
  mwctl rotate-keys --dry-run

============================================================
EOF
}

# --- Main ---
main() {
  log "MoonWitness PaaS MVP Installer starting..."
  log "Domain: $DOMAIN | Email: $EMAIL | Dir: $INSTALL_DIR | Profile: $PROFILE"

  ensure_docker
  sync_stack
  prepare_env

  if [[ "$SKIP_START" -eq 0 ]]; then
    start_stack
    verify_health
    print_summary
  else
    log "Skipped container start (--no-start). Run manually:"
    log "  cd $INSTALL_DIR && docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile $PROFILE up -d"
  fi
}

main "$@"