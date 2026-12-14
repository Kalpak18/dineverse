#!/usr/bin/env bash
# Quick health report of the whole server.
cd "$(dirname "$0")/.."
echo "── Containers ──────────────────────────"
docker compose ps --format 'table {{.Service}}\t{{.Status}}'
echo "── Memory / CPU ────────────────────────"
docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'
free -h | head -2
echo "── Disk ────────────────────────────────"
df -h / | tail -1
echo "── Database ────────────────────────────"
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "
  SELECT '\''size: '\'' || pg_size_pretty(pg_database_size(current_database()));
  SELECT '\''connections: '\'' || count(*) || '\'' / '\'' || current_setting('\''max_connections'\'') FROM pg_stat_activity;"' 2>/dev/null
echo "── API ─────────────────────────────────"
docker compose exec -T caddy wget -qO- http://127.0.0.1:8081/health/ready 2>/dev/null || echo "health/ready: FAILED"
echo
echo "── Last backup ─────────────────────────"
docker compose exec -T backup sh -c 'if [ -f /backups/.last_success ]; then echo "$(( ($(date +%s) - $(cat /backups/.last_success)) / 3600 )) hours ago"; ls -1t /backups/*.dump | head -3; else echo "none yet — run: docker compose exec backup backup.sh"; fi' 2>/dev/null
