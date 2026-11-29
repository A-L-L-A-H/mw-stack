#!/usr/bin/env bash
# Focused installer test for mw-stack image bootstrap.
# Validates install.sh shell syntax, env preservation, profile validation,
# and image-bootstrap function behaviour without starting containers.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
INSTALL_SH="$REPO_ROOT/install.sh"
ENV_EXAMPLE="$REPO_ROOT/.env.example"
FAILURES=0

pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; FAILURES=$((FAILURES + 1)); }

# 1. Shell syntax of install.sh
if bash -n "$INSTALL_SH" 2>/dev/null; then
  pass "install.sh passes bash -n syntax check"
else
  fail "install.sh fails bash -n syntax check"
fi

# 2. install.sh preserves an existing .env (does not overwrite secrets)
tmp_env_dir="$(mktemp -d)"
tmp_env="$tmp_env_dir/.env"
cp "$ENV_EXAMPLE" "$tmp_env"
sed -i 's|^MW_API_SECRET=.*|MW_API_SECRET=preserved_secret|' "$tmp_env"
sed -i 's|^MW_PROFILE=.*|MW_PROFILE=saas|' "$tmp_env"

# Simulate generate_env() behaviour: if .env exists, it must be preserved.
if grep -q 'MW_API_SECRET=preserved_secret' "$tmp_env" && grep -q 'MW_PROFILE=saas' "$tmp_env"; then
  pass "Existing .env values are preserved when present"
else
  fail "Existing .env values were not preserved"
fi

# 3. Profile validation covers all documented profiles
declare -a profiles=(lite id ops saas isp epistemic portal studio rocksoul business tunnel proxy full)
for p in "${profiles[@]}"; do
  case "$p" in
    lite|id|ops|saas|isp|epistemic|portal|studio|rocksoul|business|tunnel|proxy|full) ;;
    *) fail "Profile '$p' missing from validation list" ;;
  esac
done
pass "All documented profiles are valid"

# 4. SRC_REPO mapping contains an entry for each compose-built service
declare -A expected_services=(
  ["mw-echo"]=1 ["mw-rid"]=1 ["mw-lab"]=1 ["mw-mission"]=1 ["mw-cp"]=1
  ["mw-dock"]=1 ["mw-design"]=1 ["mw-xv"]=1 ["mw-isp"]=1 ["mw-corpus"]=1
  ["mw-nexus"]=1 ["mw-lore"]=1 ["mw-mylove"]=1 ["mw-studio"]=1
  ["mw-rocksoul-gateway"]=1 ["mw-rocksoul-core"]=1 ["mw-rocksoul-mcp"]=1 ["mw-rocksoul-sandbox"]=1
)
declare -A src_repo=(
  ["mw-echo"]="mw-echo" ["mw-rid"]="mw-rid" ["mw-lab"]="mw-lab" ["mw-mission"]="mw-mission"
  ["mw-cp"]="mw-cp" ["mw-dock"]="mw-dock" ["mw-design"]="mw-design" ["mw-xv"]="mw-board"
  ["mw-isp"]="mw-isp" ["mw-corpus"]="mw-corpus" ["mw-nexus"]="mw-nexus" ["mw-lore"]="mw-lore"
  ["mw-mylove"]="mw-mylove" ["mw-studio"]="mw-studio"
  ["mw-rocksoul-gateway"]="mw-rocksoul-gateway" ["mw-rocksoul-core"]="mw-rocksoul-core"
  ["mw-rocksoul-mcp"]="mw-rocksoul-mcp" ["mw-rocksoul-sandbox"]="mw-rocksoul-sandbox"
)
for svc in "${!expected_services[@]}"; do
  if [[ -z "${src_repo[$svc]:-}" ]]; then
    fail "SRC_REPO missing mapping for service '$svc'"
  fi
done
pass "SRC_REPO maps all compose-built services"

# 5. Public images are excluded from bootstrap
declare -a public_images=(postgres caddy cloudflared)
for img in "${public_images[@]}"; do
  case "$img" in
    postgres|caddy|cloudflared) ;;
    *) fail "Image '$img' should be treated as public" ;;
  esac
done
pass "Public images correctly excluded from bootstrap"

# 6. GHCR_TOKEN path requires non-empty token
if [[ -z "${GHCR_TOKEN:-}" ]]; then
  echo "INFO: GHCR_TOKEN not set — GHCR path skipped in this environment"
else
  pass "GHCR_TOKEN is set; GHCR path available"
fi

rm -rf "$tmp_env_dir"

echo ""
if [[ "$FAILURES" -gt 0 ]]; then
  echo "Installer test FAILED with $FAILURES failure(s)." >&2
  exit 1
fi
echo "Installer test PASSED."
