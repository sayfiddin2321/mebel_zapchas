#!/bin/sh
set -e
# Faqat API konteyneri migratsiya qiladi (sms-worker boshqa buyruq bilan ishga tushadi)
if [ "$1" = "gunicorn" ]; then
  python manage.py migrate --noinput
  python manage.py createcachetable
fi
exec "$@"
