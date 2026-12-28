#!/usr/bin/env bash
# Serverdagi dasturni GitHub'dagi oxirgi holatga yangilaydi. Avval bazadan zaxira olinadi.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Buyruq boshiga sudo qo'shing." >&2; exit 1; }
cd "$(dirname "$0")"
f="/backups/mebelpos_$(date +%Y%m%d_%H%M%S).dump"
docker compose exec -T backup sh -c "pg_dump -Fc -f $f.tmp && mv $f.tmp $f"
echo "Zaxira: /var$f" | sed 's#/var/backups#/var/backups/mebelpos#'
git pull --ff-only
docker compose up -d --build --wait --wait-timeout 300
docker image prune -f >/dev/null
echo "Yangilandi: $(git log -1 --format='%h %s')"
