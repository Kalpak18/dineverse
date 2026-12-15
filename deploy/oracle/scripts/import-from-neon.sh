#!/usr/bin/env bash
# One-time move of the live data from the hosted database (Neon or Supabase)
# into this server's Postgres. Only the app's tables (schema "public") are
# copied, so Supabase's own auth/storage schemas are left behind.
#   ./scripts/import-from-neon.sh 'postgresql://user:pass@host:5432/db?sslmode=require'
#   ./scripts/import-from-neon.sh --file ~/source-url.txt   (keeps the password out of shell history)
# Supabase: use the Direct or Session pooler URL (port 5432), not port 6543.
# Do this right before switching DNS, with the old backend stopped or in
# a quiet hour, so no orders are written to the old database after the copy.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${1:-}" = "--file" ]; then SRC=$(tr -d '\r\n' < "${2:?usage: --file <path>}"); else SRC=${1:?usage: import-from-neon.sh <connection string> | --file <path>}; fi
case "$SRC" in *:6543/*) echo "Port 6543 (transaction pooler) can't dump. Use port 5432."; exit 1;; esac

docker compose up -d db
echo "==> Dumping the app tables (nothing is changed at the source)"
docker run --rm -e SRC="$SRC" postgres:17-alpine sh -c 'pg_dump "$SRC" --schema=public --format=custom --no-owner --no-acl' > /tmp/neon.dump
ls -lh /tmp/neon.dump

echo "==> Loading into local Postgres"
docker compose stop backend scheduler 2>/dev/null || true
docker compose cp /tmp/neon.dump db:/tmp/neon.dump
docker compose exec -T db sh -c 'pg_restore --clean --if-exists --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB" /tmp/neon.dump; rm /tmp/neon.dump' || \
  echo "(pg_restore warnings above about provider-only roles/extensions are normal)"

docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT '\''cafes: '\'' || count(*) FROM cafes; SELECT '\''orders: '\'' || count(*) FROM orders;"'
echo "✅ Imported. Compare those counts with the old database, then run ./scripts/deploy.sh --no-pull"
