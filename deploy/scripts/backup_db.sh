#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="/var/backups/mebelpos"
TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
mkdir -p "$BACKUP_DIR"

docker compose -f /opt/mebelpos/deploy/docker-compose.yml exec -T postgres \
  pg_dump -U "${DB_USER:-mebelpos}" "${DB_NAME:-mebelpos}" | gzip > "$BACKUP_DIR/mebelpos_${TIMESTAMP}.sql.gz"

# Keep last 30 days of backups
find "$BACKUP_DIR" -type f -name "*.sql.gz" -mtime +30 -delete
echo "Backup saqlandi: $BACKUP_DIR/mebelpos_${TIMESTAMP}.sql.gz"
