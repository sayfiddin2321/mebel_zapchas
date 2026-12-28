#!/usr/bin/env bash
# MebelPOS'ni yangi Ubuntu serverga o'rnatadi. Qayta ishga tushirish xavfsiz: parollar va ma'lumotlar saqlanadi.
#   sudo bash ornatish.sh mebelpos.uz
set -euo pipefail
REPO="https://github.com/sayfiddin2321/mebel_zapchas.git"
DOMAIN="${1:-}"
say() { echo -e "\n\033[1;32m==> $*\033[0m"; }
die() { echo -e "\n\033[1;31mXATO: $*\033[0m" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "Buyruq boshiga sudo qo'shing."
[ -n "$DOMAIN" ] || read -rp "Domeningiz (masalan mebelpos.uz): " DOMAIN
DOMAIN="$(echo "$DOMAIN" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*##; s#^www\.##')"
[[ "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || die "Domen noto'g'ri: $DOMAIN"

if [ -z "${SKIP_DNS:-}" ]; then
  say "Domen shu serverga ulanganini tekshirish"
  IP="$(curl -4fsS -m 15 https://api.ipify.org)" || die "Internet yo'q."
  for h in "$DOMAIN" "api.$DOMAIN" "admin.$DOMAIN" "app.$DOMAIN"; do
    got="$(getent ahostsv4 "$h" | awk 'NR==1{print $1}' || true)"
    [ "$got" = "$IP" ] || die "$h -> ${got:-topilmadi}, kerak: $IP. Domen sozlamasida A yozuvlarini ($IP) qo'shing, 10-60 daqiqa kutib qayta ishga tushiring."
    echo "  $h -> $got"
  done
fi

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  say "Docker o'rnatish"
  curl -fsSL https://get.docker.com | sh
fi
command -v git >/dev/null || { apt-get update -q && apt-get install -yq git; }

# Xotira kam serverda yig'ish to'xtab qolmasligi uchun
if [ "$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)" -lt 3500 ] && [ -z "$(swapon --noheadings)" ] && [ ! -e /swapfile ]; then
  say "Qo'shimcha xotira (swap 2 GB)"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  echo "/swapfile none swap sw 0 0" >> /etc/fstab
fi
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null; ufw allow 443 >/dev/null
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$HERE/docker-compose.yml" ]; then cd "$HERE"
else
  [ -d /opt/mebelpos/.git ] || { say "Dasturni yuklash"; git clone -q "$REPO" /opt/mebelpos; }
  cd /opt/mebelpos/deploy
fi

if [ ! -f .env ]; then
  say "Sozlamalar va maxfiy parollar yaratish"
  umask 077
  sed -e "s/mebelpos\.uz/$DOMAIN/g" \
      -e "s/^SECRET_KEY=.*/SECRET_KEY=$(openssl rand -hex 48)/" \
      -e "s/^DB_PASSWORD=.*/DB_PASSWORD=$(openssl rand -hex 24)/" \
      -e "s/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=server/" .env.example > .env
  umask 022
elif ! grep -qx "DOMAIN=$DOMAIN" .env; then
  die ".env boshqa domen uchun yaratilgan. Domenni almashtirmoqchi bo'lsangiz $PWD/.env ni qo'lda tahrirlang."
fi
mkdir -p /var/www/mebelpos/media /var/backups/mebelpos

say "Dasturni yig'ish va ishga tushirish (5-15 daqiqa)"
docker compose up -d --build --wait --wait-timeout 300 || { docker compose logs --tail 40; die "Ishga tushmadi, yuqoridagi yozuvlarni yuboring."; }

has_admin() { docker compose exec -T backend python manage.py shell -c "from apps.accounts.models import User; print('BOR' if User.objects.filter(role='SUPER_ADMIN').exists() else 'YOQ')" | grep -q BOR; }
if [ -t 0 ] && ! has_admin; then
  say "Sizning Super Admin hisobingiz (parolni hech kimga bermang)"
  while :; do
    read -rp "Telefon raqamingiz (+998...): " raw
    digits="${raw//[^0-9]/}"; [ ${#digits} = 9 ] && digits="998$digits"
    [ ${#digits} = 12 ] && break
    echo "Raqam noto'g'ri."
  done
  docker compose exec backend python manage.py createsuperuser --phone "+$digits" --full_name "Super Admin"
fi

say "TAYYOR"
cat <<T
  Super admin (siz):        https://admin.$DOMAIN
  Kompyuter va iPhone:      https://app.$DOMAIN
  APK havolasi (mijozga):   https://$DOMAIN/apk   (APK ni superadmin > APK versiyalar bo'limiga yuklagach ishlaydi)
  Yangilash:                sudo bash $PWD/yangilash.sh
T
