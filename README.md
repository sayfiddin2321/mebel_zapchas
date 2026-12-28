# MebelPOS — Mebel Zapchastlari Do'konlari uchun Multi-Tenant Offline-First ERP/POS Platformasi

Mebel furniturasi va zapchastlari do'konlari uchun ishlab chiqilgan **ko'p do'konli (SaaS)**, **internetsiz (Offline-First)** ishlaydigan **Lenis + GSAP** mobil ilova, 5 bosqichli nasiya-SMS tizimi, xodimlar davomat/oylik va Super Admin platformasi.

---

## Loyiha Tuzilmasi

- `docs/MASTER_TZ.md` — To'liq Master Texnik Topshiriq (TZ)
- `backend/` — **Django 5 + DRF + PostgreSQL/SQLite** markaziy API, multi-tenant izolyatsiya, 5-SMS avtomatizatsiyasi, offline sync engine, Excel/CSV hisobotlar va APK tarqatish
- `superadmin/` — **Next.js 15 + TypeScript + Tailwind CSS** Super Admin boshqaruv paneli
- `mobile-app/` — **React + Vite + Lenis + GSAP + Dexie (Offline IndexedDB) + Capacitor Android APK** (asosiy ilova: Android APK va kompyuter uchun veb-panel bitta koddan)
- `mobile/` — **Muzlatilgan** eski Flutter varianti. Yangi API bilan mos emas, unga funksiya qo'shilmaydi. Asosiy ilova: `mobile-app/`
- `deploy/` — **Docker Compose + Nginx + PostgreSQL + Avtomatik SMS worker + Backup skripti**
- `.github/workflows/ci.yml` — har push'da testlar, build va Docker tekshiruvi
- `.github/workflows/build-apk.yml` — imzolangan Android `.apk` yig'ish (Play Market'siz)

---

## 1. Hammasi Birdaniga Ishga Tushirish (Local Test)

PowerShell'da:
```powershell
.\start_local.ps1
```

- **Backend API & Swagger:** `http://127.0.0.1:8000/api/docs/`
- **Super Admin Panel:** `http://localhost:3000` (`+998900000001` / `admin123`)
- **Mobile App (Lenis + GSAP, Offline-First):** `http://localhost:5173` (`+998901112233` / `owner123` yoki xodim: `+998901112244` / `emp123`)

---

## 2. Testlar

```powershell
cd backend
.\.venv\Scripts\python.exe manage.py test apps
.\.venv\Scripts\python.exe scripts\verify_all_e2e.py
```

`verify_all_e2e.py` vaqtinchalik alohida bazada ishlaydi, lokal ma'lumotlaringizga tegmaydi.

---

## 3. Android APK

### Bir marta: imzo kaliti
Android yangilanishni faqat **bir xil kalit** bilan imzolangan APK uchun qabul qiladi. Kalit yo'qolsa, barcha mijozlar ilovani o'chirib qayta o'rnatishi kerak bo'ladi. Uni ikki joyda xavfsiz saqlang.

```bash
keytool -genkeypair -v -storetype PKCS12 -keystore release.keystore -alias mebelpos -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 release.keystore
```

GitHub → Settings → Secrets → Actions:
- `ANDROID_KEYSTORE_BASE64` — ikkinchi buyruq natijasi
- `ANDROID_KEYSTORE_PASSWORD` — kalit paroli
- `ANDROID_KEY_ALIAS` — `mebelpos`

### Har reliz
1. Actions → **Android APK yig'ish** → Run workflow (server manzili va versiya nomi).
2. Tayyor faylni **Artifacts** bo'limidan oling.
3. Super Admin → Relizlar: APK havolasi va ish natijasida ko'rsatilgan `version_code` ni kiriting. Ilovalar yangilanish xabarini ko'rsatadi.

Eski `app-debug.apk` boshqa kalit bilan imzolangan: uni o'rnatganlar avval sinxronlab, keyin o'chirib, yangisini o'rnatishi kerak.

**Chek printeri:** telefonga RawBT ilovasini o'rnating va 58 mm Bluetooth printerni ulang. Bu savdo cheki, fiskal (soliq) cheki emas.

---

## 4. Serverga o'rnatish (Ubuntu VPS)

DNS: `api.`, `admin.`, `app.mebelpos.uz` → server IP. Docker, nginx va certbot o'rnatilgan bo'lsin.

```bash
sudo git clone <repo> /opt/mebelpos && cd /opt/mebelpos/deploy
cp .env.example .env && nano .env        # SECRET_KEY, DB_PASSWORD, domenlar, SMS
sudo mkdir -p /var/www/mebelpos/media /var/backups/mebelpos
sudo docker compose up -d --build        # migratsiyalar avtomatik
sudo docker compose exec backend python manage.py createsuperuser

sudo cp nginx/nginx.conf /etc/nginx/sites-available/mebelpos
sudo ln -s /etc/nginx/sites-available/mebelpos /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d api.mebelpos.uz -d admin.mebelpos.uz -d app.mebelpos.uz
```

- **Yangilash:** `git pull && sudo docker compose up -d --build`
- **Holat:** `https://api.mebelpos.uz/api/health/` (UptimeRobot kabi xizmatga ulang)
- **Haqiqiy SMS:** Eskiz yoki PlayMobile bilan shartnoma va shablon tasdig'idan keyin `.env` da `SMS_PROVIDER` va login/parol
- `seed_demo` serverda ishlamaydi: demo parollar hammaga ma'lum

### Zaxira
`backup` konteyneri har kuni `/var/backups/mebelpos` ga nusxa oladi (30 kun saqlanadi). Server diski buzilsa shu nusxalar ham yo'qoladi, shuning uchun papkani boshqa joyga ham ko'chirib turing. Tiklash (mavjud bazani almashtiradi):

```bash
sudo docker compose stop backend sms-worker
sudo docker compose exec -T backup pg_restore --clean --if-exists -d mebelpos /backups/<fayl>.dump
sudo docker compose start backend sms-worker
```

---

## 5. Ish qoidalari

- Savdo o'chirilmaydi va tahrirlanmaydi, faqat **qaytarish** orqali tuzatiladi.
- Offline savdo qoldiq yetmasa ham qabul qilinadi (tovar berib bo'lingan), jurnalga `DIQQAT!` yoziladi. Online savdoda qoldiq tekshiriladi.
- Kelish narxi: oxirgi kirim narxi.
- Internetsiz ishlaydi: savdo, kirim, nasiya to'lovi, xarajat, kassa, smena, davomat, yangi mahsulot. Internet kerak: qaytarish, tahrirlash, xodimlar, ta'minotchi to'lovi, hisobotlar.
- Obuna tugagach 3 kun muhlat bor, keyin yozish bloklanadi, ko'rish ochiq qoladi.
