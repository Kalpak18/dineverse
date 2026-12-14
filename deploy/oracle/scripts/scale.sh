#!/usr/bin/env bash
# Change how many API copies run:  ./scripts/scale.sh 4
# Each copy needs ~200–400 MB RAM and holds up to DB_POOL_MAX connections.
set -euo pipefail
cd "$(dirname "$0")/.."
N=${1:?usage: scale.sh <copies>}
[[ "$N" =~ ^[0-9]+$ ]] && [ "$N" -ge 1 ] || { echo "copies must be a number ≥ 1"; exit 1; }

POOL=$(grep -E '^DB_POOL_MAX=' .env | cut -d= -f2); POOL=${POOL:-15}
MAXC=$(grep -E '^PG_MAX_CONNECTIONS=' .env | cut -d= -f2); MAXC=${MAXC:-200}
NEED=$(( N * POOL + 5 + 10 ))
if [ "$NEED" -gt "$MAXC" ]; then
  echo "⚠️  $N copies × $POOL connections = $NEED > PG_MAX_CONNECTIONS ($MAXC)."
  echo "    Lower DB_POOL_MAX or raise PG_MAX_CONNECTIONS in .env first."; exit 1
fi

sed -i "s/^BACKEND_REPLICAS=.*/BACKEND_REPLICAS=$N/" .env
docker compose up -d --no-deps --no-recreate --scale backend="$N" backend
echo "✅ Now running $N backend copies (caddy picks them up within 5 s)."
