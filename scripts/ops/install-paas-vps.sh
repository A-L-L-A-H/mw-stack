#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${MW_STACK_REPO:-https://github.com/A-L-L-A-H/mw-stack.git}"
INSTALL_DIR="${MW_STACK_DIR:-/opt/mw-stack}"
PROFILE="${MW_PROFILE:-business}"
SKIP_START="${MW_SKIP_START:-0}"
BASE_DOMAIN="${MW_PAAS_BASE_DOMAIN:-${MW_DOMAIN:-}}"
PUBLIC_PORT="${MW_PUBLIC_PORT:-8000}"
MESH_IPV4="${MW_MESH_IPV4:-10.144.0.1}"
MESH_HOSTNAME="${MW_MESH_HOSTNAME:-$(hostname -s 2>/dev/null || echo mw-stack-vps)}"
ETC_DIR="${MW_ETC_DIR:-/etc/moonwitness}"
DATA_DIR="${MW_DATA_DIR:-/var/lib/moonwitness}"
MESH_NAME="${MW_MESH_NETWORK_NAME:-mw-mesh}"
MESH_SECRET="${MW_MESH_NETWORK_SECRET:-}"

usage() {
  cat <<'EOF'
MoonWitness standalone-first PaaS VPS installer for mw-stack

Usage: install-paas-vps.sh [--domain DOMAIN] [--profile business|full] [--dir PATH] [--public-port PORT] [--no-start]

Environment: MW_PAAS_BASE_DOMAIN, MW_MESH_IPV4, MW_MESH_HOSTNAME, MW_STACK_REPO, MW_IMAGE_REGISTRY, MW_IMAGE_TAG.
EOF
}

while (($#)); do
  case "$1" in
    --domain) BASE_DOMAIN="${2:?--domain requires a value}"; shift 2 ;;
    --profile) PROFILE="${2:?--profile requires a value}"; shift 2 ;;
    --dir) INSTALL_DIR="${2:?--dir requires a path}"; STACK_DIR="$INSTALL_DIR"; shift 2 ;;
    --public-port) PUBLIC_PORT="${2:?--public-port requires a value}"; shift 2 ;;
    --no-start) SKIP_START=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[mw-paas] Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

case "$PROFILE" in business|full) ;; *) echo "[mw-paas] Profile must be business or full." >&2; exit 1 ;; esac
if [[ -n "$BASE_DOMAIN" && ! "$BASE_DOMAIN" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?\.)*[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$ ]]; then
  echo "[mw-paas] Invalid base domain: $BASE_DOMAIN" >&2
  exit 1
fi
if [[ ! "$PUBLIC_PORT" =~ ^[0-9]{1,5}$ ]] || ((PUBLIC_PORT < 1 || PUBLIC_PORT > 65535)); then
  echo "[mw-paas] Public port must be between 1 and 65535." >&2
  exit 1
fi

SUDO=""
if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  command -v sudo >/dev/null 2>&1 || { echo "[mw-paas] Root or sudo is required." >&2; exit 1; }
  SUDO=sudo
fi

log() { printf '[mw-paas] %s\n' "$*"; }
random_secret() { openssl rand -hex "${1:-32}"; }
get_env() {
  local file="$1" key="$2"
  [[ -f "$file" ]] && awk -F= -v wanted="$key" '$1 == wanted { sub(/^[^=]*=/, ""); print; exit }' "$file" || true
}
set_env() {
  local file="$1" key="$2" value="$3" temporary
  $SUDO mkdir -p "$(dirname "$file")"
  temporary="$($SUDO mktemp "${file}.XXXXXX")"
  if $SUDO test -f "$file"; then
    $SUDO awk -v wanted="$key" '$0 !~ ("^" wanted "=") { print }' "$file" > "$temporary"
  fi
  printf '%s=%s\n' "$key" "$value" | $SUDO tee -a "$temporary" >/dev/null
  $SUDO chmod 600 "$temporary"
  $SUDO mv "$temporary" "$file"
}
ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    log 'Installing Docker Engine.'
    curl -fsSL https://get.docker.com | $SUDO sh
  fi
  if command -v systemctl >/dev/null 2>&1; then $SUDO systemctl enable --now docker; fi
  docker compose version >/dev/null 2>&1 || { echo '[mw-paas] Docker Compose v2 is required.' >&2; exit 1; }
  command -v openssl >/dev/null 2>&1 || { echo '[mw-paas] openssl is required.' >&2; exit 1; }
  command -v git >/dev/null 2>&1 || { echo '[mw-paas] git is required.' >&2; exit 1; }
}
sync_stack() {
  local branch="${MW_STACK_BRANCH:-main}"
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    log "Updating stack source in $INSTALL_DIR (branch: $branch)."
    $SUDO git -C "$INSTALL_DIR" fetch --all --prune
    $SUDO git -C "$INSTALL_DIR" checkout -q "$branch"
    $SUDO git -C "$INSTALL_DIR" reset --hard "origin/$branch"
  else
    log "Cloning $REPO_URL into $INSTALL_DIR (branch: $branch)."
    $SUDO mkdir -p "$(dirname "$INSTALL_DIR")"
    $SUDO git clone --depth 1 -b "$branch" "$REPO_URL" "$INSTALL_DIR"
  fi
  [[ -f "$INSTALL_DIR/docker-compose.yml" ]] || { echo '[mw-paas] docker-compose.yml missing after source sync.' >&2; exit 1; }
}
prepare_env() {
  local env_file="$INSTALL_DIR/.env"
  $SUDO mkdir -p "$INSTALL_DIR"
  if ! $SUDO test -f "$env_file"; then
    $SUDO cp "$INSTALL_DIR/.env.example" "$env_file"
  fi
  local api_secret jwt_secret encryption_key postgres_password postgres_user postgres_database
  api_secret="$(get_env "$env_file" MW_API_SECRET)"; [[ -n "$api_secret" ]] || api_secret="$(random_secret 32)"
  jwt_secret="$(get_env "$env_file" MW_JWT_SECRET)"; [[ -n "$jwt_secret" ]] || jwt_secret="$(random_secret 32)"
  encryption_key="$(get_env "$env_file" MW_ENCRYPTION_KEY)"; [[ -n "$encryption_key" ]] || encryption_key="$(random_secret 32)"
  postgres_password="$(get_env "$env_file" POSTGRES_PASSWORD)"; [[ -n "$postgres_password" ]] || postgres_password="$(random_secret 24)"
  postgres_user="$(get_env "$env_file" POSTGRES_USER)"
  postgres_database="$(get_env "$env_file" POSTGRES_DB)"
  MESH_SECRET="$(get_env "$env_file" MW_MESH_NETWORK_SECRET)"; [[ -n "$MESH_SECRET" ]] || MESH_SECRET="$(random_secret 32)"
  MESH_NAME="$(get_env "$env_file" MW_MESH_NETWORK_NAME)"; [[ -n "$MESH_NAME" ]] || MESH_NAME="mw-mesh-$(random_secret 4)"
  set_env "$env_file" MW_PROFILE "$PROFILE"
  set_env "$env_file" MW_API_SECRET "$api_secret"
  set_env "$env_file" MW_JWT_SECRET "$jwt_secret"
  set_env "$env_file" MW_ENCRYPTION_KEY "$encryption_key"
  set_env "$env_file" POSTGRES_PASSWORD "$postgres_password"
  set_env "$env_file" POSTGRES_USER "${postgres_user:-moonwitness}"
  set_env "$env_file" POSTGRES_DB "${postgres_database:-moonwitness}"
  set_env "$env_file" MW_MESH_NETWORK_NAME "$MESH_NAME"
  set_env "$env_file" MW_MESH_NETWORK_SECRET "$MESH_SECRET"
  set_env "$env_file" MW_PAAS_BASE_DOMAIN "$BASE_DOMAIN"
  set_env "$env_file" MW_DOMAIN "${BASE_DOMAIN:-$(get_env "$env_file" MW_DOMAIN)}"
  set_env "$env_file" MW_MESH_IPV4 "$MESH_IPV4"
  set_env "$env_file" MW_MESH_HOSTNAME "$MESH_HOSTNAME"
  set_env "$env_file" MW_PUBLIC_PORT "$PUBLIC_PORT"
  set_env "$env_file" MW_BOARD_PORT "$PUBLIC_PORT"
  set_env "$env_file" MW_CONTROL_PLANE_URL "http://${MESH_IPV4}:4440"
  $SUDO chmod 600 "$env_file"
}
ensure_mesh_and_network() {
  $SUDO mkdir -p "$DATA_DIR/backups" && $SUDO chmod 700 "$ETC_DIR" "$DATA_DIR/backups"
  local mesh_env="$ETC_DIR/mesh.env"
  set_env "$mesh_env" MW_MESH_NETWORK_NAME "$MESH_NAME"
  set_env "$mesh_env" MW_MESH_NETWORK_SECRET "$MESH_SECRET"
  set_env "$mesh_env" MW_MESH_IPV4 "$MESH_IPV4"
  set_env "$mesh_env" MW_MESH_HOSTNAME "$MESH_HOSTNAME"
  if ! docker ps --format '{{.Names}}' | grep -qx mw-easytier; then
    docker rm -f mw-easytier >/dev/null 2>&1 || true
    docker run -d --name mw-easytier --restart unless-stopped --network host --cap-add NET_ADMIN --device /dev/net/tun:/dev/net/tun easytier/easytier:latest --ipv4 "$MESH_IPV4" --hostname "$MESH_HOSTNAME" --network-name "$MESH_NAME" --network-secret "$MESH_SECRET" >/dev/null
  fi
}
install_self_update() {
  local updater="$INSTALL_DIR/scripts/ops/update-paas-vps.sh"
  $SUDO tee "$updater" >/dev/null <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
STACK_DIR="${MW_STACK_DIR:-/opt/mw-stack}"
ENV_FILE="$STACK_DIR/.env"
if [[ -f "$ENV_FILE" ]]; then set -a; source "$ENV_FILE"; set +a; fi
git -C "$STACK_DIR" fetch --all --prune
git -C "$STACK_DIR" reset --hard "origin/${MW_STACK_BRANCH:-main}"
docker compose -f "$STACK_DIR/docker-compose.yml" --env-file "$ENV_FILE" --profile "${MW_PROFILE:-business}" pull
docker compose -f "$STACK_DIR/docker-compose.yml" --env-file "$ENV_FILE" --profile "${MW_PROFILE:-business}" up -d --remove-orphans
EOF
  $SUDO chmod 0755 "$updater"
  if [[ -d /etc/cron.d ]]; then
    printf '15 4 * * 1 root MW_STACK_DIR=%s %s >> /var/log/mw-paas-update.log 2>&1\n' "$INSTALL_DIR" "$updater" | $SUDO tee /etc/cron.d/mw-paas-update >/dev/null
    $SUDO chmod 0644 /etc/cron.d/mw-paas-update
  fi
}
start_stack() {
  local args=(-f "$INSTALL_DIR/docker-compose.yml" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE")
  log "Pulling and starting mw-stack profile '$PROFILE'."
  $SUDO docker compose "${args[@]}" pull
  $SUDO docker compose "${args[@]}" up -d --remove-orphans
}

ensure_docker
sync_stack
prepare_env
ensure_mesh_and_network
install_self_update
if [[ "$SKIP_START" != 1 ]]; then start_stack; fi
log "PaaS VPS ready. Domain: ${BASE_DOMAIN:-unset}; Board: ${BASE_DOMAIN:+https://board.$BASE_DOMAIN}; mesh: $MESH_NAME ($MESH_IPV4)."
