# MebelPOS — SMS Shablonlari va Provayder Ulash Qo'llanmasi

Ushbu hujjatda MebelPOS tizimidan mijozlarga avtomatik boradigan **barcha 5 ta SMS matni** hamda **Eskiz.uz** / **PlayMobile** ulash tartibi tayyor holda berilgan.

---

## 1. Avtomatik yuboriladigan 5 ta SMS matni

MebelPOS nasiya rasmiylashtirilganda har bir qarz uchun avtomatik 5 ta SMS rejalashtiradi (qarz muddatidan oldin to'liq yopilsa qolgan SMSlar bekor qilinadi; qisman to'lansa har bir SMSda **qolgan haqiqiy qarz** ko'rsatiladi):

### 1) Nasiya berilgan zahoti (`ON_CREATE`)
```text
Hurmatli {mijoz_ismi}! '{dokon_nomi}' do'konidan {jami_summa} so'm miqdorida nasiya rasmiylashtirildi. Qolgan qarz: {qolgan_qarz} so'm. Qaytarish sanasi: {sana}. Tel: {dokon_tel}
```
**Misol:**
> Hurmatli Akmal! 'Toshkent Mebel Furnitura' do'konidan 1 500 000 so'm miqdorida nasiya rasmiylashtirildi. Qolgan qarz: 1 000 000 so'm. Qaytarish sanasi: 15.01.2027. Tel: +998901112233

### 2) Qaytarish sanasidan 3 kun oldin — soat 09:00 (`REMINDER_3D`)
```text
Eslatma ({dokon_nomi}): Hurmatli {mijoz_ismi}, nasiya to'lov muddatingizga 3 kun qoldi ({sana}). Qolgan qarz: {qolgan_qarz} so'm. Tel: {dokon_tel}
```

### 3) Qaytarish sanasidan 2 kun oldin — soat 09:00 (`REMINDER_2D`)
```text
Eslatma ({dokon_nomi}): Hurmatli {mijoz_ismi}, nasiya to'lov muddatingizga 2 kun qoldi ({sana}). Qolgan qarz: {qolgan_qarz} so'm. Tel: {dokon_tel}
```

### 4) Qaytarish sanasidan 1 kun oldin — soat 09:00 (`REMINDER_1D`)
```text
Eslatma ({dokon_nomi}): Hurmatli {mijoz_ismi}, ertaga ({sana}) nasiya to'lov muddati. Qolgan qarz: {qolgan_qarz} so'm. Tel: {dokon_tel}
```

### 5) Qaytarish kunining o'zida — soat 09:00 (`REMINDER_0D`)
```text
Eslatma ({dokon_nomi}): Hurmatli {mijoz_ismi}, bugun ({sana}) nasiya to'lov kuni. Qolgan qarz: {qolgan_qarz} so'm. Iltimos, o'z vaqtida to'lovni amalga oshiring. Tel: {dokon_tel}
```

---

## 2. Eskiz.uz ga ulash (O'zbekistonda eng qulay usul)

1. `https://my.eskiz.uz` saytida ro'yxatdan o'ting va balans to'ldiring.
2. **Shablonlar (Шаблоны)** bo'limiga kiring va yuqoridagi 5 ta matnni moderatsiyaga yuboring (o'zgaruvchi joylarga namuna qiymatlar yozib, izohga "Mebel do'koni nasiya eslatmalari" deb ko'rsating; Eskiz odatda 15–60 daqiqada tasdiqlaydi).
3. VPS serverda `/opt/mebelpos/deploy/.env` faylini ochib quyidagilarni kiriting:
   ```env
   SMS_PROVIDER=eskiz
   ESKIZ_EMAIL=sizning_email@example.com
   ESKIZ_PASSWORD=sizning_eskiz_parolingiz
   ESKIZ_FROM=4546
   ```
4. Serverni yangilang:
   ```bash
   cd /opt/mebelpos/deploy
   sudo docker compose up -d backend sms-worker
   ```

> **Eslatma:** Agar **PlayMobile** ishlatsangiz, `.env` ga `SMS_PROVIDER=playmobile`, `PLAYMOBILE_USERNAME`, `PLAYMOBILE_PASSWORD`, `PLAYMOBILE_ORIGINATOR=3700` yozishingiz kifoya — kodda PlayMobile provayderi ham tayyor ulab qo'yilgan!

---

## 3. Eskiz.uz ulanishini 1 buyruq bilan sinash

Serverda quyidagi buyruqni yozsangiz, Eskiz.uz loginini, balansingizni tekshiradi va telefoningizga 1 ta sinov SMS yuboradi:

```bash
cd /opt/mebelpos/deploy
sudo docker compose exec backend python manage.py test_sms +998901112233
```

Keyin Super Admin panelidan do'konning **SMS balansi** (`sms_balance`) > 0 ekanligini tekshiring va ilovada bitta test nasiya yarating — SMS 1–10 soniyada mijoz telefoniga yetib boradi va **Nasiya → SMS eslatmalar** bo'limida `Yuborildi` deb ko'rinadi.
