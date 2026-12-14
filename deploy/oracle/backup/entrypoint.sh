#!/bin/sh
# Writes the schedule into cron and keeps crond in the foreground.
set -e
printenv | grep -E '^(PG|BACKUP_|RCLONE_|TZ=)' | sed "s/^\([^=]*\)=\(.*\)$/export \1='\2'/" > /etc/backup.env
echo "${BACKUP_CRON:-30 2 * * *} . /etc/backup.env; /usr/local/bin/backup.sh >> /proc/1/fd/1 2>&1" > /etc/crontabs/root
echo "[backup] scheduled: ${BACKUP_CRON:-30 2 * * *} (${TZ})"
exec crond -f -l 8
