# Operations Scripts

Rule 16 canonical bucket for VPS provisioning, deployment, backup, restore, and DR drill scripts.

- `backup-business-vps.sh` — Encrypted business VPS backup
- `backup-rclone-321.sh` — 3-2-1 rclone crypt off-site backup
- `cleanup-orphan-workdirs.ps1` — Cleans up orphan workspace directories
- `deploy-remote-vps.sh` — Remote VPS bundle upload and cutover
- `dr-gameday-drill.sh` — Local DR gameday restore and tamper drill
- `install-business-vps.sh` — All-in-one business VPS installer
- `install-paas-vps.sh` — Standalone-first PaaS VPS provisioning with generated secrets, EasyTier mesh, and mw-stack Compose startup; the existing Caddy service routes `board.<MW_DOMAIN>` to mw-board.
- `restore-business-vps.sh` — Encrypted backup restore and verification
