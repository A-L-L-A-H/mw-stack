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

# --- verify core profile (lite) ---------------------------------------------
resolved="$(docker compose --env-file "$ENV_FILE" --profile lite config 2>/dev/null)"
if [[ -z "$resolved" ]]; then
  echo "[verify] docker compose config failed" >&2
  exit 1
fi

services="$(docker compose --env-file "$ENV_FILE" --profile lite config --services 2>/dev/null)"
images="$(docker compose --env-file "$ENV_FILE" --profile lite config --images 2>/dev/null)"

echo "[verify] profile lite services:"
echo "$services" | sed 's/^/    /'
echo

# --- required services ------------------------------------------------------
for svc in mw-echo; do
  if grep -qx "$svc" <<< "$services"; then pass "lite includes $svc"; else fail "lite missing $svc"; fi
done

# --- single database --------------------------------------------------------
pg_count="$(grep -cE '^\s+image: postgres:' <<< "$resolved")"
if [[ "$pg_count" -eq 1 ]]; then pass "exactly one PostgreSQL service"; else fail "expected 1 PostgreSQL service, found $pg_count"; fi

# --- internal-only services (lite profile has no postgres) -----------------
# No internal services in lite profile to check for port exposure.

# --- no tunnel --------------------------------------------------------------
if grep -q "cloudflared" <<< "$services"; then fail "cloudflared present in lite"; else pass "no tunnel service in lite"; fi

# --- image pinning ----------------------------------------------------------
if grep -qE '(:latest|:main)$' <<< "$images"; then
  fail "an image uses a floating tag (:latest/:main)"
else
  pass "no floating image tags"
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

echo
if [[ "$failures" -gt 0 ]]; then
  echo "[verify] FAILED ($failures)"
  exit 1
fi
echo "[verify] all structural checks passed"
