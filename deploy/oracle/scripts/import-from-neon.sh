#!/usr/bin/env bash
# One-time move of the live data from Neon into this server's Postgres.
#   ./scripts/import-from-neon.sh 'postgresql://user:pass@ep-xxx.neon.tech/neondb?sslmode=require'
# Do this right before switching DNS, with the old backend stopped or in
# a quiet hour, so no orders are written to Neon after the copy.
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=${1:?usage: import-from-neon.sh <neon connection string>}

docker compose up -d db
echo "==> Dumping from Neon (nothing is changed there)"
docker run --rm postgres:17-alpine pg_dump "$SRC" --format=custom --no-owner --no-acl > /tmp/neon.dump
ls -lh /tmp/neon.dump

echo "==> Loading into local Postgres"
docker compose stop backend scheduler 2>/dev/null || true
docker compose cp /tmp/neon.dump db:/tmp/neon.dump
docker compose exec -T db sh -c 'pg_restore --clean --if-exists --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB" /tmp/neon.dump; rm /tmp/neon.dump' || \
  echo "(pg_restore warnings above about Neon-only roles/extensions are normal)"

docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT '\''cafes: '\'' || count(*) FROM cafes; SELECT '\''orders: '\'' || count(*) FROM orders;"'
echo "✅ Imported. Compare those counts with Neon, then run ./scripts/deploy.sh --no-pull"
