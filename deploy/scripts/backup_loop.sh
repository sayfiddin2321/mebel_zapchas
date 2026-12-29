#!/bin/sh
# 3-qavatli kunlik zaxira:
# 1) PostgreSQL pgdata volume (serverda)
# 2) /backups papkasida 30 kunlik tekshirilgan .dump fayllar
# 3) BACKUP_TELEGRAM_BOT_TOKEN va BACKUP_TELEGRAM_CHAT_ID kiritilsa, har kecha yopiq Telegram kanalga avtomatik yuboradi!

if [ -n "${BACKUP_TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${BACKUP_TELEGRAM_CHAT_ID:-}" ]; then
  command -v curl >/dev/null 2>&1 || apk add --no-cache curl >/dev/null 2>&1 || true
fi

send_telegram_backup() {
  file="$1"
  fname="$2"
  [ -n "${BACKUP_TELEGRAM_BOT_TOKEN:-}" ] || return 0
  [ -n "${BACKUP_TELEGRAM_CHAT_ID:-}" ] || return 0
  command -v curl >/dev/null 2>&1 || { echo "OGOHLANTIRISH: curl yo'q, Telegramga yuborilmadi" >&2; return 0; }

  size="$(du -h "$file" | awk '{print $1}')"
  caption="MebelPOS kunlik zaxira (${DOMAIN:-server})%0AFayl: ${fname}%0AHajmi: ${size}%0ASana: $(date '+%Y-%m-%d %H:%M')"
  if curl -fsS -m 120 \
    -F "chat_id=${BACKUP_TELEGRAM_CHAT_ID}" \
    -F "caption=$(printf '%b' "$caption" | sed 's/%0A/\n/g')" \
    -F "document=@${file}" \
    "https://api.telegram.org/bot${BACKUP_TELEGRAM_BOT_TOKEN}/sendDocument" >/dev/null; then
    echo "Telegram kanalga yuborildi: $fname ($size)"
  else
    echo "OGOHLANTIRISH: Telegramga yuborishda xatolik (lokal nusxa saqlangan)" >&2
  fi
}

while true; do
  name="mebelpos_$(date +%Y%m%d_%H%M%S).dump"
  if pg_dump -Fc -f "/backups/$name.tmp" && pg_restore --list "/backups/$name.tmp" > /dev/null; then
    mv "/backups/$name.tmp" "/backups/$name"
    find /backups -name "mebelpos_*.dump" -mtime +30 -delete
    echo "Zaxira saqlandi: $name"
    send_telegram_backup "/backups/$name" "$name"
    sleep 86400
  else
    rm -f "/backups/$name.tmp"
    echo "XATO: zaxira olinmadi, 5 daqiqadan keyin qayta uriniladi" >&2
    sleep 300
  fi
done
