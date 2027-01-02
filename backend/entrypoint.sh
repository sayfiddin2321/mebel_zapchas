#!/bin/sh
set -e
# Faqat API konteyneri migratsiya qiladi (sms-worker boshqa buyruq bilan ishga tushadi)
if [ "$1" = "gunicorn" ]; then
  python manage.py migrate --noinput
  python manage.py createcachetable
  # Umumiy shtrix-kod bazasi: faqat yangi kodlar qo'shiladi
  python manage.py seed_catalog || true
fi
exec "$@"
