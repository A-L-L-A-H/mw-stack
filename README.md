# mw-stack

<div align="center">

**Sovereign PaaS di VPS sendiri — satu perintah, mirip Coolify.**

[![CI](https://github.com/A-L-L-A-H/mw-stack/actions/workflows/ci.yml/badge.svg)](https://github.com/A-L-L-A-H/mw-stack/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](#english) · [Bahasa Indonesia](#bahasa-indonesia)

</div>

---

## Bahasa Indonesia

### Apa ini?

`mw-stack` mengubah VPS kosong menjadi **PaaS pribadi** dengan satu perintah. Profile default `paas-minimal` menjalankan:

| Service | Fungsi | Port |
|---------|--------|------|
| **mw-cp** | Control plane + UI (kelola aplikasi, domain, database) | `4440` |
| **mw-ai-runtime** | Eksekusi AI lewat Bifrost (loopback saja) | internal |
| **postgres** | Database sistem | internal |
| **caddy** | Reverse proxy + HTTPS otomatis (on-demand TLS) | `80` / `443` |

> **Identitas:** OIDC production bukan container di stack ini, melainkan Worker
> Cloudflare di `MW_RID_ISSUER` (default `https://id.a-l-l-a-h.com`). Semua
> service memakai issuer yang sama dan JWKS di `<issuer>/jwks`. Container
> `mw-rid` lokal hanya untuk profile `id` saat mengembangkan RID.

> **AI plane:** `mw-ai-runtime` adalah binary yang sama dengan `mw-cp`, dijalankan
> sebagai subcommand `ai-runtime`. Bifrost di-link langsung, jadi tidak ada image
> engine terpisah dan tidak ada Python di jalur serving. Runtime hanya mendengar
> di `127.0.0.1:4401` dan hanya bisa diakses oleh `mw-cp`; kredensial provider
> hanya dibaca dari environment. Lihat `mw-ai/vendors/bifrost/VENDOR.md`.

Cocok untuk: deploy aplikasi Docker, Git repo, atau Compose stack lewat UI — tanpa vendor lock-in.

### Mulai dalam 60 detik

**Butuh:** VPS Linux (root/sudo), DNS `A` record domain → IP VPS, dan `CNAME *` → domain.

```bash
curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh | bash
```

Itu saja. Installer akan:
1. Install Docker + Compose v2 (jika belum ada)
2. Clone repo ke `/opt/mw-stack`
3. Generate secrets (API, JWT, enkripsi, sesi, Caddy ask token)
4. Pull image GHCR dan start stack

Lalu buka `https://<domain-anda>` → buat akun owner pertama.

> **Tanpa DNS?** Untuk testing lokal, set `MW_DOMAIN=mw.local` dan akses via IP + port `4440`.

### Opsi lain

```bash
# Profile lain (opsional)
MW_PROFILE=ops bash <(curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh)
./install.sh --profile paas-minimal --dir /opt/mw-stack
./install.sh --no-start          # hanya siapkan config, jalankan nanti

# Installer khusus PaaS (domain wajib)
curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/scripts/ops/deploy-paas-mvp.sh \
  | bash -s -- --domain apps.example.com --email ops@example.com
```

### Komando harian

```bash
mwctl status              # lihat status container
mwctl up paas-minimal     # start ulang stack
mwctl logs mw-cp          # log control plane
mwctl backup-all          # backup semua volume
mwctl rotate-keys --dry-run
```

Atau langsung dengan Compose:

```bash
cd /opt/mw-stack
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile paas-minimal ps
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile paas-minimal logs -f
```

### Konfigurasi

Semua ada di `/opt/mw-stack/.env` (mode `600`, secrets di-generate otomatis).

| Variable | Default | Fungsi |
|----------|---------|--------|
| `MW_PROFILE` | `paas-minimal` | Profile aktif |
| `MW_DOMAIN` | `mw.local` | Domain utama |
| `MW_IMAGE_REGISTRY` | `ghcr.io/a-l-l-a-h` | Registry image |
| `MW_CADDY_ASK_TOKEN` | auto | Token on-demand TLS |
| `MW_CONTROL_SUBNET` | `172.18.0.0/16` | Subnet jaringan kontrol |
| `MW_SESSION_SECRET` | auto | signing key sesi web |
| `MW_AI_RUNTIME_TOKEN` | auto | token bersama `mw-cp` ↔ `mw-ai-runtime` (wajib) |
| `MW_RID_ISSUER` | `https://id.a-l-l-a-h.com` | issuer OIDC produksi (Worker Cloudflare) |

Detail lengkap: [.env.example](.env.example)

### Profile tersedia

`paas-minimal` (default) · `lite` · `id` · `ops` · `saas` · `isp` · `epistemic` · `portal` · `studio` · `rocksoul` · `business` · `tunnel` · `proxy` · `full`

### Troubleshooting

| Gejala | Penyebab umum | Solusi |
|--------|---------------|--------|
| Caddy TLS gagal | DNS belum pointing | Cek `dig +short A <domain>` |
| `mw-cp` unhealthy | `curl` tidak ada di image | Image resmi sudah punya `curl`; `docker compose logs mw-cp` |
| Image pull failed | GHCR private/rate-limit | Set `GHCR_TOKEN` atau ganti `MW_IMAGE_REGISTRY` |
| Port 80/443 bentrok | Service lain | Stop nginx/apache atau ubah mapping di Compose |

### Verifikasi lokal (developer)

```bash
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile paas-minimal config -q
bash -n install.sh
bash -n mwctl
bash -n scripts/ops/deploy-paas-mvp.sh
```

---

## English

### What is this?

`mw-stack` turns a bare VPS into a **private PaaS** with one command. The default `paas-minimal` profile runs:

| Service | Role | Port |
|---------|------|------|
| **mw-cp** | Control plane + UI (apps, domains, databases) | `4440` |
| **mw-ai-runtime** | AI execution through Bifrost (loopback only) | internal |
| **postgres** | System database | internal |
| **caddy** | Reverse proxy + automatic HTTPS (on-demand TLS) | `80` / `443` |

> **Identity:** production OIDC is not a container in this stack. It is the
> Cloudflare Worker at `MW_RID_ISSUER` (default `https://id.a-l-l-a-h.com`).
> Every service uses the same issuer and `<issuer>/jwks`. The local `mw-rid`
> container is only for the `id` development profile.

> **AI plane:** `mw-ai-runtime` is the same binary as `mw-cp`, started as the
> `ai-runtime` subcommand. Bifrost is linked in, so there is no separate engine
> image and no Python in the serving path. The runtime listens on
> `127.0.0.1:4401` only and is reachable only from `mw-cp`; provider credentials
> come from the environment. See `mw-ai/vendors/bifrost/VENDOR.md`.

Use it to deploy Docker images, Git repos, or Compose stacks from a UI — no vendor lock-in.

### Get started in 60 seconds

**Requirements:** Linux VPS (root/sudo), DNS `A` record pointing to the VPS, and `CNAME *` → domain.

```bash
curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh | bash
```

That's it. The installer will:
1. Install Docker + Compose v2 if missing
2. Clone the repo to `/opt/mw-stack`
3. Generate secrets (API, JWT, encryption, session, Caddy ask token)
4. Pull GHCR images and start the stack

Then open `https://<your-domain>` → create the first owner account.

> **No DNS?** For local testing set `MW_DOMAIN=mw.local` and access via IP on port `4440`.

### Other options

```bash
# Different profile (optional)
MW_PROFILE=ops bash <(curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh)
./install.sh --profile paas-minimal --dir /opt/mw-stack
./install.sh --no-start          # configure only, start later

# Dedicated PaaS installer (domain required)
curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/scripts/ops/deploy-paas-mvp.sh \
  | bash -s -- --domain apps.example.com --email ops@example.com
```

### Everyday commands

```bash
mwctl status              # container status
mwctl up paas-minimal     # restart stack
mwctl logs mw-cp          # control plane logs
mwctl backup-all          # back up all volumes
mwctl rotate-keys --dry-run
```

Or use Compose directly:

```bash
cd /opt/mw-stack
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile paas-minimal ps
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile paas-minimal logs -f
```

### Configuration

Everything lives in `/opt/mw-stack/.env` (mode `600`, secrets generated automatically).

| Variable | Default | Purpose |
|----------|---------|---------|
| `MW_PROFILE` | `paas-minimal` | Active profile |
| `MW_DOMAIN` | `mw.local` | Base domain |
| `MW_IMAGE_REGISTRY` | `ghcr.io/a-l-l-a-h` | Image registry |
| `MW_CADDY_ASK_TOKEN` | auto | On-demand TLS token |
| `MW_CONTROL_SUBNET` | `172.18.0.0/16` | Control network subnet |
| `MW_SESSION_SECRET` | auto | Web session signing key |
| `MW_AI_RUNTIME_TOKEN` | auto | Shared `mw-cp` ↔ `mw-ai-runtime` token (required) |
| `MW_RID_ISSUER` | `https://id.a-l-l-a-h.com` | Production OIDC issuer (Cloudflare Worker) |

Full reference: [.env.example](.env.example)

### Available profiles

`paas-minimal` (default) · `lite` · `id` · `ops` · `saas` · `isp` · `epistemic` · `portal` · `studio` · `rocksoul` · `business` · `tunnel` · `proxy` · `full`

### Troubleshooting

| Symptom | Common cause | Fix |
|---------|--------------|-----|
| Caddy TLS fails | DNS not pointing yet | Check `dig +short A <domain>` |
| `mw-cp` unhealthy | `curl` missing in image | Official image has `curl`; run `docker compose logs mw-cp` |
| Image pull failed | Private GHCR / rate limit | Set `GHCR_TOKEN` or change `MW_IMAGE_REGISTRY` |
| Port 80/443 in use | Another service | Stop nginx/apache or remap in Compose |

### Local verification (developers)

```bash
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile paas-minimal config -q
bash -n install.sh
bash -n mwctl
bash -n scripts/ops/deploy-paas-mvp.sh
```

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

**License:** [MIT](LICENSE)
