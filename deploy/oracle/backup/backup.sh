#!/bin/sh
# One database backup: dump → /backups → (optional) off-site copy → prune.
# Run by hand any time:  docker compose exec backup backup.sh
set -eu
STAMP=$(date +%Y-%m-%d_%H%M)
FILE="/backups/${PGDATABASE}_${STAMP}.dump"

echo "[backup] $(date) dumping ${PGDATABASE}…"
pg_dump --format=custom --compress=6 --no-owner --file="${FILE}.part"
mv "${FILE}.part" "$FILE"
echo "[backup] wrote $FILE ($(du -h "$FILE" | cut -f1))"

if [ -n "${BACKUP_REMOTE_PATH:-}" ] && [ -n "${RCLONE_CONFIG_REMOTE_ACCESS_KEY_ID:-}" ]; then
  rclone copy "$FILE" "remote:${BACKUP_REMOTE_PATH}" --s3-no-check-bucket
  rclone delete "remote:${BACKUP_REMOTE_PATH}" --min-age "${BACKUP_KEEP_REMOTE_DAYS:-30}d" || true
  echo "[backup] uploaded to remote:${BACKUP_REMOTE_PATH}"
else
  echo "[backup] WARNING: no off-site copy (BACKUP_REMOTE_PATH / BACKUP_S3_* not set) — a dead server would lose this backup too"
fi

find /backups -name '*.dump' -mtime +"${BACKUP_KEEP_LOCAL_DAYS:-7}" -delete
date +%s > /backups/.last_success
echo "[backup] done"
