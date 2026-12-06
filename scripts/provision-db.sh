#!/usr/bin/env bash
# Provision the MW platform database.
#
# Creates the three isolated schemas and the three least-privilege runtime
# roles, then pins each role's search_path to its own schema.
#
# Idempotent: safe to run on every install, upgrade and container start.
#
# Runs inside the postgres container (both from the docker-entrypoint-initdb.d
# hook on a fresh volume and via `docker compose exec postgres` on upgrades),
# so it only relies on psql and the container's own environment.
#
# Required environment (supplied by MW Stack, never committed):
#   POSTGRES_USER, POSTGRES_DB
#   MW_DB_CP_PASSWORD, MW_DB_RID_PASSWORD, MW_DB_AI_PASSWORD
set -euo pipefail

DB_NAME="${POSTGRES_DB:-mw_platform}"
SUPERUSER="${POSTGRES_USER:-postgres}"

: "${MW_DB_CP_PASSWORD:?MW_DB_CP_PASSWORD is required}"
: "${MW_DB_RID_PASSWORD:?MW_DB_RID_PASSWORD is required}"
: "${MW_DB_AI_PASSWORD:?MW_DB_AI_PASSWORD is required}"

echo "[mw-db] provisioning database '${DB_NAME}' (schemas: cp, rid, ai)"

psql --username "$SUPERUSER" --dbname "$DB_NAME" --set ON_ERROR_STOP=1 \
  --set cp_password="$MW_DB_CP_PASSWORD" \
  --set rid_password="$MW_DB_RID_PASSWORD" \
  --set ai_password="$MW_DB_AI_PASSWORD" <<'SQL'
-- Schemas: one per service, no shared tables.
CREATE SCHEMA IF NOT EXISTS cp;
CREATE SCHEMA IF NOT EXISTS rid;
CREATE SCHEMA IF NOT EXISTS ai;

-- Roles: LOGIN only, never superuser, never CREATEDB/CREATEROLE.
SELECT format('CREATE ROLE mw_cp LOGIN PASSWORD %L', :'cp_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mw_cp')\gexec

SELECT format('CREATE ROLE mw_rid LOGIN PASSWORD %L', :'rid_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mw_rid')\gexec

SELECT format('CREATE ROLE mw_ai LOGIN PASSWORD %L', :'ai_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mw_ai')\gexec

-- Rotate passwords on every provision so .env is the source of truth.
SELECT format('ALTER ROLE mw_cp PASSWORD %L', :'cp_password')\gexec
SELECT format('ALTER ROLE mw_rid PASSWORD %L', :'rid_password')\gexec
SELECT format('ALTER ROLE mw_ai PASSWORD %L', :'ai_password')\gexec

ALTER ROLE mw_cp NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE mw_rid NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE mw_ai NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;

GRANT CONNECT ON DATABASE :"DBNAME" TO mw_cp, mw_rid, mw_ai;

-- Deny the shared public schema: every service lives in its own namespace.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM mw_cp, mw_rid, mw_ai;

GRANT USAGE, CREATE ON SCHEMA cp TO mw_cp;
GRANT USAGE, CREATE ON SCHEMA rid TO mw_rid;
GRANT USAGE, CREATE ON SCHEMA ai TO mw_ai;

ALTER DEFAULT PRIVILEGES IN SCHEMA cp GRANT ALL ON TABLES TO mw_cp;
ALTER DEFAULT PRIVILEGES IN SCHEMA cp GRANT ALL ON SEQUENCES TO mw_cp;
ALTER DEFAULT PRIVILEGES IN SCHEMA rid GRANT ALL ON TABLES TO mw_rid;
ALTER DEFAULT PRIVILEGES IN SCHEMA rid GRANT ALL ON SEQUENCES TO mw_rid;
ALTER DEFAULT PRIVILEGES IN SCHEMA ai GRANT ALL ON TABLES TO mw_ai;
ALTER DEFAULT PRIVILEGES IN SCHEMA ai GRANT ALL ON SEQUENCES TO mw_ai;

-- Belt and braces: each role defaults to its own schema, so an unqualified
-- CREATE TABLE can never land in public even if a client omits search_path.
ALTER ROLE mw_cp SET search_path = cp;
ALTER ROLE mw_rid SET search_path = rid;
ALTER ROLE mw_ai SET search_path = ai;
SQL

echo "[mw-db] schemas and roles provisioned"
