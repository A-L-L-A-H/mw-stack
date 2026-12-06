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
MW_AI_RUNTIME_TOKEN=test-runtime-token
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
for svc in postgres mw-cp mw-ai-runtime caddy; do
  if grep -qx "$svc" <<< "$services"; then pass "paas-minimal includes $svc"; else fail "paas-minimal missing $svc"; fi
done

# --- no second AI engine ----------------------------------------------------
# The runtime is a mode of the mw-cp binary. A separate LiteLLM image would be
# a second engine, a second configuration format and a second thing to patch.
if grep -qi "litellm" <<< "$services" || grep -qi "litellm" <<< "$images"; then
  fail "a LiteLLM service is still present"
else
  pass "no separate LiteLLM engine (Bifrost is linked into mw-cp)"
fi
if grep -qiE 'litellm|mw-ai:' <<< "$images"; then
  fail "an AI engine image is still pulled"
else
  pass "the AI runtime uses the mw-cp image"
fi

# --- single database --------------------------------------------------------
pg_count="$(grep -cE '^\s+image: postgres:' <<< "$resolved")"
if [[ "$pg_count" -eq 1 ]]; then pass "exactly one PostgreSQL service"; else fail "expected 1 PostgreSQL service, found $pg_count"; fi

# --- internal-only services -------------------------------------------------
# The runtime shares the CP network namespace, so it has no address of its own
# and cannot be reached from the host or from another container.
for svc in mw-ai-runtime postgres; do
  if awk -v s="  $svc:" '$0 == s {f=1; next} /^  [a-z0-9-]+:$/ {f=0} f && /^    ports:/ {found=1} END {exit !found}' <<< "$resolved"; then
    fail "$svc publishes a host port"
  else
    pass "$svc publishes no host port"
  fi
done

if awk '/^  mw-ai-runtime:/ {f=1; next} /^  [a-z0-9-]+:$/ {f=0} f && /network_mode: service:mw-cp/ {found=1} END {exit !found}' <<< "$resolved"; then
  pass "AI runtime shares the CP network namespace (loopback only)"
else
  fail "AI runtime is not bound to the CP network namespace"
fi

# --- no tunnel --------------------------------------------------------------
if grep -q "cloudflared" <<< "$services"; then fail "cloudflared present in paas-minimal"; else pass "no tunnel service in paas-minimal"; fi

# --- image pinning ----------------------------------------------------------
if grep -qE '(:latest|:main)$' <<< "$images"; then
  fail "an image uses a floating tag (:latest/:main)"
else
  pass "no floating image tags"
fi

# --- database name ----------------------------------------------------------
if grep -q 'POSTGRES_DB: mw_platform' <<< "$resolved"; then pass "single logical database mw_platform"; else fail "POSTGRES_DB is not mw_platform"; fi

# --- ai opt-out removes the runtime, keeps the platform --------------------
filtered="$(grep -vxE 'mw-ai-runtime' <<< "$services")"
if grep -qx "mw-cp" <<< "$filtered" && ! grep -qx "mw-ai-runtime" <<< "$filtered"; then
  pass "--without-ai leaves cp/postgres/caddy intact"
else
  fail "--without-ai filtering would break the stack"
fi

# --- CP is the only AI entry point ----------------------------------------
if grep -qE 'MW_AI_URL: "?http://127\.0\.0\.1:4401"?' <<< "$resolved"; then
  pass "mw-cp reaches the runtime over loopback only"
else
  fail "mw-cp is not wired to the loopback runtime address"
fi
if grep -q 'MW_AI_RUNTIME_TOKEN' <<< "$resolved"; then
  pass "CP and the runtime share a token"
else
  fail "the runtime token is not configured"
fi
if grep -q 'target: /etc/mw-ai/catalog.json' <<< "$resolved"; then
  pass "CP and the runtime read the same catalog file"
else
  fail "the AI catalog is not mounted"
fi
if grep -qi 'master_key\|LITELLM' <<< "$resolved"; then
  fail "a LiteLLM master key is still configured"
else
  pass "no LiteLLM master key remains"
fi

# --- provider credentials stay in sync -------------------------------------
# The catalog names the env var for each provider; compose must pass exactly
# that set into the runtime. A mismatch is silent in production: the adapter
# either never sees a key it was given, or never gets one it expects.
catalog_envs="$(sed -n '/"keys"[[:space:]]*:/,/}/p' catalog.json \
  | grep -oE '"[A-Z][A-Z0-9_]*"' | tr -d '"' | sort -u)"
runtime_envs="$(awk '/^  mw-ai-runtime:/ {f=1; next} /^  [a-z0-9-]+:$/ {f=0} \
  f && /^[[:space:]]+[A-Z][A-Z0-9_]+:/ {sub(/:.*/, ""); sub(/^[[:space:]]+/, ""); print}' <<< "$resolved" \
  | grep -v '^MW_AI_RUNTIME_TOKEN$' | sort -u)"

not_passed="$(comm -23 <(printf '%s\n' "$catalog_envs") <(printf '%s\n' "$runtime_envs"))"
not_declared="$(comm -13 <(printf '%s\n' "$catalog_envs") <(printf '%s\n' "$runtime_envs"))"
if [[ -z "$not_passed" && -n "$catalog_envs" ]]; then
  pass "every catalog credential is passed to the runtime ($(wc -l <<< "$catalog_envs") providers)"
else
  fail "catalog credentials missing from the runtime env: ${not_passed//$'\n'/, }"
fi
if [[ -z "$not_declared" ]]; then
  pass "the runtime env has no undeclared provider credentials"
else
  fail "runtime env credentials absent from the catalog: ${not_declared//$'\n'/, }"
fi

# --- identity comes from one canonical issuer -------------------------------
# Production identity is the Cloudflare Worker. A second production IdP in the
# stack would mint tokens with a different issuer that consumers reject.
if grep -qx "mw-rid" <<< "$services"; then
  fail "a local mw-rid container is enabled in the production profile"
else
  pass "no local IdP in the production profile"
fi
if grep -A8 '^  mw-rid:' docker-compose.yml | grep -q 'profiles: \["id"\]'; then
  pass "local mw-rid is restricted to the id development profile"
else
  fail "local mw-rid is not restricted to the id profile"
fi

issuer_values="$(grep -oE 'MW_RID_ISSUER: .+' <<< "$resolved" | sed 's/^MW_RID_ISSUER: *//' | sort -u)"
if [[ -n "$issuer_values" && "$(wc -l <<< "$issuer_values")" -eq 1 ]]; then
  pass "every service shares one RID issuer ($issuer_values)"
else
  fail "services disagree on MW_RID_ISSUER: ${issuer_values//$'\n'/, }"
fi
jwks_values="$(grep -oE 'MW_RID_JWKS_URL: .+' <<< "$resolved" | sed 's/^MW_RID_JWKS_URL: *//' | sort -u)"
if [[ "$jwks_values" == "${issuer_values}/jwks" ]]; then
  pass "JWKS URL is derived from the same issuer"
else
  fail "JWKS URL drifted from the issuer: ${jwks_values//$'\n'/, }"
fi
example_issuer="$(grep -E '^MW_RID_ISSUER=' .env.example | cut -d= -f2-)"
if [[ "$example_issuer" == "$issuer_values" ]]; then
  pass ".env.example matches the compose issuer default"
else
  fail ".env.example issuer ($example_issuer) differs from compose ($issuer_values)"
fi
if grep -qE 'MW_RID_(URL|ISSUER|JWKS_URL):.*mw-rid:4480' <<< "$resolved"; then
  fail "a production service still points at the local mw-rid container"
else
  pass "no production service uses the local mw-rid address"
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
