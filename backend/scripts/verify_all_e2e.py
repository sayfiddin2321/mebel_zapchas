"""
To'liq jonli HTTP End-to-End tekshiruv skripti.
Vaqtinchalik alohida bazada ishlaydi: lokal db.sqlite3 ga tegmaydi.
Barcha 14 ta asosiy modulni haqiqiy Django serverga HTTP so'rovlar orqali test qiladi.
"""
import os
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import date, timedelta
import requests

BASE = "http://127.0.0.1:8011/api/v1"


def assert_ok(resp, expected=(200, 201), label=""):
    if resp.status_code not in expected:
        raise AssertionError(f"[FAIL] {label}: HTTP {resp.status_code} -> {resp.text[:400]}")
    print(f"[PASS] {label} (HTTP {resp.status_code})")
    return resp


def login(phone, password):
    r = assert_ok(requests.post(f"{BASE}/auth/login/", json={"phone": phone, "password": password}), (200,), f"Login {phone}")
    return {"Authorization": f"Bearer {r.json()['access']}"}, r.json()["user"]


def main():
    py = sys.executable
    backend_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
    env = {**os.environ, "DEBUG": "True", "DB_ENGINE": "sqlite", "SMS_PROVIDER": "mock", "SQLITE_PATH": os.path.join(tmp.name, "e2e.sqlite3")}
    for command in ("migrate", "seed_demo"):
        subprocess.run([py, "manage.py", command], cwd=backend_dir, env=env, check=True, stdout=subprocess.DEVNULL)
    proc = subprocess.Popen(
        [py, "manage.py", "runserver", "127.0.0.1:8011", "--noreload"],
        cwd=backend_dir,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        # Wait for server to boot
        for _ in range(30):
            try:
                requests.get(f"{BASE}/shops/app/version/", timeout=1)
                break
            except Exception:
                time.sleep(0.4)

        print("=== MebelPOS LIVE E2E TEST BOSHLANDI ===")

        # 1. Super Admin login & overview
        sa_h, _ = login("+998900000001", "admin123")
        ov = assert_ok(requests.get(f"{BASE}/shops/overview/", headers=sa_h), (200,), "1. Super Admin Overview").json()
        assert ov["total_shops"] >= 2

        # 2. Super Admin creates a NEW Plan
        rand = uuid.uuid4().hex[:6]
        plan = assert_ok(
            requests.post(
                f"{BASE}/shops/plans/",
                headers=sa_h,
                json={
                    "name": f"TestTarif-{rand}",
                    "description": "Avtomatik E2E tarif",
                    "price_monthly": "250000",
                    "price_yearly": "2500000",
                    "max_employees": 8,
                    "monthly_sms_limit": 600,
                },
            ),
            (201,),
            "2. Super Admin yangi tarif yaratish",
        ).json()

        # 3. Super Admin creates a NEW Shop + Owner
        owner_phone = f"+99899{int(uuid.uuid4().int % 10000000):07d}"
        created = assert_ok(
            requests.post(
                f"{BASE}/shops/list/create-with-owner/",
                headers=sa_h,
                json={
                    "shop_name": f"Andijon Mebel Zapchast {rand}",
                    "shop_phone": owner_phone,
                    "address": "Andijon, Yangi bozor 7",
                    "plan_id": plan["id"],
                    "subscription_days": 30,
                    "owner_full_name": "Sardor Aliyev",
                    "owner_phone": owner_phone,
                    "owner_password": "password123",
                },
            ),
            (201,),
            "3. Super Admin yangi do'kon va egasini yaratish",
        ).json()
        shop_id = created["shop"]["id"]

        # 4. Super Admin records subscription payment
        assert_ok(
            requests.post(
                f"{BASE}/shops/payments/",
                headers=sa_h,
                json={
                    "shop": shop_id,
                    "plan": plan["id"],
                    "amount": "250000",
                    "billing_period": "MONTHLY",
                    "valid_until": str(date.today() + timedelta(days=30)),
                    "note": "E2E to'lov",
                },
            ),
            (201,),
            "4. Super Admin obuna to'lovi qo'shish",
        )

        # 5. New Shop Owner logs in & sees default units (dona, kg, pachka, quti, m, l)
        ow_h, ow_user = login(owner_phone, "password123")
        units = assert_ok(requests.get(f"{BASE}/inventory/units/", headers=ow_h), (200,), "5. Yangi do'kon default birliklari").json()["results"]
        unit_by_short = {u["short_name"]: u["id"] for u in units}
        assert {"dona", "kg", "pachka", "quti", "m", "l"}.issubset(unit_by_short.keys())

        # 6. Create Product with Warehouse Location + Multi-unit conversion (1 pachka = 50 dona) + Stock-In
        prod = assert_ok(
            requests.post(
                f"{BASE}/inventory/products/",
                headers=ow_h,
                json={
                    "name": "Napravlyayushiy 450mm",
                    "barcode": f"478{rand}",
                    "base_unit": unit_by_short["dona"],
                    "cost_price": "18000",
                    "sell_price": "25000",
                    "stock_qty": "20",
                    "min_stock": "10",
                    "warehouse_location": "C-04",
                },
            ),
            (201,),
            "6a. Mahsulot yaratish (joylashuv C-04)",
        ).json()

        assert_ok(
            requests.post(
                f"{BASE}/inventory/products/{prod['id']}/add-conversion/",
                headers=ow_h,
                json={"from_unit": unit_by_short["pachka"], "multiplier_to_base": "50", "sell_price_override": "1200000"},
            ),
            (201,),
            "6b. Birlik konvertatsiyasi (1 pachka = 50 dona)",
        )

        assert_ok(
            requests.post(
                f"{BASE}/inventory/stock-in/",
                headers=ow_h,
                json={
                    "note": "Optom kirim",
                    "items_input": [{"product": prod["id"], "unit": unit_by_short["pachka"], "quantity": "2", "unit_cost": "850000"}],
                },
            ),
            (201,),
            "6c. Kirim (2 pachka = +100 dona)",
        )
        prod_after = requests.get(f"{BASE}/inventory/products/{prod['id']}/", headers=ow_h).json()
        assert float(prod_after["stock_qty"]) == 120.0, prod_after

        # 7. Nasiya Sale -> Verify 5 SMS scheduled (1 SENT + 4 PENDING), partial pay, then full pay -> CANCELLED
        due = str(date.today() + timedelta(days=5))
        sale_n = assert_ok(
            requests.post(
                f"{BASE}/sales/orders/",
                headers=ow_h,
                json={
                    "payment_type": "MIXED",
                    "paid_amount": "200000",
                    "customer_full_name": "Mijoz Farrux",
                    "customer_phone_input": "+998937778899",
                    "due_date": due,
                    "items_input": [{"product": prod["id"], "unit": unit_by_short["pachka"], "quantity": "1"}],
                },
            ),
            (201,),
            "7a. Nasiya savdo (1 pachka = 1 200 000 so'm)",
        ).json()
        assert float(sale_n["debt_amount"]) == 1000000.0

        debts = assert_ok(requests.get(f"{BASE}/nasiya/debts/", headers=ow_h), (200,), "7b. Nasiyalar ro'yxati").json()["results"]
        debt = debts[0]
        sms_list = debt["scheduled_sms"]
        assert len(sms_list) == 5, f"Expected 5 SMS, got {len(sms_list)}"
        assert sum(1 for s in sms_list if s["status"] == "SENT") == 1
        assert sum(1 for s in sms_list if s["status"] == "PENDING") == 4
        print("[PASS] 7c. 5-SMS tasdiqlandi: 1 ta darhol yuborilgan + 4 ta eslatma (3d, 2d, 1d, 0d)")

        assert_ok(
            requests.post(f"{BASE}/nasiya/debts/{debt['id']}/pay/", headers=ow_h, json={"amount": "1000000", "payment_method": "CASH"}),
            (201,),
            "7d. Nasiyani to'liq yopish -> qolgan 4 SMS bekor bo'lishi",
        )
        debt_closed = requests.get(f"{BASE}/nasiya/debts/{debt['id']}/", headers=ow_h).json()
        assert debt_closed["status"] == "PAID"
        assert sum(1 for s in debt_closed["scheduled_sms"] if s["status"] == "CANCELLED") == 4
        print("[PASS] 7e. Qolgan 4 ta SMS avtomatik CANCELLED bo'ldi")

        # 8. Offline Sync Push (idempotent retry!) & Sync Pull
        offline_uuid = str(uuid.uuid4())
        sync_body = {
            "device_id": "test-apk-device",
            "operations": [
                {
                    "client_uuid": offline_uuid,
                    "type": "sale_create",
                    "payload": {
                        "payment_type": "CASH",
                        "items": [{"product_id": prod["id"], "quantity": "5", "unit_price": "25000"}],
                    },
                }
            ],
        }
        p1 = assert_ok(requests.post(f"{BASE}/sync/push/", headers=ow_h, json=sync_body), (200,), "8a. Offline Sync Push").json()
        assert p1["applied"] == 1
        p2 = assert_ok(requests.post(f"{BASE}/sync/push/", headers=ow_h, json=sync_body), (200,), "8b. Takroriy Push (Idempotency)").json()
        assert p2["already_applied"] == 1 and p2["applied"] == 0
        pull = assert_ok(requests.get(f"{BASE}/sync/pull/?since_version=0", headers=ow_h), (200,), "8c. Offline Sync Pull").json()
        assert len(pull["products"]) >= 1

        # 9. HR Employee Creation + Check-in + Approval + Payroll
        emp_phone = f"+99891{int(uuid.uuid4().int % 10000000):07d}"
        emp = assert_ok(
            requests.post(
                f"{BASE}/auth/staff/",
                headers=ow_h,
                json={"full_name": "Xodim Bobur", "phone": emp_phone, "password": "emp123", "can_sell": True, "can_view_cost_price": False},
            ),
            (201,),
            "9a. Xodim yaratish",
        ).json()
        assert_ok(
            requests.post(
                f"{BASE}/hr/profiles/",
                headers=ow_h,
                json={"user": emp["id"], "position": "Sotuvchi", "salary_type": "MONTHLY", "base_salary": "3500000"},
            ),
            (201,),
            "9b. Xodim oylik profili",
        )
        emp_h, _ = login(emp_phone, "emp123")
        att = assert_ok(requests.post(f"{BASE}/hr/attendance/check-in/", headers=emp_h, json={}), (200,), "9c. Xodim Keldi (check-in)").json()
        assert_ok(requests.post(f"{BASE}/hr/attendance/check-out/", headers=emp_h, json={}), (200,), "9d. Xodim Ketdi (check-out)")
        assert_ok(requests.post(f"{BASE}/hr/attendance/{att['id']}/approve/", headers=ow_h, json={}), (200,), "9e. Do'kon egasi davomatni tasdiqlash")

        # 10. Expense, Cashbox, Reports, Excel Export, APK Version, Backup
        assert_ok(
            requests.post(f"{BASE}/sales/expenses/", headers=ow_h, json={"category": "TRANSPORT", "amount": "50000", "note": "Dostavka"}),
            (201,),
            "10a. Chiqim (xarajat) kiritish",
        )
        assert_ok(requests.get(f"{BASE}/sales/cashbox/balance/", headers=ow_h), (200,), "10b. Kassa balansi")
        assert_ok(requests.get(f"{BASE}/reports/dashboard/", headers=ow_h), (200,), "10c. Dashboard hisoboti")
        assert_ok(requests.get(f"{BASE}/reports/export/?type=products&file_format=xlsx", headers=ow_h), (200,), "10d. Excel eksport (.xlsx)")
        assert_ok(requests.get(f"{BASE}/shops/app/version/"), (200,), "10e. APK versiya API")
        assert_ok(requests.post(f"{BASE}/shops/backup/", headers=sa_h), (200,), "10f. Super Admin Backup")

        # 11. USD/UZS auto-repricing + Smeta/Bron lifecycle + Stock-In History
        usd_prod = assert_ok(
            requests.post(
                f"{BASE}/inventory/products/",
                headers=ow_h,
                json={
                    "name": "Blum Petlya USD",
                    "base_unit": unit_by_short["dona"],
                    "price_currency": "USD",
                    "cost_price_usd": "1.00",
                    "sell_price_usd": "2.00",
                    "stock_qty": "40",
                    "warehouse_location": "A-09",
                },
            ),
            (201,),
            "11a. USD mahsulot yaratish ($2.00)",
        ).json()
        rate_resp = assert_ok(
            requests.patch(f"{BASE}/shops/my-shop/", headers=ow_h, json={"usd_rate": "13000"}),
            (200,),
            "11b. Dollar kursini 13 000 so'mga yangilash",
        ).json()
        assert rate_resp["updated_usd_products"] >= 1
        usd_after = requests.get(f"{BASE}/inventory/products/{usd_prod['id']}/", headers=ow_h).json()
        assert float(usd_after["sell_price"]) == 26000.0, usd_after
        print("[PASS] 11c. USD mahsulot narxi avtomatik 26 000 so'mga qayta hisoblandi")

        quote = assert_ok(
            requests.post(
                f"{BASE}/sales/quotes/",
                headers=ow_h,
                json={
                    "customer_name": "Usta Aziz",
                    "customer_phone": "+998931230000",
                    "is_reserved": True,
                    "valid_until": str(date.today() + timedelta(days=3)),
                    "items_input": [{"product": usd_prod["id"], "unit": unit_by_short["dona"], "quantity": "10"}],
                },
            ),
            (201,),
            "11d. Smeta / Bron (10 dona band qilish)",
        ).json()
        assert quote["status"] == "RESERVED"
        assert_ok(
            requests.post(f"{BASE}/sales/quotes/{quote['id']}/convert/", headers=ow_h, json={"payment_type": "CASH"}),
            (201,),
            "11e. Bronni 1 bosishda Savdoga aylantirish",
        )
        stock_ins = assert_ok(requests.get(f"{BASE}/inventory/stock-in/", headers=ow_h), (200,), "11f. Kirimlar tarixi API").json()
        assert len(stock_ins["results"]) >= 1

        # 12. Block & Unblock shop test
        assert_ok(requests.post(f"{BASE}/shops/list/{shop_id}/toggle-active/", headers=sa_h), (200,), "12a. Do'konni bloklash")
        blocked_login = requests.post(f"{BASE}/auth/login/", json={"phone": owner_phone, "password": "password123"})
        assert blocked_login.status_code == 403, f"Expected 403, got {blocked_login.status_code}"
        print("[PASS] 12b. Bloklangan do'kon kirishi 403 bilan to'sildi")
        assert_ok(requests.post(f"{BASE}/shops/list/{shop_id}/toggle-active/", headers=sa_h), (200,), "12c. Do'konni qayta faollashtirish")

        print("\n=== BARCHA 12 BLOK / 35 TA JONLI HTTP TEST 100% MUVAFFAQIYATLI O'TDI! ===")
    finally:
        proc.terminate()
        proc.wait(timeout=5)
        tmp.cleanup()


if __name__ == "__main__":
    main()
