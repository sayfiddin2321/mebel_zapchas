# MebelPOS'ni ishga tushirish: server, domen, APK

## Qanday ishlaydi

```
Mijoz telefoni (APK) ──┐
Kompyuter / iPhone  ───┼── internet ──> SIZNING SERVERINGIZ (bitta) ──> baza, SMS, zaxira
Siz (superadmin)    ───┘
```

Mijozlar server ham, domen ham olmaydi. Bitta server va bitta domenni faqat siz olasiz, hamma do'kon shunga ulanadi. Har bir do'kon faqat o'z ma'lumotini ko'radi.

| Manzil | Kim uchun |
|---|---|
| `https://admin.DOMEN` | Siz: do'kon ochish, to'lov, bloklash, APK yuklash |
| `https://app.DOMEN` | Do'kon egasi kompyuterda yoki iPhone'da |
| `https://DOMEN/apk` | Mijozga yuboriladigan APK havolasi |
| `https://api.DOMEN` | Ilova o'zi ishlatadi, ochish shart emas |

## 1. Server va domen oling

- **Server (VPS):** Ubuntu 24.04, 2 CPU, 4 GB xotira, 40 GB disk. Provayder sizga **IP manzil** va **root parol** beradi.
- **Domen:** masalan `.uz` domen. Quyida `DOMEN` o'rniga o'zingiznikini yozing.

Oddiy "sayt hosting" to'g'ri kelmaydi, aynan **VPS** kerak.

## 2. Domenni serverga ulang

Domen olgan saytingizdagi **DNS** bo'limida 4 ta yozuv qo'shing:

| Turi | Nomi | Qiymati |
|---|---|---|
| A | `@` | server IP |
| A | `api` | server IP |
| A | `admin` | server IP |
| A | `app` | server IP |

10-60 daqiqa kuting.

## 3. Serverga o'rnating

PowerShell'da serverga kiring (parolni provayder bergan):

```powershell
ssh root@SERVER_IP
```

Keyin serverda:

```bash
curl -fsSLO https://raw.githubusercontent.com/sayfiddin2321/mebel_zapchas/main/deploy/ornatish.sh
sudo bash ornatish.sh DOMEN
```

Skript hammasini o'zi qiladi: domenni tekshiradi, Docker, baza, HTTPS, SMS ishchisi va kunlik zaxirani o'rnatadi. Oxirida **telefon raqamingiz va yangi parol** so'raydi: bu sizning superadmin hisobingiz.

Xato chiqsa, sababini tuzatib shu buyruqni qayta yozing, ma'lumot yo'qolmaydi.

## 4. Mijozlar uchun APK yig'ing

**Bir marta: imzo kaliti.** Loyiha papkasida:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\imzo_kaliti.ps1
```

`Hujjatlar\MebelPOS-imzo` papkasi paydo bo'ladi. `GITHUB_SECRETS.txt` dagi 3 ta qiymatni GitHub → Settings → Secrets and variables → Actions → **New repository secret** orqali qo'shing.

**Bu papkani fleshkaga ham nusxalang.** Kalit yo'qolsa, yangi versiya eskisining ustiga o'rnatilmaydi.

**Har yangi versiyada:**
1. GitHub → Actions → **Android APK yig'ish** → Run workflow: domeningiz va versiya (1.0.0, keyin 1.0.1 ...).
2. Tayyor APK va "Versiya kodi" GitHub'ning **Releases** bo'limida chiqadi.
3. `https://admin.DOMEN` → **APK versiyalar**: faylni, versiya nomi va kodini kiriting.

Shundan keyin `https://DOMEN/apk` ishlaydi, eski ilovalarda esa "yangilang" xabari chiqadi.

## 5. Mijoz qo'shish

1. `https://admin.DOMEN` → **Do'konlar** → yangi do'kon: do'kon nomi, egasining telefoni, parol, obuna kunlari.
2. Mijozga yuboring:

> Ilova: https://DOMEN/apk
> Login: +998...
> Parol: ...
> Kompyuterda: https://app.DOMEN

3. Mijoz havolani ochadi → yuklab oladi → "noma'lum manbadan o'rnatish"ga ruxsat beradi → kiradi. Server manzilini yozishi **shart emas**, u APK ichida.
4. Do'kon egasi tovarlarini kiritadi va xodimlarini o'zi qo'shadi.

Internet uzilsa ham savdo ishlaydi, internet qaytganda o'zi yuboriladi. Obuna tugasa 3 kun muhlat bor, keyin yangi savdo yozilmaydi, ma'lumot o'chmaydi. To'lovni **Tariflar va to'lovlar**da kiritasiz.

## 6. Keyingi ishlar

- **Dasturni yangilash:** `sudo bash /opt/mebelpos/deploy/yangilash.sh` (avval bazadan zaxira oladi).
- **Zaxira:** server har kuni oladi (`/var/backups/mebelpos`, 30 kun). Server buzilsa u ham yo'qoladi, shuning uchun haftada bir superadmindagi **Zaxira nusxa** tugmasi bilan kompyuteringizga ham oling.
- **SMS:** boshida yuborilmaydi. Eskiz bilan shartnomadan keyin `/opt/mebelpos/deploy/.env` da `SMS_PROVIDER=eskiz`, `ESKIZ_EMAIL`, `ESKIZ_PASSWORD` ni to'ldiring va `cd /opt/mebelpos/deploy && sudo docker compose up -d`.
- **Sinov APK** (`mebelpos-sinov.apk`) mijozlarga berilmaydi.

### Zaxiradan tiklash (hozirgi bazani almashtiradi)

```bash
cd /opt/mebelpos/deploy
sudo docker compose stop backend sms-worker
sudo docker compose exec -T backup pg_restore --clean --if-exists -d mebelpos /backups/<fayl>.dump
sudo docker compose start backend sms-worker
```
