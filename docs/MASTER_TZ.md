# MASTER TECHNICAL SPECIFICATION (TZ)
## Mebel Zapchastlari Do'konlari uchun Multi-Tenant Offline-First ERP / POS Platformasi (`MebelPOS`)

**Versiya:** 1.0  
**Tuzilgan sana:** 2026  
**Arxitektura:** Multi-Tenant SaaS (Django + DRF + PostgreSQL) + Super Admin (Next.js + TypeScript) + Offline-First Mobile App (React + Dexie + Capacitor, Android APK va veb-panel)

---

## 1. Loyiha Maqsadi va Umumiy Konsepsiya

`MebelPOS` — mebel ehtiyot qismlari (furnitura, zapchastlar: petlya, napravlyayushiy, ruchka, profil, shurup, kley, kromka va h.k.) do'konlari uchun mo'ljallangan, **internetsiz ham to'liq ishlaydigan**, o'ta sodda va tezkor mobil savdo, ombor, nasiya-SMS va xodimlar boshqaruvi platformasi.

### Tasdiqlangan Asosiy Qarorlar
1. **Bitta mobil ilova (Rollarga ajratilgan):** Do'kon egasi (`SHOP_OWNER`) va ishchilar (`EMPLOYEE`) bitta Android APK ilovadan foydalanadi. Ishchilarning huquqlari do'kon egasi tomonidan cheklanadi.
2. **Bitta mijoz = Bitta do'kon:** Har bir ro'yxatdan o'tgan biznes egasi bitta mustaqil do'kon (`Shop`) boshqaradi. Barcha ma'lumotlar `shop_id` darajasida qat'iy izolyatsiya qilinadi.
3. **Nasiya SMS avtomatlashtirish (Jami 5 ta SMS):**
   - `ON_CREATE`: Nasiya rasmiylashtirilishi bilan darhol.
   - `REMINDER_3D`: Qaytarish sanasidan 3 kun oldin.
   - `REMINDER_2D`: Qaytarish sanasidan 2 kun oldin.
   - `REMINDER_1D`: Qaytarish sanasidan 1 kun oldin.
   - `REMINDER_0D`: Qaytarish sanasining o'zida.
4. **Google Play Market talab qilinmaydi:** Ilova `.apk` fayl sifatida to'g'ridan-to'g'ri platforma domenidan yuklab olinadi va ichki yangilanish mexanizmi (In-App Update check) orqali yangilanadi.
5. **Offline-First:** Internet uzilganda barcha savdo, kirim, chiqim, nasiya, to'lov va davomat amallari telefondagi mahalliy SQLite bazasiga yoziladi. Internet qaytishi bilan fondagi Sync Engine avtomatik tarzda server bilan sinxronlashadi.

---

## 2. Tizim Arxitekturasi

```
[Super Admin Panel]         [Android APK (Do'kon 1..N)]
Next.js + TypeScript        React + Dexie (Offline Queue)
        |                               |
        +----------- HTTPS / REST ------+
                         |
                 [Nginx Reverse Proxy]
            api.mebelpos.uz / admin.mebelpos.uz
                         |
          [Django 5 + Django REST Framework]
          ├── Auth & RBAC (JWT)
          ├── Multi-Tenant Isolation (shop_id)
          ├── Sync Engine (Push/Pull, Idempotent UUID, Stock Ledger)
          ├── SMS Automation Worker (Eskiz.uz / PlayMobile)
          └── APK Release Distribution
                         |
               [PostgreSQL 16 + Redis]
```

---

## 3. Foydalanuvchi Rollari va Ruxsatlar (RBAC)

| Rol | Kirish joyi | Huquqlar |
|---|---|---|
| `SUPER_ADMIN` | Next.js Web Panel | Barcha do'konlarni yaratish/bloklash, tarif va obunalar, SMS sarfi va loglar, APK versiyalarini joylash, zaxira nusxalari, tizim statistikasi. |
| `SHOP_OWNER` | Mobil ilova (APK) | O'z do'konida to'liq huquq: mahsulotlar, narxlar, ombor, kirim, savdo, nasiya, xarajatlar, kassa, xodimlar qo'shish, davomat tasdiqlash, oylik hisoblash, hisobotlar, SMS sozlamalari. |
| `EMPLOYEE` | Mobil ilova (APK) | Ruxsat etilgan modullar: savdo qilish, mahsulot qoldig'i/joyini ko'rish, kirim kiritish (ruxsat bo'lsa), o'zining keldi-ketdi davomatini belgilash va o'z oylik tarixini ko'rish. Kelish narxi va umumiy foyda yashirilishi mumkin. |

---

## 4. Funksional Modullar

### 4.1. Mahsulotlar va Ombor (Inventory)
- **O'lchov birliklari:** `dona`, `kg`, `pachka`, `quti`, `metr`, `litr` hamda foydalanuvchi qo'shadigan maxsus birliklar.
- **Birlik konvertatsiyasi:** Bitta mahsulot uchun asosiy birlik (masalan `dona`) va qo'shimcha birliklar (masalan `1 pachka = 100 dona`, `1 quti = 10 pachka`). Kirim pachkada qilinganda omborga avtomatik asosiy birlikda qo'shiladi; savdo esa xoh pachkada, xoh donada amalga oshiriladi.
- **Mahsulot kartasi:** Nomi, shtrix-kod, kategoriya, kelish narxi, sotish narxi, joriy qoldiq, minimal qoldiq (kam qolganda ogohlantirish), ombordagi aniq joylashuv (`A-01`, `B-03`, `2-qator`).
- **Narxlar tarixi:** Har safar kelish yoki sotish narxi o'zgarganda avtomatik `PriceHistory` yoziladi.
- **Inventarizatsiya:** Haqiqiy sanoq va tizimdagi qoldiqni solishtirish, tafovutni avtomatik `StockMovement` orqali tuzatish.

### 4.2. Kirim va Yetkazib Beruvchilar (Stock-In)
- Yetkazib beruvchilar bazasi (ism, kompaniya, telefon, izoh).
- Kirim hujjati: bir nechta mahsulot, tanlangan o'lchov birligi, miqdor, kelish narxi. Omborga delta (`+qty`) ko'rinishida qo'shiladi.

### 4.3. Savdo, Qaytarish, Kassa va Chiqim (POS & Finance)
- **Savdo turlari:** `CASH` (Naqd), `CARD` (Karta/O'tkazma), `NASIYA` (To'liq nasiya), `MIXED` (Boshlang'ich to'lov + Nasiya).
- **Tezkor sotuv:** Shtrix-kod skaner yoki nom/joylashuv bo'yicha qidiruv, birlik tanlash, 2 bosishda chekni yakunlash.
- **Qaytarilgan tovar (Return):** Savdoni qisman yoki to'liq qaytarish — tovar omborga qaytadi, kassa yoki nasiya qarzi avtomatik kamayadi.
- **Kassa va Chiqim:** Kunlik naqd/karta kassa balansi; xarajatlar (ijara, transport, kommunal, tushlik, boshqa) kategoriyalar bo'yicha yuritiladi.

### 4.4. Nasiya va 5-SMS Avtomatlashtirish
- **Nasiya kartasi:** Mijoz ism-familiyasi, telefon raqami (`+998XXXXXXXXX`), olingan mahsulotlar ro'yxati, umumiy summa, boshlang'ich to'lov, qolgan qarz, berilgan sana, qaytarish muddati (`due_date`), to'lovlar tarixi.
- **Bo'lib to'lash (Qisman yopish):** Har bir to'lov qolgan qarzni kamaytiradi, kassaga tushadi va chek/tarixda qayd etiladi.
- **SMS qoidalari:**
  1. Nasiya yaratilishi bilan 5 ta rejalashtirilgan SMS yozuvi yaratiladi (`ON_CREATE`, `REMINDER_3D`, `REMINDER_2D`, `REMINDER_1D`, `REMINDER_0D`).
  2. Unikallik: `(debt_id, sms_type)` noyob cheklovi sababli bitta SMS hech qachon takroran yuborilmaydi.
  3. Muddatidan oldin to'liq yopilsa, barcha `PENDING` SMSlar avtomatik `CANCELLED` holatiga o'tadi.
  4. Qisman to'lov qilinsa, keyingi eslatma SMS yuborilish paytida joriy `remaining_amount` dinamik hisoblanib matnga qo'yiladi.
  5. Yuborishda xatolik bo'lsa (`FAILED`), tizim `max_retries=3` marta qayta urinadi.
  6. Offline holat: Telefon internetsiz bo'lganda nasiya SQLite'da saqlanadi; internet tiklanib `sync/push` ishlashi bilan server darhol SMSlarni rejalashtiradi va `ON_CREATE` SMSni yuboradi.

### 4.5. Xodimlar, Davomat va Oylik (HR)
- **Davomat (Keldi-Ketdi):** Xodim o'z telefonidan `Keldi` va `Ketdi` tugmasini bosadi. Tizim kelish vaqtini belgilangan ish boshlanish vaqti bilan solishtirib kechikish daqiqalarini hisoblaydi. Do'kon egasi davomatni tasdiqlaydi (`APPROVED`).
- **Oylik hisoblash:** Oylik (`MONTHLY`), kunbay (`DAILY`) yoki soatbay (`HOURLY`) tariflar.
- **Oylik operatsiyalari:** `ADVANCE` (Avans), `BONUS` (Mukofot), `FINE` (Jarima/Ushlanma), `SALARY_PAYMENT` (Oylik to'lovi). Har oy uchun qolgan oylik avtomatik hisoblanadi.

### 4.6. Hisobotlar, Eksport va Audit Jurnali
- Kunlik, oylik, davriy savdo, foyda, xarajat, nasiya qoldig'i va kassa hisobotlari.
- Kam qolgan mahsulotlar ro'yxati (`stock_qty <= min_stock`).
- CSV/Excel yuklab olish.
- **AuditLog:** Kim, qachon, qaysi obyektni yaratgan/o'zgartirgan/o'chirganini to'liq qayd etish.

---

## 5. Offline-First Sinxronlash Arxitekturasi

1. **Noyob ID (`client_uuid`):** Mobil ilovada yaratilgan har bir obyektga UUIDv4 beriladi.
2. **Idempotency (Ikki marta hisoblanmaslik):** Server `client_uuid` bo'yicha tekshiradi — agar amal allaqachon qayta ishlangan bo'lsa, takroran yaratmaydi va mavjud server IDsini qaytaradi.
3. **Konfliktlarni hal qilish (Stock Ledger):** Ombor qoldig'i to'g'ridan-to'g'ri ustidan yozilmaydi (`stock = 50` emas), balki barcha savdo/kirim/qaytarish/inventarizatsiya `StockMovement` delta (`-2`, `+10`) sifatida qo'llaniladi. Shu sababli 2 ta telefon bir vaqtda offline savdo qilsa ham, qoldiq 100% aniq hisoblanadi.
4. **Push & Pull sikli:**
   - `POST /api/v1/sync/push/` — telefondagi `sync_queue`dagi barcha kutilayotgan operatsiyalarni tartib bilan yuboradi.
   - `GET /api/v1/sync/pull/?since_version=<N>` — serverdagi yangi o'zgarishlarni (yoki yangi telefonga o'tilganda to'liq bazani `since_version=0` orqali) yuklab oladi.

---

## 6. Super Admin Paneli va SaaS Boshqaruvi

- Yangi do'kon ochish va do'kon egasi akkauntini yaratish.
- Do'konni faollashtirish / vaqtincha bloklash (`is_active`).
- Tarif rejalari (`Start`, `Pro`, `Biznes`) — maksimal xodimlar soni, oylik SMS limiti, narxi.
- Obunalar va to'lovlar tarixi.
- Barcha do'konlar kesimida savdo, foydalanuvchilar, SMS sarfi va oxirgi sinxronlash vaqti monitoringi.
- APK versiyalarini boshqarish (versiya raqami, majburiy yangilash bayrog'i, o'zgarishlar ro'yxati, APK yuklab olish manzili).
- Bir bosishda ma'lumotlar bazasi zaxira nusxasini (backup) olish.

---

## 7. Server, Domen va APK Tarqatish

- **VPS:** Ubuntu 22.04/24.04 LTS (2 vCPU, 4 GB RAM — 100+ do'kon uchun bemalol yetadi).
- **Domen tuzilmasi:**
  - `api.mebelpos.uz` — Django REST API & APK download endpoint
  - `admin.mebelpos.uz` — Next.js Super Admin Panel
- **APK o'rnatish:** Do'kon egasi `https://api.mebelpos.uz/api/v1/app/download/` havolasi orqali APK faylni yuklab oladi va telefoniga o'rnatadi. Yangi versiya chiqqanda ilova ichida avtomatik bildirishnoma chiqadi.
