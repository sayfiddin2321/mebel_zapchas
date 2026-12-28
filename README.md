# MebelPOS — Mebel Zapchastlari Do'konlari uchun Multi-Tenant Offline-First ERP/POS Platformasi

Mebel furniturasi va zapchastlari do'konlari uchun ishlab chiqilgan **ko'p do'konli (SaaS)**, **internetsiz (Offline-First)** ishlaydigan **Lenis + GSAP** mobil ilova, 5 bosqichli nasiya-SMS tizimi, xodimlar davomat/oylik va Super Admin platformasi.

---

## Loyiha Tuzilmasi

- `docs/MASTER_TZ.md` — To'liq Master Texnik Topshiriq (TZ)
- `backend/` — **Django 5 + DRF + PostgreSQL/SQLite** markaziy API, multi-tenant izolyatsiya, 5-SMS avtomatizatsiyasi, offline sync engine, Excel/CSV hisobotlar va APK tarqatish
- `superadmin/` — **Next.js 15 + TypeScript + Tailwind CSS** Super Admin boshqaruv paneli
- `mobile-app/` — **React + Vite + Lenis + GSAP + Dexie (Offline IndexedDB) + Capacitor Android APK** (asosiy ilova: Android APK va kompyuter uchun veb-panel bitta koddan)
- `mobile/` — **Muzlatilgan** eski Flutter varianti. Yangi API bilan mos emas, unga funksiya qo'shilmaydi. Asosiy ilova: `mobile-app/`
- `deploy/` — **Docker Compose + Caddy (HTTPS) + PostgreSQL + Avtomatik SMS worker + Backup skripti**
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

## 3. Server, domen va APK

To'liq qo'llanma: [docs/SERVERGA_ORNATISH.md](docs/SERVERGA_ORNATISH.md)

- Serverga o'rnatish: `sudo bash deploy/ornatish.sh <domen>` (Docker, HTTPS, baza, zaxira)
- Yangilash: `sudo bash deploy/yangilash.sh`
- APK imzo kaliti (bir marta): `deploy/imzo_kaliti.ps1`
- Mijozlar uchun APK: Actions → **Android APK yig'ish**, keyin Super Admin → APK versiyalar
- Holat: `https://api.<domen>/api/health/`
- **Chek printeri:** telefonga RawBT ilovasini o'rnating va 58 mm Bluetooth printerni ulang. Bu savdo cheki, fiskal (soliq) cheki emas.
- `seed_demo` serverda ishlamaydi: demo parollar hammaga ma'lum

---

## 4. Ish qoidalari

- Savdo o'chirilmaydi va tahrirlanmaydi, faqat **qaytarish** orqali tuzatiladi.
- Offline savdo qoldiq yetmasa ham qabul qilinadi (tovar berib bo'lingan), jurnalga `DIQQAT!` yoziladi. Online savdoda qoldiq tekshiriladi.
- Kelish narxi: oxirgi kirim narxi.
- Internetsiz ishlaydi: savdo, kirim, nasiya to'lovi, xarajat, kassa, smena, davomat, yangi mahsulot. Internet kerak: qaytarish, tahrirlash, xodimlar, ta'minotchi to'lovi, hisobotlar.
- Obuna tugagach 3 kun muhlat bor, keyin yozish bloklanadi, ko'rish ochiq qoladi.
