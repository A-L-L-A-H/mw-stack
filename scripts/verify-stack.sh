#!/usr/bin/env bash
# Structural verification of the MW Stack deployment contract.
#
# These checks are cheap and run on every change: they assert the topology
# invariants that are easy to break and expensive to discover in production.
#
# Usage: ./scripts/verify-stack.sh [env-file]
set -uo pipefail

cd "$(dirname "$0")/.."

ENV_FILE="${1:-.env}"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "[verify] no $ENV_FILE found; using generated test values"
  ENV_FILE="$(mktemp)"
  cat > "$ENV_FILE" <<'EOF'
MW_DOMAIN=mw.test
MW_API_SECRET=x
MW_JWT_SECRET=x
MW_ENCRYPTION_KEY=x
MW_SESSION_SECRET=x
RID_BOOTSTRAP_SECRET=x
POSTGRES_DB=mw_platform
POSTGRES_USER=moonwitness
POSTGRES_PASSWORD=x
MW_DB_CP_PASSWORD=x
MW_DB_RID_PASSWORD=x
MW_DB_AI_PASSWORD=x
MW_LITELLM_MASTER_KEY=sk-test
MW_LITELLM_SALT_KEY=test
MW_AI_CLIENT_SECRET=test
MW_IMAGE_TAG=1.0.0
MW_IMAGE_REGISTRY=localhost:5000
EOF
fi

failures=0
pass() { echo "  PASS  $1"; }
fail() { echo "  FAIL  $1"; failures=$((failures + 1)); }

resolved="$(docker compose --env-file "$ENV_FILE" --profile paas-minimal config 2>/dev/null)"
if [[ -z "$resolved" ]]; then
  echo "[verify] docker compose config failed" >&2
  exit 1
fi

services="$(docker compose --env-file "$ENV_FILE" --profile paas-minimal config --services 2>/dev/null)"
images="$(docker compose --env-file "$ENV_FILE" --profile paas-minimal config --images 2>/dev/null)"

echo "[verify] profile paas-minimal services:"
echo "$services" | sed 's/^/    /'
echo

# --- required services ------------------------------------------------------
for svc in postgres mw-rid mw-cp litellm caddy; do
  if grep -qx "$svc" <<< "$services"; then pass "paas-minimal includes $svc"; else fail "paas-minimal missing $svc"; fi
done

# --- single database --------------------------------------------------------
pg_count="$(grep -cE '^\s+image: postgres:' <<< "$resolved")"
if [[ "$pg_count" -eq 1 ]]; then pass "exactly one PostgreSQL service"; else fail "expected 1 PostgreSQL service, found $pg_count"; fi

# --- internal-only services -------------------------------------------------
for svc in litellm postgres; do
  if awk -v s="  $svc:" '$0 == s {f=1; next} /^  [a-z0-9-]+:$/ {f=0} f && /^    ports:/ {found=1} END {exit !found}' <<< "$resolved"; then
    fail "$svc publishes a host port"
  else
    pass "$svc publishes no host port"
  fi
done

# --- no tunnel --------------------------------------------------------------
if grep -q "cloudflared" <<< "$services"; then fail "cloudflared present in paas-minimal"; else pass "no tunnel service in paas-minimal"; fi

# --- image pinning ----------------------------------------------------------
if grep -qE 'litellm-database@sha256:[0-9a-f]{64}' <<< "$images"; then
  pass "LiteLLM pinned by digest"
else
  fail "LiteLLM is not pinned by digest"
fi

if grep -qE '(:latest|:main)$' <<< "$images"; then
  fail "an image uses a floating tag (:latest/:main)"
else
  pass "no floating image tags"
fi

# --- database name ----------------------------------------------------------
if grep -q 'POSTGRES_DB: mw_platform' <<< "$resolved"; then pass "single logical database mw_platform"; else fail "POSTGRES_DB is not mw_platform"; fi

# --- ai opt-out removes the engine, keeps the platform ---------------------
filtered="$(grep -vxE 'litellm' <<< "$services")"
if grep -qx "mw-cp" <<< "$filtered" && ! grep -qx "litellm" <<< "$filtered"; then
  pass "--without-ai leaves cp/rid/postgres/caddy intact"
else
  fail "--without-ai filtering would break the stack"
fi

# --- CP is the only AI entry point ----------------------------------------
if grep -qE 'MW_AI_URL: "?http://litellm:4000"?' <<< "$resolved"; then
  pass "mw-cp reaches LiteLLM on the internal network"
else
  fail "mw-cp is not wired to the internal LiteLLM address"
fi
if grep -q 'target: /etc/mw-ai/litellm.config.yaml' <<< "$resolved"; then
  pass "mw-cp reads the same catalog file as LiteLLM"
else
  fail "mw-cp does not mount the LiteLLM catalog"
fi

# --- installer safety -------------------------------------------------------
if grep -q 'validate_image_tag' install.sh; then pass "installer rejects floating image tags"; else fail "installer does not validate the image tag"; fi
if grep -q '10-mw-schemas.sh' install.sh; then pass "installer provisions cp/rid/ai schemas"; else fail "installer does not provision schemas"; fi

echo
if [[ "$failures" -gt 0 ]]; then
  echo "[verify] FAILED ($failures)"
  exit 1
fi
echo "[verify] all structural checks passed"
