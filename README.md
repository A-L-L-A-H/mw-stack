# mw-stack

<div align="center">

**Fleet Orchestrator — satu perintah untuk menjalankan seluruh MoonWitness service di VPS sendiri.**

[![CI](https://github.com/A-L-L-A-H/mw-stack/actions/workflows/ci.yml/badge.svg)](https://github.com/A-L-L-A-H/mw-stack/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](#english) · [Bahasa Indonesia](#bahasa-indonesia)

</div>

---

## Bahasa Indonesia

### Apa ini?

`mw-stack` mengubah VPS kosong menjadi **fleet MoonWitness** dengan satu perintah.
Profile default `lite` menjalankan `mw-echo` (core node). Profile lain menambah
service sesuai kebutuhan:

| Profile | Service | Port |
|---------|---------|------|
| **lite** (default) | `mw-echo` core node | `4310` |
| **id** | `mw-rid` lokal (OIDC dev) | `4480` |
| **ops** | `mw-echo` + `mw-lab` + `mw-mission` | `4310` / `4400` / `4410` |
| **saas** | `postgres` + `mw-dock` + `mw-design` + `mw-board` | `3000` / `8080` / `3001` |
| **isp** | `mw-isp` (RADIUS + FTTx + vouchers) | `8091` + UDP `1812`/`1813` |
| **epistemic** | `mw-corpus` + `mw-nexus` + `mw-lore` | `4420` / `4430` / `4450` |
| **portal** | `mw-mylove` | `4460` |
| **studio** | `mw-studio` | `4470` |
| **rocksoul** | `mw-rocksoul-gateway` + `core` + `mcp` + `sandbox` | `4510`–`4540` |
| **business** | `mw-echo` + `mw-dock` + `mw-design` + `mw-board` + `mw-isp` + `mw-mylove` + `mw-rocksoul-gateway` + `postgres` + `caddy` | variabel |
| **tunnel** | `cloudflared` (Zero-Trust Tunnel) | — |
| **proxy** | `caddy` (reverse proxy + HTTPS otomatis) | `80` / `443` |
| **full** | semua profile di atas | variabel |

> **Identitas:** OIDC production bukan container di stack ini, melainkan Worker
> Cloudflare di `MW_RID_ISSUER` (default `https://id.a-l-l-a-h.com`). Semua
> service memakai issuer yang sama dan JWKS di `<issuer>/jwks`. Container
> `mw-rid` lokal hanya untuk profile `id` saat mengembangkan RID.

> **PaaS hosting:** layer PaaS (deploy aplikasi, managed database, service
> catalog) dijalankan oleh **Coolify**, bukan oleh `mw-stack`. Daemon Coolify
> di-register sebagai connector di MoonWitness (`/board/paas`) agar operasionalnya
> terpusat.

### Mulai dalam 60 detik

**Butuh:** VPS Linux (root/sudo), DNS `A` record domain → IP VPS, dan `CNAME *` → domain.

```bash
curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh | bash
```

Itu saja. Installer akan:
1. Install Docker + Compose v2 (jika belum ada)
2. Clone repo ke `/opt/mw-stack`
3. Generate secrets (API, JWT, enkripsi, sesi)
4. Pull image GHCR dan start stack

Lalu buka `https://<domain-anda>` → cek `mw-echo` sudah hidup.

> **Tanpa DNS?** Untuk testing lokal, set `MW_DOMAIN=mw.local` dan akses via IP + port `4310`.

### Opsi lain

```bash
# Profile lain (opsional)
MW_PROFILE=ops bash <(curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh)
./install.sh --profile isp --dir /opt/mw-stack
./install.sh --no-start          # hanya siapkan config, jalankan nanti
```

### Komando harian

```bash
mwctl status              # lihat status container
mwctl up lite             # start ulang stack
mwctl logs mw-echo        # log service
mwctl backup-all          # backup semua volume
mwctl rotate-keys --dry-run
```

Atau langsung dengan Compose:

```bash
cd /opt/mw-stack
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile lite ps
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile lite logs -f
```

### Konfigurasi

Semua ada di `/opt/mw-stack/.env` (mode `600`, secrets di-generate otomatis).

| Variable | Default | Fungsi |
|----------|---------|--------|
| `MW_PROFILE` | `lite` | Profile aktif |
| `MW_DOMAIN` | `mw.local` | Domain utama |
| `MW_IMAGE_REGISTRY` | `ghcr.io/a-l-l-a-h` | Registry image |
| `MW_CONTROL_SUBNET` | `172.18.0.0/16` | Subnet jaringan kontrol |
| `MW_SESSION_SECRET` | auto | signing key sesi web |
| `MW_RID_ISSUER` | `https://id.a-l-l-a-h.com` | issuer OIDC produksi (Worker Cloudflare) |

Detail lengkap: [.env.example](.env.example)

### Troubleshooting

| Gejala | Penyebab umum | Solusi |
|--------|---------------|--------|
| Caddy TLS gagal | DNS belum pointing | Cek `dig +short A <domain>` |
| Image pull failed | GHCR private/rate-limit | Set `GHCR_TOKEN` atau ganti `MW_IMAGE_REGISTRY` |
| Port 80/443 bentrok | Service lain | Stop nginx/apache atau ubah mapping di Compose |

### Verifikasi lokal (developer)

```bash
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile lite config -q
bash -n install.sh
bash -n mwctl
```

---

## English

### What is this?

`mw-stack` turns a bare VPS into a **MoonWitness fleet** with one command. The
default `lite` profile runs `mw-echo` (the core node). Other profiles add
service groups on demand:

| Profile | Services | Ports |
|---------|----------|-------|
| **lite** (default) | `mw-echo` core node | `4310` |
| **id** | local `mw-rid` (OIDC dev) | `4480` |
| **ops** | `mw-echo` + `mw-lab` + `mw-mission` | `4310` / `4400` / `4410` |
| **saas** | `postgres` + `mw-dock` + `mw-design` + `mw-board` | `3000` / `8080` / `3001` |
| **isp** | `mw-isp` (RADIUS + FTTx + vouchers) | `8091` + UDP `1812`/`1813` |
| **epistemic** | `mw-corpus` + `mw-nexus` + `mw-lore` | `4420` / `4430` / `4450` |
| **portal** | `mw-mylove` | `4460` |
| **studio** | `mw-studio` | `4470` |
| **rocksoul** | `mw-rocksoul-gateway` + `core` + `mcp` + `sandbox` | `4510`–`4540` |
| **business** | `mw-echo` + `mw-dock` + `mw-design` + `mw-board` + `mw-isp` + `mw-mylove` + `mw-rocksoul-gateway` + `postgres` + `caddy` | varies |
| **tunnel** | `cloudflared` (Zero-Trust Tunnel) | — |
| **proxy** | `caddy` (reverse proxy + automatic HTTPS) | `80` / `443` |
| **full** | all of the above | varies |

> **Identity:** production OIDC is not a container in this stack. It is the
> Cloudflare Worker at `MW_RID_ISSUER` (default `https://id.a-l-l-a-h.com`).
> Every service uses the same issuer and `<issuer>/jwks`. The local `mw-rid`
> container is only for the `id` development profile.

> **PaaS hosting:** the PaaS layer (app deployment, managed databases, service
> catalog) is provided by **Coolify**, not by `mw-stack`. The Coolify daemon is
> registered as a connector in MoonWitness (`/board/paas`) so its operations stay
> centralized.

### Get started in 60 seconds

**Requirements:** Linux VPS (root/sudo), DNS `A` record pointing to the VPS, and `CNAME *` → domain.

```bash
curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh | bash
```

That's it. The installer will:
1. Install Docker + Compose v2 if missing
2. Clone the repo to `/opt/mw-stack`
3. Generate secrets (API, JWT, encryption, session)
4. Pull GHCR images and start the stack

Then open `https://<your-domain>` and confirm `mw-echo` is live.

> **No DNS?** For local testing set `MW_DOMAIN=mw.local` and access via IP on port `4310`.

### Other options

```bash
# Different profile (optional)
MW_PROFILE=ops bash <(curl -fsSL https://raw.githubusercontent.com/A-L-L-A-H/mw-stack/main/install.sh)
./install.sh --profile isp --dir /opt/mw-stack
./install.sh --no-start          # configure only, start later
```

### Everyday commands

```bash
mwctl status              # container status
mwctl up lite             # restart stack
mwctl logs mw-echo        # service logs
mwctl backup-all          # back up all volumes
mwctl rotate-keys --dry-run
```

Or use Compose directly:

```bash
cd /opt/mw-stack
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile lite ps
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile lite logs -f
```

### Configuration

Everything lives in `/opt/mw-stack/.env` (mode `600`, secrets generated automatically).

| Variable | Default | Purpose |
|----------|---------|---------|
| `MW_PROFILE` | `lite` | Active profile |
| `MW_DOMAIN` | `mw.local` | Base domain |
| `MW_IMAGE_REGISTRY` | `ghcr.io/a-l-l-a-h` | Image registry |
| `MW_CONTROL_SUBNET` | `172.18.0.0/16` | Control network subnet |
| `MW_SESSION_SECRET` | auto | Web session signing key |
| `MW_RID_ISSUER` | `https://id.a-l-l-a-h.com` | Production OIDC issuer (Cloudflare Worker) |

Full reference: [.env.example](.env.example)

### Troubleshooting

| Symptom | Common cause | Fix |
|---------|--------------|-----|
| Caddy TLS fails | DNS not pointing yet | Check `dig +short A <domain>` |
| Image pull failed | Private GHCR / rate limit | Set `GHCR_TOKEN` or change `MW_IMAGE_REGISTRY` |
| Port 80/443 in use | Another service | Stop nginx/apache or remap in Compose |

### Local verification (developers)

```bash
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile lite config -q
bash -n install.sh
bash -n mwctl
```

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

**License:** [MIT](LICENSE)
