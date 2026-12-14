#!/usr/bin/env bash
# Pull the latest code and restart the API with ZERO downtime:
# start new copies → wait until healthy → stop the old ones.
# If the new version fails its health check, the old copies keep running.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Missing .env — cp .env.example .env and fill it"; exit 1; }
REPLICAS=$(grep -E '^BACKEND_REPLICAS=' .env | cut -d= -f2); REPLICAS=${REPLICAS:-2}

if [ "${1:-}" != "--no-pull" ]; then
  echo "==> git pull"
  git -C ../.. pull --ff-only
fi

echo "==> Building backend image"
docker compose build backend backup

echo "==> Starting database, redis, load balancer, tunnel, backups"
docker compose up -d db redis caddy tunnel backup
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qc "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"' >/dev/null || true

OLD=$(docker compose ps -q backend || true)

if [ -z "$OLD" ]; then
  echo "==> First start: $REPLICAS backend copies"
  docker compose up -d --scale backend="$REPLICAS" backend scheduler
else
  echo "==> Rolling update: starting $REPLICAS new copies next to the old ones"
  OLD_COUNT=$(echo "$OLD" | wc -l)
  docker compose up -d --no-deps --no-recreate --scale backend=$((OLD_COUNT + REPLICAS)) backend
  NEW=$(comm -13 <(echo "$OLD" | sort) <(docker compose ps -q backend | sort))

  echo "==> Waiting for the new copies to pass their health check"
  ok=0
  for i in $(seq 1 60); do
    unhealthy=0
    for c in $NEW; do
      s=$(docker inspect -f '{{.State.Health.Status}}' "$c")
      [ "$s" = "healthy" ] || unhealthy=1
    done
    [ $unhealthy -eq 0 ] && { ok=1; break; }
    sleep 3
  done

  if [ $ok -ne 1 ]; then
    echo "❌ New version did not become healthy in 3 min — rolling back, old copies stay live."
    for c in $NEW; do docker logs --tail 40 "$c" || true; done
    docker rm -f $NEW
    exit 1
  fi

  echo "==> New copies healthy — retiring the old ones (they finish open requests first)"
  sleep 6   # let caddy's DNS refresh see the new copies
  docker stop -t 30 $OLD >/dev/null
  docker rm $OLD >/dev/null
  docker compose up -d --no-deps --force-recreate scheduler
fi

docker image prune -f >/dev/null
echo "✅ Deployed. Status:"
"$(dirname "$0")/status.sh"
