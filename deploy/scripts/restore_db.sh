#!/usr/bin/env bash
# Zaxira (.dump) fayldan bazani 1 buyruqda xavfsiz tiklash skripti.
# Ishlatish: sudo bash deploy/scripts/restore_db.sh /var/backups/mebelpos/mebelpos_YYYYMMDD_HHMMSS.dump
set -euo pipefail

DUMP_FILE="${1:-}"
[ -n "$DUMP_FILE" ] && [ -f "$DUMP_FILE" ] || { echo "XATO: .dump fayl manzilini ko'rsating." >&2; exit 1; }

DEPLOY_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$DEPLOY_DIR"
source .env

echo "==> 1/4: Zaxira fayl butunligini tekshirish..."
docker compose exec -T postgres pg_restore --list < "$DUMP_FILE" >/dev/null

echo "==> 2/4: Backend va SMS workerni vaqtincha to'xtatish..."
docker compose stop backend sms-worker

echo "==> 3/4: Bazani tiklash (${DB_NAME:-mebelpos})..."
docker compose exec -T postgres pg_restore \
  -U "${DB_USER:-mebelpos}" \
  -d "${DB_NAME:-mebelpos}" \
  --clean --if-exists --no-owner --no-privileges < "$DUMP_FILE"

echo "==> 4/4: Xizmatlarni qayta ishga tushirish..."
docker compose start backend sms-worker
echo "TAYYOR! Baza muvaffaqiyatli tiklandi."
