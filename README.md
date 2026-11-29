# mw-stack — One-command installer and fleet orchestrator for the MoonWitness stack.

**Repository:** `mw-stack` (canonical source: local mw-lab; GitHub is mirror-only) · **Stack:** Docker Compose v2 · Shell · PowerShell

## What it does

Provides composable deployment profiles, the mwctl operator CLI, Caddy/cloudflared edge routing, and fleet verification.

## Quick start

Run from a clean local checkout. Do not pipe an installer from GitHub; GitHub is only a mirror.

```bash
cp .env.example .env
# Set non-default secrets in .env before starting services.
./mwctl up ops
./mwctl status
```

## Verify

```bash
docker compose config -q
bash -n install.sh
bash -n mwctl
```

## Configuration

- **Port:** Many (see profiles)
- **Key configuration:** MW_PROFILE · MW_DOMAIN · .env

```bash
mwctl up <profile>
mwctl status
mwctl verify
```

## Notes

Profiles include lite, id, ops, saas, isp, epistemic, portal, studio, rocksoul, tunnel, proxy, and full.
