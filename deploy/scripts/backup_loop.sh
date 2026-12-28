#!/bin/sh
# Kunlik zaxira. Avval vaqtinchalik faylga yozamiz: yarim qolgan nusxa haqiqiydek ko'rinmasin.
while true; do
  name="mebelpos_$(date +%Y%m%d_%H%M%S).dump"
  if pg_dump -Fc -f "/backups/$name.tmp" && pg_restore --list "/backups/$name.tmp" > /dev/null; then
    mv "/backups/$name.tmp" "/backups/$name"
    find /backups -name "mebelpos_*.dump" -mtime +30 -delete
    echo "Zaxira saqlandi: $name"
    sleep 86400
  else
    rm -f "/backups/$name.tmp"
    echo "XATO: zaxira olinmadi, 5 daqiqadan keyin qayta uriniladi" >&2
    sleep 300
  fi
done
