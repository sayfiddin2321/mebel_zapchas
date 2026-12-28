# MebelPOS — Mebel Zapchastlari Do'konlari uchun Multi-Tenant Offline-First ERP/POS Platformasi

Mebel furniturasi va zapchastlari do'konlari uchun ishlab chiqilgan **ko'p do'konli (SaaS)**, **internetsiz (Offline-First)** ishlaydigan **Lenis + GSAP** mobil ilova, 5 bosqichli nasiya-SMS tizimi, xodimlar davomat/oylik va Super Admin platformasi.

---

## Loyiha Tuzilmasi

- `docs/MASTER_TZ.md` — To'liq Master Texnik Topshiriq (TZ)
- `backend/` — **Django 5 + DRF + PostgreSQL/SQLite** markaziy API, multi-tenant izolyatsiya, 5-SMS avtomatizatsiyasi, offline sync engine, Excel/CSV hisobotlar va APK tarqatish
- `superadmin/` — **Next.js 15 + TypeScript + Tailwind CSS** Super Admin boshqaruv paneli
- `mobile-app/` — **React + Vite + Lenis + GSAP + Dexie (Offline IndexedDB) + Capacitor Android APK** (asosiy Lenis+GSAP offline mobil ilova)
- `mobile/` — Muqobil **Flutter + SQLite** mobil ilova manba kodi
- `deploy/` — **Docker Compose + Nginx + PostgreSQL + Avtomatik SMS worker + Backup skripti**
- `.github/workflows/build-apk.yml` — GitHub Actions orqali tayyor Android `.apk` yig'ish (Play Market'siz)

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

## 2. Jonli End-to-End Testni Qayta Ishlatish

```powershell
cd backend
.\.venv\Scripts\python.exe manage.py test apps.sync.tests -v 2
.\.venv\Scripts\python.exe scripts\verify_all_e2e.py
```

---

## 3. Android APK Faylni Qayerdan Olasiz? (Play Market'siz)

Kompyuteringizda Java/Android SDK o'rnatilmaganligi sababli APK faylni olishning **2 ta oson yo'li** bor:

### 1-usul (Eng tez va bepul — GitHub Actions, 3 daqiqa):
1. Loyihani GitHub repository'ga yuklang (`git init && git add . && git commit -m "init" && git push`).
2. GitHub'da **Actions → Build Android APK (Lenis + GSAP Capacitor) → Run workflow** tugmasini bosing.
3. `api_base_url` maydoniga serveringiz manzilini yozing (masalan `https://api.mebelpos.uz/api/v1`).
4. 3 daqiqada **Artifacts** bo'limidan tayyor **`mebelpos-android-apk`** (`app-debug.apk`) faylini yuklab oling, telefonga tashlab o'rnating — Play Market shart emas!

### 2-usul (Kompyuterda lokal yig'ish):
Java 17 + Android Studio o'rnatilgach:
```powershell
cd mobile-app
npm.cmd run build
npx.cmd cap add android
npx.cmd cap sync android
cd android
.\gradlew.bat assembleDebug
```
Tayyor APK manzili: `mobile-app/android/app/build/outputs/apk/debug/app-debug.apk`.

### Hozirning o'zida telefonda sinab ko'rish (APK'siz):
1. `.\start_local.ps1` ni ishga tushiring.
2. Kompyuter va telefon bitta Wi-Fi'da bo'lsin.
3. Telefondagi Chrome'da `http://<KOMPYUTER_IP>:5173` ni oching va **"Asosiy ekranga qo'shish" (Add to Home Screen)** bosing — to'liq offline ishlaydigan Lenis + GSAP ilova sifatida ishlayveradi!
