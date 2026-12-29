# MebelPOS — Serverga chiqarish (Production Deploy) Qo'llanmasi

Ushbu qo'llanma orqali loyihangizni **Ubuntu VPS serverga** to'liq xavfsiz, **HTTPS domen**, **Eskiz.uz SMS**, **3-qavatli Telegram Backup** va **Play Market'siz Android APK** bilan 15 daqiqada ishga tushirasiz.

---

## 1-qadam: VPS va Domen tayyorlash

- **Tavsiya etilgan VPS:** Ubuntu 22.04 yoki 24.04 LTS · **2 vCPU · 4 GB RAM · 60–80 GB NVMe SSD** (1–50 ta do'kon uchun yetadi; 100+ do'konda 4 vCPU / 8 GB RAM).
- **Domen DNS sozlamalari (faqat BITTA A-yozuv, subdomen shart emas!):**
  - `@` (`sizningdomeningiz.uz`) → `VPS_IP`

Barcha bo'limlar bitta domenning o'zida ochiladi:
- `https://sizningdomeningiz.uz` — Do'kon Web/Mobil ilovasi
- `https://sizningdomeningiz.uz/admin` — Super Admin paneli
- `https://sizningdomeningiz.uz/api/v1` — Backend API (APK to'g'ridan-to'g'ri shu yerga ulanadi)
- `https://sizningdomeningiz.uz/apk` — Mijozlar uchun to'g'ridan-to'g'ri APK yuklab olish havolasi

---

## 2-qadam: Serverga avtomatik o'rnatish

VPS serverga SSH orqali kiring va quyidagi buyruqni bering (`mebelpos.uz` o'rniga o'z domeningizni yozing):

```bash
git clone https://github.com/sayfiddin2321/mebel_zapchas.git /opt/mebelpos
cd /opt/mebelpos/deploy
sudo bash ornatish.sh sizningdomeningiz.uz
```

Skript avtomatik:
- DNS ni tekshiradi,
- Docker o'rnatadi,
- `deploy/.env` da uzun tasodifiy `SECRET_KEY` va `DB_PASSWORD` yaratadi (`DEBUG=False`),
- PostgreSQL + Django Backend + SMS Worker + Kunlik Backup + Next.js Super Admin + Lenis/GSAP WebApp + Caddy HTTPS ni ishga tushiradi,
- Sizdan **Super Admin** telefon raqami va parolini so'raydi.

---

## 3-qadam: Haqiqiy SMS (Eskiz.uz) va 3-qavatli Telegram Backupni ulash

Serverda `/opt/mebelpos/deploy/.env` faylini oching (`sudo nano /opt/mebelpos/deploy/.env`):

### A) Eskiz.uz SMS sozlamasi:
```env
SMS_PROVIDER=eskiz
ESKIZ_EMAIL=sizning_eskiz_emailingiz
ESKIZ_PASSWORD=sizning_eskiz_parolingiz
ESKIZ_FROM=4546
```

### B) 3-qavatli Telegram Backup (server yonib ketsa ham baza saqlanadi!):
1. Telegram'da `@BotFather` ga kiring → `/newbot` → bot tokenini oling (`BACKUP_TELEGRAM_BOT_TOKEN`).
2. O'zingiz uchun **yopiq Telegram kanal** oching (masalan `MebelPOS Backups`) va yaratgan botingizni shu kanalga **Admin** qilib qo'shing.
3. Kanalga bitta xabar yuborib, `@userinfobot` yoki `https://api.telegram.org/bot<TOKEN>/getUpdates` orqali kanal ID sini oling (masalan `-1001234567890`).
4. `.env` ga yozing:
```env
BACKUP_TELEGRAM_BOT_TOKEN=123456789:AAH...
BACKUP_TELEGRAM_CHAT_ID=-1001234567890
```

O'zgarishlarni qo'llang:
```bash
cd /opt/mebelpos/deploy
sudo docker compose up -d
```

Endi har kuni server:
1. PostgreSQL `pgdata` da saqlaydi,
2. `/var/backups/mebelpos/` da oxirgi 30 kunlik tekshirilgan `.dump` nusxalarni saqlaydi,
3. Har kunlik `.dump` faylni avtomatik yopiq Telegram kanalingizga tashlab turadi!

### Zaxiradan tiklash (favqulodda holatda 1 buyruq):
```bash
sudo bash /opt/mebelpos/deploy/scripts/restore_db.sh /var/backups/mebelpos/mebelpos_20261229_030000.dump
```

---

## 4-qadam: Android APK Imzo Kaliti (Keystore) va Tarqatish

1. Kompyuteringizda 1 marta [imzo_kaliti.ps1](file:///c:/Users/User/Desktop/mebel_zapchast/deploy/imzo_kaliti.ps1) ni ishga tushirib `.jks` imzo kalitini yarating.
2. **MUHIM:** Ushbu `.jks` fayl va parollarini kamida 2 ta xavfsiz joyda (fleshka + bulut) saqlang — keyingi APK yangilanishlari telefonlardagi offline bazani o'chirmasdan ustidan o'rnatilishi uchun shu kalit shart!
3. GitHub Actions → **`Android APK yig'ish`** orqali `domain: sizningdomeningiz.uz` deb yig'ib, `https://sizningdomeningiz.uz/admin` → **APK versiyalar** bo'limiga yuklang.
4. Do'kon egalariga faqat bitta havola berasiz: `https://sizningdomeningiz.uz/apk` — Play Market'siz to'g'ridan-to'g'ri yuklab o'rnatishadi va istalgan 4G/5G/Wi-Fi yoki offline rejimda ishlayveradi!
