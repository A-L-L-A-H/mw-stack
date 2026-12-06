#!/usr/bin/env bash
# MoonWitness PaaS MVP — thin wrapper around install.sh with a fixed profile.
# Kept for the documented one-liner; all install logic lives in install.sh.
set -euo pipefail

# Resolve install.sh: local checkout first, then fetch the canonical installer.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || echo .)"
INSTALL_SH="${SCRIPT_DIR}/../../install.sh"
if [[ ! -f "$INSTALL_SH" ]]; then
  INSTALL_SH="/opt/mw-stack/install.sh"
fi
if [[ ! -f "$INSTALL_SH" ]]; then
  echo "[mw-paas] Fetching canonical install.sh..."
  INSTALL_SH="$(mktemp)"
  curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh -o "$INSTALL_SH" || exit 1
fi

usage() {
  cat <<'EOF'
MoonWitness PaaS MVP Installer

Usage:
  deploy-paas-mvp.sh [--domain <domain>] [--email <email>] [--dir <path>] [--no-start]

Options:
  --domain <domain>   Public base domain. Optional — auto-detected as <VPS-IP>.nip.io.
  --email <email>     ACME email (default: ops@<domain>).
  --dir <path>        Install directory (default: /opt/mw-stack).
  --no-start          Configure only; do not start containers.
  -h, --help          Show this help.

After install, open the printed URL and register the first super user.
A real domain can be added later from the mw-cp UI (Domains).
EOF
}

DOMAIN=""
EMAIL=""
EXTRA_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email)  EMAIL="${2:-}"; shift 2 ;;
    --dir)    EXTRA_ARGS+=(--dir "${2:-}"); shift 2 ;;
    --no-start) EXTRA_ARGS+=(--no-start); shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[mw-paas] Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

[[ ! -f "$INSTALL_SH" ]] && { echo "[mw-paas] install.sh not found at $INSTALL_SH" >&2; exit 1; }

export MW_PROFILE=paas-minimal
[[ -n "$DOMAIN" ]] && export MW_DOMAIN="$DOMAIN"
[[ -n "$EMAIL" ]] && export MW_ACME_EMAIL="$EMAIL"

exec bash "$INSTALL_SH" --profile paas-minimal "${EXTRA_ARGS[@]}"
