#!/usr/bin/env bash
# Restore the database from a backup file.
#   ./scripts/restore.sh                       list local backups
#   ./scripts/restore.sh dineverse_2026-12-13_0230.dump
# Stops the API while restoring, then starts it again.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${1:-}" ]; then
  docker compose exec -T backup ls -lh /backups; exit 0
fi
read -r -p "This REPLACES the live database with $1. Type RESTORE to continue: " ok
[ "$ok" = "RESTORE" ] || exit 1
docker compose stop backend scheduler
docker compose exec -T backup sh -c "pg_restore --clean --if-exists --no-owner -d \"\$PGDATABASE\" /backups/$1"
docker compose up -d backend scheduler
echo "✅ Restored $1"
