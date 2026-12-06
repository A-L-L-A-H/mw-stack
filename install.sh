#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${MW_STACK_REPO:-https://github.com/A-L-L-A-H/mw-stack.git}"
INSTALL_DIR="${MW_STACK_DIR:-/opt/mw-stack}"
PROFILE="${MW_PROFILE:-}"
SKIP_START="${MW_SKIP_START:-0}"
WITH_TIER2_BACKUP=0
WITHOUT_AI=0
MESH_NAME="${MW_MESH_NETWORK_NAME:-mw-mesh}"
MESH_SECRET="${MW_MESH_NETWORK_SECRET:-}"

# Image bootstrap configuration
LOCAL_REGISTRY="${MW_LOCAL_REGISTRY:-localhost:5000}"
IMAGE_TAG="${MW_IMAGE_TAG:-latest}"
GHCR_ORG="${GHCR_ORG:-a-l-l-a-h}"
GHCR_USER="${GHCR_USER:-A-L-L-A-H}"
SRC_DIR_ROOT="${MW_SRC_DIR_ROOT:-/tmp/mw-src}"

# Service -> GitHub source repo name (under A-L-L-A-H org) for local builds
declare -A SRC_REPO=(
  ["mw-echo"]="mw-echo"
  ["mw-rid"]="mw-rid"
  ["mw-lab"]="mw-lab"
  ["mw-mission"]="mw-mission"
  ["mw-cp"]="mw-cp"
  ["mw-ai"]="mw-ai"
  ["mw-dock"]="mw-dock"
  ["mw-design"]="mw-design"
  ["mw-xv"]="mw-board"
  ["mw-isp"]="mw-isp"
  ["mw-corpus"]="mw-corpus"
  ["mw-nexus"]="mw-nexus"
  ["mw-lore"]="mw-lore"
  ["mw-mylove"]="mw-mylove"
  ["mw-studio"]="mw-studio"
  ["mw-rocksoul-gateway"]="mw-rocksoul-gateway"
  ["mw-rocksoul-core"]="mw-rocksoul-core"
  ["mw-rocksoul-mcp"]="mw-rocksoul-mcp"
  ["mw-rocksoul-sandbox"]="mw-rocksoul-sandbox"
)

# Public Docker Hub images (not built from source)
is_public_image() {
  case "$1" in
    postgres|caddy|cloudflared) return 0 ;;
    *) return 1 ;;
  esac
}

usage() {
  cat <<'EOF'
MoonWitness Sovereign Fleet Installer (mw-stack)

Usage:
  curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh | bash
  curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh | MW_PROFILE=ops bash
  ./install.sh --profile paas-minimal|lite|id|ops|saas|isp|epistemic|portal|studio|rocksoul|business|tunnel|proxy|full [--dir /opt/mw-stack] [--no-start]

Options:
  --profile <name>   Fleet profile (paas-minimal, lite, id, ops, saas, isp, epistemic, portal, studio, rocksoul, business, tunnel, proxy, full)
  --dir <path>       Installation directory (default: /opt/mw-stack)
  --no-start         Install and configure without starting containers
  --without-ai       Exclude MW AI service from installation
  --with-tier2-backup Enable opt-in cloudflared Tier-2 backup
  -h, --help         Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)
      PROFILE="${2:-}"
      shift 2
      ;;
    --dir)
      INSTALL_DIR="${2:-}"
      shift 2
      ;;
    --no-start)
      SKIP_START=1
      shift
      ;;
    --without-ai)
      WITHOUT_AI=1
      shift
      ;;
    --with-tier2-backup)
      WITH_TIER2_BACKUP=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[mw-stack] Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

SUDO=""
if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  else
    echo "[mw-stack] Root privileges or sudo required." >&2
    exit 1
  fi
fi

validate_profile() {
  case "$1" in
    paas-minimal|lite|id|ops|saas|isp|epistemic|portal|studio|rocksoul|business|tunnel|proxy|full) return 0 ;;
    *)
      echo "[mw-stack] Invalid profile '$1'. Allowed: paas-minimal, lite, id, ops, saas, isp, epistemic, portal, studio, rocksoul, business, tunnel, proxy, full" >&2
      exit 1
      ;;
  esac
}

if [[ -z "$PROFILE" ]]; then
  if [[ -t 0 ]]; then
    echo "Select MoonWitness deployment profile:"
    echo "  1) paas-minimal - PaaS MVP: mw-cp + mw-rid + postgres + caddy (RECOMMENDED)"
    echo "  2) lite         - mw-echo core node (:4310)"
    echo "  3) id           - mw-rid OIDC identity provider (:4480)"
    echo "  4) ops          - mw-echo + mw-rid + mw-lab + mw-mission + mw-cp"
    echo "  5) saas         - postgres + mw-rid + mw-dock + mw-design + mw-board"
    echo "  6) isp          - mw-isp (:8091 + RADIUS UDP 1812/1813)"
    echo "  7) epistemic    - mw-corpus + mw-nexus + mw-lore"
    echo "  8) rocksoul     - mw-rocksoul-gateway + core + mcp + sandbox (:4510-:4540)"
    echo "  9) business     - All-in-One VPS PaaS+ISP+Billing (<800MB core RAM)"
    echo " 10) full         - all services + caddy + cloudflared"
    read -r -p "Profile [paas-minimal]: " selected_profile
    case "${selected_profile:-paas-minimal}" in
      1|paas-minimal) PROFILE="paas-minimal" ;;
      2|lite) PROFILE="lite" ;;
      3|id) PROFILE="id" ;;
      4|ops) PROFILE="ops" ;;
      5|saas) PROFILE="saas" ;;
      6|isp) PROFILE="isp" ;;
      7|epistemic) PROFILE="epistemic" ;;
      8|rocksoul) PROFILE="rocksoul" ;;
      9|business) PROFILE="business" ;;
      10|full) PROFILE="full" ;;
      *) PROFILE="$selected_profile" ;;
    esac
  else
    PROFILE="paas-minimal"
  fi
fi

if [[ -z "$MESH_SECRET" ]]; then
  MESH_SECRET="$(openssl rand -hex 32 2>/dev/null || od -An -N32 -tx1 /dev/urandom | tr -d " \r\n")"
fi

validate_profile "$PROFILE"

validate_image_tag() {
  if [[ -z "$IMAGE_TAG" || "$IMAGE_TAG" == "latest" ]]; then
    echo "[mw-stack] ERROR: MW_IMAGE_TAG must be a pinned release tag (got '${IMAGE_TAG:-<empty>}')." >&2
    echo "[mw-stack]        Production deployments must never use 'latest'." >&2
    exit 1
  fi
}

ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "[mw-stack] Installing Docker Engine..."
    curl -fsSL https://get.docker.com | $SUDO sh
    if command -v systemctl >/dev/null 2>&1; then
      $SUDO systemctl enable --now docker
    fi
  fi

  if ! docker compose version >/dev/null 2>&1; then
    echo "[mw-stack] Docker Compose v2 plugin not detected. Installing docker-compose-plugin..."
    if command -v apt-get >/dev/null 2>&1; then
      $SUDO apt-get update -y
      $SUDO apt-get install -y docker-compose-plugin
    elif command -v dnf >/dev/null 2>&1; then
      $SUDO dnf install -y docker-compose-plugin
    elif command -v yum >/dev/null 2>&1; then
      $SUDO yum install -y docker-compose-plugin
    else
      echo "[mw-stack] Unable to install Docker Compose v2 automatically. Install docker-compose-plugin and retry." >&2
      exit 1
    fi
  fi
}

ensure_dependencies() {
  local missing=()
  for bin in git curl openssl; do
    if ! command -v "$bin" >/dev/null 2>&1; then
      missing+=("$bin")
    fi
  done
  if [[ ${#missing[@]} -gt 0 ]]; then
    echo "[mw-stack] Installing missing prerequisites: ${missing[*]}"
    if command -v apt-get >/dev/null 2>&1; then
      $SUDO apt-get update -y
      $SUDO apt-get install -y "${missing[@]}"
    elif command -v dnf >/dev/null 2>&1; then
      $SUDO dnf install -y "${missing[@]}"
    elif command -v yum >/dev/null 2>&1; then
      $SUDO yum install -y "${missing[@]}"
    else
      echo "[mw-stack] Missing required tools: ${missing[*]}" >&2
      exit 1
    fi
  fi
}

BRANCH="${MW_STACK_BRANCH:-main}"
COMPOSE_FILES=(-f "$INSTALL_DIR/docker-compose.yml")
[[ -f "$INSTALL_DIR/docker-compose.proxy.yml" ]] && COMPOSE_FILES+=(-f "$INSTALL_DIR/docker-compose.proxy.yml")

sync_repo() {
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    echo "[mw-stack] Updating existing installation in $INSTALL_DIR (branch: $BRANCH)..."
    $SUDO git -C "$INSTALL_DIR" fetch origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"
    $SUDO git -C "$INSTALL_DIR" checkout -B "$BRANCH" "origin/$BRANCH"
    $SUDO git -C "$INSTALL_DIR" reset --hard "origin/$BRANCH"
  else
    echo "[mw-stack] Cloning $REPO_URL ($BRANCH) into $INSTALL_DIR..."
    $SUDO mkdir -p "$(dirname "$INSTALL_DIR")"
    $SUDO git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$INSTALL_DIR"
  fi
}

generate_env() {
  local env_file="$INSTALL_DIR/.env"
  if [[ -f "$env_file" ]]; then
    echo "[mw-stack] Existing .env found at $env_file (preserving secrets)."
    return 0
  fi

  echo "[mw-stack] Generating cryptographic secrets in $env_file..."
  local api_secret jwt_secret enc_key pg_pass session_secret domain
  local cp_db_pass rid_db_pass ai_db_pass litellm_key litellm_salt ai_client_secret
  api_secret="$(openssl rand -hex 24)"
  jwt_secret="$(openssl rand -hex 24)"
  enc_key="$(openssl rand -hex 24)"
  pg_pass="$(openssl rand -hex 24)"
  session_secret="$(openssl rand -hex 32)"
  cp_db_pass="$(openssl rand -hex 24)"
  rid_db_pass="$(openssl rand -hex 24)"
  ai_db_pass="$(openssl rand -hex 24)"
  litellm_key="sk-$(openssl rand -hex 24)"
  litellm_salt="$(openssl rand -hex 32)"
  ai_client_secret="$(openssl rand -hex 32)"

  # No domain needed: derive a public hostname from the VPS IP via nip.io.
  # The user can configure a real domain later from the mw-cp UI.
  domain="${MW_DOMAIN:-}"
  if [[ -z "$domain" ]]; then
    local public_ip
    public_ip="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || curl -fsS --max-time 5 https://ifconfig.me 2>/dev/null || true)"
    if [[ -n "$public_ip" ]]; then
      domain="${public_ip}.nip.io"
      echo "[mw-stack] No MW_DOMAIN set; using ${domain} (nip.io). Change it later in mw-cp."
    else
      domain="mw.local"
      echo "[mw-stack] Could not detect public IP; using ${domain} (local-only)." >&2
    fi
  fi
  local acme_email="${MW_ACME_EMAIL:-ops@${domain}}"

  $SUDO cp "$INSTALL_DIR/.env.example" "$env_file"
  $SUDO sed -i \
    -e "s|^MW_DOMAIN=.*|MW_DOMAIN=${domain}|" \
    -e "s|^MW_ACME_EMAIL=.*|MW_ACME_EMAIL=${acme_email}|" \
    -e "s|^MW_RID_ISSUER=.*|MW_RID_ISSUER=https://id.${domain}|" \
    -e "s|^MW_PROFILE=.*|MW_PROFILE=${PROFILE}|" \
    -e "s|^MW_MESH_NETWORK_NAME=.*|MW_MESH_NETWORK_NAME=${MESH_NAME}|" \
    -e "s|^MW_MESH_NETWORK_SECRET=.*|MW_MESH_NETWORK_SECRET=${MESH_SECRET}|" \
    -e "s|^MW_API_SECRET=.*|MW_API_SECRET=${api_secret}|" \
    -e "s|^MW_JWT_SECRET=.*|MW_JWT_SECRET=${jwt_secret}|" \
    -e "s|^MW_ENCRYPTION_KEY=.*|MW_ENCRYPTION_KEY=${enc_key}|" \
    -e "s|^MW_SESSION_SECRET=.*|MW_SESSION_SECRET=${session_secret}|" \
    -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${pg_pass}|" \
    -e "s|^MW_DB_CP_PASSWORD=.*|MW_DB_CP_PASSWORD=${cp_db_pass}|" \
    -e "s|^MW_DB_RID_PASSWORD=.*|MW_DB_RID_PASSWORD=${rid_db_pass}|" \
    -e "s|^MW_DB_AI_PASSWORD=.*|MW_DB_AI_PASSWORD=${ai_db_pass}|" \
    -e "s|^MW_LITELLM_MASTER_KEY=.*|MW_LITELLM_MASTER_KEY=${litellm_key}|" \
    -e "s|^MW_LITELLM_SALT_KEY=.*|MW_LITELLM_SALT_KEY=${litellm_salt}|" \
    -e "s|^MW_AI_CLIENT_SECRET=.*|MW_AI_CLIENT_SECRET=${ai_client_secret}|" \
    "$env_file"
  $SUDO chmod 600 "$env_file"
}

get_env() {
  local file="$1" key="$2"
  [[ -f "$file" ]] && awk -F= -v wanted="$key" '$1 == wanted { sub(/^[^=]*=/, ""); print; exit }' "$file" || true
}

install_cli() {
  echo "[mw-stack] Installing mwctl to /usr/local/bin/mwctl..."
  $SUDO install -m 0755 "$INSTALL_DIR/mwctl" /usr/local/bin/mwctl
}

ensure_local_registry() {
  if ! $SUDO docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^mw-local-registry$'; then
    if $SUDO docker ps -a --format '{{.Names}}' 2>/dev/null | grep -q '^mw-local-registry$'; then
      echo "[mw-stack] Starting existing local registry container..."
      $SUDO docker start mw-local-registry >/dev/null
    else
      echo "[mw-stack] Starting local registry at ${LOCAL_REGISTRY}..."
      $SUDO docker run -d -p 5000:5000 --restart=always --name mw-local-registry registry:2 >/dev/null
    fi
  fi
  local retries=30
  while [[ $retries -gt 0 ]]; do
    if curl -sf "http://127.0.0.1:5000/v2/" >/dev/null 2>&1; then
      return 0
    fi
    retries=$((retries - 1))
    sleep 1
  done
  echo "[mw-stack] ERROR: Local registry at ${LOCAL_REGISTRY} did not become ready." >&2
  return 1
}

image_exists_locally() {
  local image="$1"
  $SUDO docker image inspect "$image" >/dev/null 2>&1
}

ghcr_login() {
  local token="${GHCR_TOKEN:-}"
  if [[ -z "$token" ]]; then
    return 1
  fi
  echo "[mw-stack] Authenticating with ghcr.io as ${GHCR_USER}..."
  printf '%s' "$token" | $SUDO docker login ghcr.io -u "$GHCR_USER" --password-stdin >/dev/null 2>&1
}

bootstrap_image() {
  local service="$1"
  local image="${LOCAL_REGISTRY}/${service}:${IMAGE_TAG}"

  if image_exists_locally "$image"; then
    echo "[mw-stack] ${service}: image already present in ${LOCAL_REGISTRY}"
    return 0
  fi

  if ghcr_login; then
    echo "[mw-stack] ${service}: pulling from ghcr.io/${GHCR_ORG}/${service}:${IMAGE_TAG}"
    $SUDO docker pull "ghcr.io/${GHCR_ORG}/${service}:${IMAGE_TAG}" || {
      echo "[mw-stack] ERROR: ghcr.io pull failed for ${service}. Verify GHCR_TOKEN has read access to ghcr.io/${GHCR_ORG}/${service}." >&2
      return 1
    }
    $SUDO docker tag "ghcr.io/${GHCR_ORG}/${service}:${IMAGE_TAG}" "$image"
    $SUDO docker push "$image" || {
      echo "[mw-stack] ERROR: Failed to push ${service} to ${LOCAL_REGISTRY}. Ensure the local registry is reachable." >&2
      return 1
    }
    echo "[mw-stack] ${service}: imported from GHCR into ${LOCAL_REGISTRY}"
    return 0
  fi

  local repo="${SRC_REPO[$service]:-$service}"
  local src_dir="${SRC_DIR_ROOT}/${service}"
  # main can lag dev with broken Dockerfiles; build from the branch that works.
  local branch="${MW_SRC_BRANCH:-main}"
  case "$service" in
    mw-rid) branch="${MW_RID_SRC_BRANCH:-dev}" ;;
  esac
  echo "[mw-stack] ${service}: building ${repo}@${branch} -> ${image}"
  rm -rf "$src_dir"
  git clone --depth 1 --branch "$branch" "https://github.com/A-L-L-A-H/${repo}.git" "$src_dir" || {
    echo "[mw-stack] ERROR: Cannot clone https://github.com/A-L-L-A-H/${repo}.git for ${service}. Verify the repo exists and is public." >&2
    return 1
  }
  $SUDO docker build -t "$image" "$src_dir" || {
    echo "[mw-stack] ERROR: Docker build failed for ${service} from ${src_dir}. Check the Dockerfile and build context at https://github.com/A-L-L-A-H/${repo}." >&2
    return 1
  }
  $SUDO docker push "$image" || {
    echo "[mw-stack] ERROR: Docker push failed for ${image}. Ensure the local registry (${LOCAL_REGISTRY}) is running." >&2
    return 1
  }
  rm -rf "$src_dir"
  echo "[mw-stack] ${service}: built and pushed to ${LOCAL_REGISTRY}"
}

bootstrap_profile_images() {
  # Force local registry so compose pull uses locally built images
  local env_file="$INSTALL_DIR/.env"
  $SUDO sed -i 's|^MW_IMAGE_REGISTRY=.*|MW_IMAGE_REGISTRY=localhost:5000|' "$env_file"

  local -a images=()
  mapfile -t images < <($SUDO docker compose -f "$INSTALL_DIR/docker-compose.yml" -f "$INSTALL_DIR/docker-compose.proxy.yml" --env-file "$env_file" --profile "$PROFILE" config --images 2>/dev/null || true)

  ensure_local_registry

  for img in "${images[@]}"; do
    [[ -z "$img" ]] && continue
    local service
    service="${img#*/}"
    service="${service%%:*}"

    is_public_image "$service" && continue

    if [[ "$img" == "${LOCAL_REGISTRY}/"* ]]; then
      bootstrap_image "$service" || return 1
    fi
  done
}

ensure_rid_signing_key() {
  # mw-rid fails closed without a persistent RSA key at /data/rid-signing-key.pem
  # (mw_rid_data volume). Compose resolves the volume name for us, so we run the
  # helper inside the service itself instead of guessing the project prefix.
  case "$PROFILE" in
    paas-minimal|id|ops|saas|business|full) ;;
    *) return 0 ;;
  esac
  echo "[mw-stack] Ensuring mw-rid signing key exists..."
  $SUDO docker compose "${COMPOSE_FILES[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" \
    run --rm --no-deps -T --entrypoint sh mw-rid -c \
    'if [ ! -s /data/rid-signing-key.pem ]; then cat > /data/rid-signing-key.pem && chmod 600 /data/rid-signing-key.pem && echo GENERATED; else echo PRESENT; fi' \
    < <(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null)
}

provision_database() {
  # One PostgreSQL instance, one logical database, three isolated schemas.
  # The same script runs from docker-entrypoint-initdb.d on a fresh volume;
  # running it again here makes upgrades and re-installs idempotent.
  echo "[mw-stack] Provisioning PostgreSQL schemas and roles..."
  local retries=60
  while [[ $retries -gt 0 ]]; do
    if $SUDO docker compose "${COMPOSE_FILES[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" \
        exec -T postgres pg_isready >/dev/null 2>&1; then
      break
    fi
    sleep 2
    retries=$((retries - 1))
  done
  $SUDO docker compose "${COMPOSE_FILES[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" \
    exec -T postgres sh /docker-entrypoint-initdb.d/10-mw-schemas.sh
}

start_stack() {
  echo "[mw-stack] Bootstrapping images for profile '${PROFILE}'..."
  bootstrap_profile_images
  ensure_rid_signing_key

  local env_file="$INSTALL_DIR/.env"
  $SUDO sed -i 's|^MW_IMAGE_REGISTRY=.*|MW_IMAGE_REGISTRY=localhost:5000|' "$env_file"

  # The service list comes from compose itself. --without-ai therefore removes
  # the AI services instead of scaling them to zero (which conflicts with
  # container_name) and never silently starts them.
  local -a services=()
  mapfile -t services < <($SUDO docker compose "${COMPOSE_FILES[@]}" --env-file "$env_file" --profile "$PROFILE" config --services)
  if [[ "$WITHOUT_AI" -eq 1 ]]; then
    echo "[mw-stack] --without-ai: excluding the LiteLLM AI engine."
    local -a filtered=()
    for svc in "${services[@]}"; do
      if [[ "$svc" == "litellm" ]]; then
        continue
      fi
      filtered+=("$svc")
    done
    services=("${filtered[@]}")
  fi

  echo "[mw-stack] Pulling images for profile '${PROFILE}'..."
  $SUDO docker compose "${COMPOSE_FILES[@]}" --env-file "$env_file" --profile "$PROFILE" pull "${services[@]}"
  echo "[mw-stack] Starting MoonWitness fleet (profile: ${PROFILE})..."
  $SUDO docker compose "${COMPOSE_FILES[@]}" --env-file "$env_file" --profile "$PROFILE" up -d --remove-orphans "${services[@]}"

  provision_database
}

# Mint the single-use setup token and print the onboarding URL, so the
# first-run flow is: install -> open URL -> register super user -> done.
print_onboarding() {
  local domain token
  domain="$(get_env "$INSTALL_DIR/.env" MW_DOMAIN)"
  [[ -n "$domain" ]] || domain="mw.local"

  echo "[mw-stack] Waiting for mw-cp to become healthy..."
  local retries=60
  while [[ $retries -gt 0 ]]; do
    if $SUDO docker compose "${COMPOSE_FILES[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" \
        exec -T mw-cp wget -qO- http://127.0.0.1:4440/healthz >/dev/null 2>&1 \
        || $SUDO docker compose "${COMPOSE_FILES[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" \
        exec -T mw-cp curl -fsS http://127.0.0.1:4440/healthz >/dev/null 2>&1; then
      break
    fi
    sleep 2
    retries=$((retries - 1))
  done

  token="$($SUDO docker compose "${COMPOSE_FILES[@]}" --env-file "$INSTALL_DIR/.env" --profile "$PROFILE" \
    exec -T mw-cp mw-cp setup token --regenerate 2>/dev/null | grep -oE '[0-9a-f]{64}' | head -1 || true)"

  cat <<EOF

============================================================
  MoonWitness PaaS is ready
============================================================

  1. Open:   https://paas.$domain/#setup
  2. Paste:  ${token:-<token belum tersedia - jalankan: docker compose exec mw-cp mw-cp setup token --regenerate>}
  3. Register your super user (name, email, password)
  4. Done.

  Token berlaku 10 menit dan hanya bisa dipakai sekali.

  Manage:  mwctl status | mwctl logs mw-cp | mwctl backup-all
============================================================

EOF
}

ensure_dependencies
validate_image_tag
ensure_docker
sync_repo
generate_env
install_cli

if [[ "$SKIP_START" -eq 0 ]]; then
  start_stack
  print_onboarding
fi

echo "[mw-stack] Deployment complete. Run 'mwctl status' to inspect the fleet."
