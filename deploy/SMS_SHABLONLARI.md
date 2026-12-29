# MebelPOS — Eskiz.uz SMS Ulash va 7 ta Tayyor Shablon (`exam-eclexem.uz`)

Ushbu qo'llanma orqali **Eskiz.uz** ni MebelPOS tizimiga 15 daqiqada to'liq ulaysiz.

---

## 1-QADAM: Eskiz.uz kabinetida ro'yxatdan o'tish va balans to'ldirish

1. `https://my.eskiz.uz` saytiga kiring (akkauntingiz bo'lmasa ro'yxatdan o'ting).
2. **Balans** bo'limidan hisobingizni to'ldiring (boshlanishiga 50 000 – 100 000 so'm bemalol yetadi).
3. **Muhim:** Yangi akkauntda jo'natuvchi nomi (**From / Nick**) standart **`4546`** bo'ladi (bepul va darhol ishlaydi). Keyinchalik xohlasangiz o'zingizning alohida brend nomingizni (masalan `MebelPOS`) ham Eskiz orqali rasmiylashtirishingiz mumkin.

---

## 2-QADAM: Eskiz.uz ga 7 ta SMS shablonini moderatsiyaga topshirish

`https://my.eskiz.uz` → chap menyudan **Шаблоны (Shablonlar)** → **Добавить шаблон (Shablon qo'shish)** ni bosing va quyidagi **7 ta matnni** bittama-bitta kiritib yuboring (Eskiz odatda 15–60 daqiqada tasdiqlaydi; izohga *"Do'kon mijozlari uchun nasiya to'lovi va eslatma xabarlari"* deb yozing).

> **DIQQAT:** Eskiz.uz da o'zgaruvchi joylar (ism, summa, sana) ko'pincha namuna qiymat bilan beriladi va Eskiz avtomatik shablonlaydi — pastda har birining **tizim yuboradigan aniq matni** berilgan, aynan shunday ko'chirib yuboring!

### 1. Nasiya olgan zahoti (`ON_CREATE`)
```text
Hurmatli Akmal! 'Toshkent Mebel' do'konidan 1 500 000 so'm miqdorida nasiya rasmiylashtirildi. Qolgan qarz: 1 000 000 so'm. Qaytarish sanasi: 15.01.2027. Tel: +998901112233
```

### 2. Qaytarish sanasidan 3 kun oldin — 09:00 (`REMINDER_3D`)
```text
Eslatma (Toshkent Mebel): Hurmatli Akmal, nasiya to'lov muddatingizga 3 kun qoldi (15.01.2027). Qolgan qarz: 1 000 000 so'm. Tel: +998901112233
```

### 3. Qaytarish sanasidan 2 kun oldin — 09:00 (`REMINDER_2D`)
```text
Eslatma (Toshkent Mebel): Hurmatli Akmal, nasiya to'lov muddatingizga 2 kun qoldi (15.01.2027). Qolgan qarz: 1 000 000 so'm. Tel: +998901112233
```

### 4. Qaytarish sanasidan 1 kun oldin — 09:00 (`REMINDER_1D`)
```text
Eslatma (Toshkent Mebel): Hurmatli Akmal, ertaga (15.01.2027) nasiya to'lov muddati. Qolgan qarz: 1 000 000 so'm. Tel: +998901112233
```

### 5. Qaytarish kunining o'zida — 09:00 (`REMINDER_0D`)
```text
Eslatma (Toshkent Mebel): Hurmatli Akmal, bugun (15.01.2027) nasiya to'lov kuni. Qolgan qarz: 1 000 000 so'm. Iltimos, o'z vaqtida to'lovni amalga oshiring. Tel: +998901112233
```

### 6. Qisman to'lov qilganda — darhol (`PARTIAL_PAYMENT`)
```text
Hurmatli Akmal! 'Toshkent Mebel' do'koniga 400 000 so'm nasiya to'lovi qabul qilindi. Qolgan qarz: 600 000 so'm. Qaytarish sanasi: 15.01.2027. Tel: +998901112233
```

### 7. Qarz to'liq yopilganda — darhol (`PAID_OFF`)
```text
Hurmatli Akmal! 'Toshkent Mebel' do'koniga 600 000 so'm to'lov qabul qilindi. Nasiya qarzingiz to'liq yopildi! Ishonchingiz uchun rahmat. Tel: +998901112233
```

*(Qarz muddatidan oldin to'liq yopilsa, qolgan 3/2/1/0 kunlik eslatma SMSlari avtomatik bekor qilinadi!)*

---

## 3-QADAM: Eskiz.uz API Email va API Parolni olish

1. `https://my.eskiz.uz` da o'ng yuqori burchakdan **Profil (Настройки / API)** bo'limiga kiring.
2. U yerda ko'rsatilgan:
   - **Email** (`ESKIZ_EMAIL`)
   - **API Parol / Secret key** (`ESKIZ_PASSWORD`) — *Diqqat: bu kabinetga kirish parolingizdan farq qilishi mumkin, aynan API parolni ko'chirib oling!*

---

## 4-QADAM: `exam-eclexem.uz` serveriga Eskiz.uz ni ulash

Serveringizda (`exam-eclexem.uz`) `/opt/mebelpos/deploy/.env` faylini oching:

```bash
sudo nano /opt/mebelpos/deploy/.env
```

Quyidagi 4 qatorni to'ldiring:
```env
SMS_PROVIDER=eskiz
ESKIZ_EMAIL=sizning_eskiz_emailingiz@gmail.com
ESKIZ_PASSWORD=sizning_eskiz_api_parolingiz
ESKIZ_FROM=4546
```

Saqlab (`Ctrl+O`, `Enter`, `Ctrl+X`), backend va sms-workerni qayta ishga tushiring:
```bash
cd /opt/mebelpos/deploy
sudo docker compose up -d backend sms-worker
```

---

## 5-QADAM: Ulanishni 1 buyruq bilan tekshirish

O'z telefon raqamingizga 1 ta sinov SMS yuborib tekshiring:
```bash
cd /opt/mebelpos/deploy
sudo docker compose exec backend python manage.py test_sms +998901112233
```

Agar ekranda **`Eskiz.uz ulanish OK! Balans: ...`** va **`SMS yuborildi!`** chiqsa — hammasi 100% ulandi!
Endi MebelPOS ilovasida bitta nasiya bersangiz, qisman to'lov qilsangiz va yopsangiz — barcha SMSlar **1–10 soniyada** telefonga keladi!
