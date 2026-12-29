"""
Haqiqiy hayotga yaqin 30 kunlik x 5 ta mebel zapchastlari do'koni simulyatsiyasi va buxgalteriya auditi.
Alohida toza SQLite bazada (sim_30days.sqlite3) ishlaydi — asosiy demo bazaga tegmaydi!
"""
import logging
import os
import random
import sys
import uuid
from datetime import datetime, time, timedelta
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parent.parent
SIM_DB = BACKEND_DIR / "sim_30days.sqlite3"
if SIM_DB.exists():
    SIM_DB.unlink()

os.environ["DJANGO_SETTINGS_MODULE"] = "config.settings"
os.environ["DB_ENGINE"] = "sqlite"
os.environ["SQLITE_PATH"] = str(SIM_DB)
os.environ["DEBUG"] = "True"
os.environ["SMS_PROVIDER"] = "mock"

sys.path.insert(0, str(BACKEND_DIR))
import django

django.setup()
logging.getLogger("apps.nasiya.sms_providers").setLevel(logging.WARNING)

from django.core.management import call_command
from django.db.models import Count, Sum
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.hr.models import Attendance, EmployeeProfile, PayrollTransaction
from apps.inventory.models import Category, Product, ProductUnitConversion, StockIn, StockMovement, Supplier, Unit
from apps.inventory.services import create_product, create_stock_in, pay_supplier, reprice_usd_products
from apps.nasiya.models import Debt, DebtPayment, ScheduledSMS
from apps.nasiya.services import apply_debt_payment, dispatch_due_sms_batch
from apps.sales.models import CashboxTransaction, CashShift, Customer, Expense, Quote, Sale
from apps.sales.services import (
    cancel_quote,
    close_shift,
    convert_quote_to_sale,
    create_expense,
    create_quote,
    create_return,
    create_sale,
    open_shift,
)
from apps.shops.models import Plan, Shop, SubscriptionPayment


SHOPS_CONFIG = [
    {"name": "Toshkent Furnitura Markazi", "phone": "+998901010001", "owner": "Akmal Karimov", "plan": "Pro", "emp_count": 2, "usd_focus": False},
    {"name": "Samarqand Mebel Zapchast", "phone": "+998901020001", "owner": "Dilshod Rahimov", "plan": "Pro", "emp_count": 2, "usd_focus": False},
    {"name": "Buxoro Blum & GTV", "phone": "+998901030001", "owner": "Sardor Niyozov", "plan": "Biznes", "emp_count": 2, "usd_focus": True},
    {"name": "Andijon Furnitura Optom", "phone": "+998901040001", "owner": "Otabek Tursunov", "plan": "Start", "emp_count": 1, "usd_focus": False},
    {"name": "Namangan Mebel Sklad", "phone": "+998901050001", "owner": "Jasur Mahmudov", "plan": "Pro", "emp_count": 2, "usd_focus": True},
]

CATALOG = [
    # (name, unit, loc, currency, cost, sell, wholesale, pachka_mult)
    ("Petlya GTV dovodchik", "dona", "A-01", "UZS", Decimal("8500"), Decimal("12000"), Decimal("10500"), Decimal("50")),
    ("Blum Clip-Top petlya", "dona", "A-02", "USD", Decimal("1.40"), Decimal("2.10"), Decimal("1.85"), Decimal("50")),
    ("Napravlyayushiy 450mm", "dona", "A-03", "USD", Decimal("1.80"), Decimal("2.70"), Decimal("2.40"), Decimal("20")),
    ("Samorez 4x16 sariq", "kg", "B-01", "UZS", Decimal("32000"), Decimal("43000"), Decimal("39000"), None),
    ("PVC Kromka 22x0.4 Oq", "m", "B-02", "UZS", Decimal("1200"), Decimal("1900"), Decimal("1600"), None),
    ("Ruchka Qora Mat 160mm", "dona", "C-01", "USD", Decimal("0.90"), Decimal("1.50"), Decimal("1.25"), Decimal("25")),
    ("Kley PVA D3 1L", "l", "C-02", "UZS", Decimal("28000"), Decimal("39000"), Decimal("35000"), None),
    ("Shkaf-kupe rolik komplekt", "dona", "D-01", "USD", Decimal("3.20"), Decimal("4.80"), Decimal("4.20"), None),
]


def fmt(val):
    return f"{int(round(float(val or 0))):,}".replace(",", " ")


def auth_client(phone, password):
    c = APIClient()
    r = c.post("/api/v1/auth/login/", {"phone": phone, "password": password}, format="json")
    assert r.status_code == 200, f"Login xato {phone}: {r.data}"
    c.credentials(HTTP_AUTHORIZATION=f"Bearer {r.data['access']}")
    return c


def main():
    rng = random.Random(20261229)
    call_command("migrate", verbosity=0)

    # 1. Super Admin & Plans
    superadmin = User.objects.create_superuser(phone="+998900000001", password="admin123")
    plans = {
        "Start": Plan.objects.create(name="Start", price_monthly=150000, price_yearly=1500000, max_employees=3, monthly_sms_limit=300),
        "Pro": Plan.objects.create(name="Pro", price_monthly=300000, price_yearly=3000000, max_employees=10, monthly_sms_limit=1000),
        "Biznes": Plan.objects.create(name="Biznes", price_monthly=550000, price_yearly=5500000, max_employees=30, monthly_sms_limit=3000),
    }

    today = timezone.localdate()
    start_day = today - timedelta(days=29)  # 30 kun: start_day .. today
    tz = timezone.get_current_timezone()

    shop_contexts = []

    # 2. Setup 5 Shops + Owners + Employees + Units + Suppliers + Products + Customers
    for idx, cfg in enumerate(SHOPS_CONFIG, start=1):
        plan = plans[cfg["plan"]]
        shop = Shop.objects.create(
            name=cfg["name"],
            phone=cfg["phone"],
            address=f"{cfg['name']} manzili, {idx}-boks",
            plan=plan,
            sms_balance=plan.monthly_sms_limit,
            usd_rate=Decimal("12900.00"),
            subscription_expires_at=today + timedelta(days=30),
        )
        SubscriptionPayment.objects.create(
            shop=shop,
            plan=plan,
            amount=plan.price_monthly,
            billing_period="MONTHLY",
            valid_until=today + timedelta(days=30),
            note="1-oy obuna to'lovi",
        )
        owner = User.objects.create_user(
            phone=cfg["phone"],
            password="owner123",
            full_name=cfg["owner"],
            role="SHOP_OWNER",
            shop=shop,
            can_sell=True,
            can_stock_in=True,
            can_manage_products=True,
            can_manage_nasiya=True,
            can_manage_expenses=True,
            can_give_discount=True,
            can_view_reports=True,
            can_view_cost_price=True,
        )
        employees = []
        for e_i in range(1, cfg["emp_count"] + 1):
            emp_phone = f"+99891{idx}00000{e_i}"
            emp = User.objects.create_user(
                phone=emp_phone,
                password="emp123",
                full_name=f"Sotuvchi {idx}-{e_i}",
                role="EMPLOYEE",
                shop=shop,
                can_sell=True,
                can_stock_in=(e_i == 1),
                can_manage_nasiya=True,
                can_manage_expenses=False,
                can_view_cost_price=False,
            )
            EmployeeProfile.objects.create(
                shop=shop,
                user=emp,
                position="Sotuvchi" if e_i == 1 else "Omborchi",
                salary_type="MONTHLY",
                base_salary=Decimal("4000000") if e_i == 1 else Decimal("3200000"),
            )
            employees.append(emp)

        units = {}
        for u_name, u_short in [("Dona", "dona"), ("Kilogramm", "kg"), ("Pachka", "pachka"), ("Quti", "quti"), ("Metr", "m"), ("Litr", "l")]:
            units[u_short] = Unit.objects.create(shop=shop, name=u_name, short_name=u_short, is_default=True)

        cat = Category.objects.create(shop=shop, name="Mebel furniturasi")
        sup1 = Supplier.objects.create(shop=shop, name=f"GTV Optom #{idx}", phone=f"+99871200010{idx}")
        sup2 = Supplier.objects.create(shop=shop, name=f"Blum Import #{idx}", phone=f"+99871200020{idx}")

        products = []
        for p_i, (pname, u_short, loc, curr, cost, sell, wh, pm) in enumerate(CATALOG, start=1):
            kwargs = {
                "name": pname,
                "barcode": f"478{idx}{p_i:05d}",
                "category": cat,
                "base_unit": units[u_short],
                "price_currency": curr,
                "min_stock": Decimal("25"),
                "warehouse_location": loc,
            }
            if curr == "USD":
                kwargs.update({"cost_price_usd": cost, "sell_price_usd": sell, "wholesale_price_usd": wh})
            else:
                kwargs.update({"cost_price": cost, "sell_price": sell, "wholesale_price": wh})
            prod = create_product(shop=shop, user=owner, initial_stock=Decimal("300"), **kwargs)
            if pm:
                ProductUnitConversion.objects.create(
                    shop=shop,
                    product=prod,
                    from_unit=units["pachka"],
                    multiplier_to_base=pm,
                )
            products.append(prod)

        customers = []
        for c_i in range(1, 7):
            c_phone = f"+99893{idx}0010{c_i:02d}"
            customers.append(
                Customer.objects.create(
                    shop=shop,
                    full_name=f"Usta Mebelchi {idx}-{c_i}",
                    phone=c_phone,
                    address=f"Mahalla {idx}-{c_i}",
                    price_type="WHOLESALE" if c_i <= 2 else "RETAIL",
                )
            )

        shop_contexts.append(
            {
                "shop": shop,
                "owner": owner,
                "owner_client": auth_client(owner.phone, "owner123"),
                "employees": employees,
                "units": units,
                "suppliers": [sup1, sup2],
                "products": products,
                "customers": customers,
                "metrics": {
                    "offline_sync_applied": 0,
                    "offline_idempotent_skips": 0,
                    "returns": 0,
                    "quotes_created": 0,
                    "quotes_converted": 0,
                    "quotes_cancelled": 0,
                    "usd_reprices": 0,
                },
            }
        )

    # 3. Simulate 30 Full Operational Days across all 5 shops!
    for day_offset in range(30):
        cur_date = start_day + timedelta(days=day_offset)
        morning = timezone.make_aware(datetime.combine(cur_date, time(9, 0)), tz)
        midday = timezone.make_aware(datetime.combine(cur_date, time(14, 0)), tz)
        evening = timezone.make_aware(datetime.combine(cur_date, time(19, 0)), tz)
        cur_now = [morning]

        with patch("django.utils.timezone.now", side_effect=lambda: cur_now[0]):
            for ctx in shop_contexts:
                shop = ctx["shop"]
                owner = ctx["owner"]
                products = ctx["products"]
                customers = ctx["customers"]
                units = ctx["units"]
                sup1, sup2 = ctx["suppliers"]
                cur_now[0] = morning

                # A) Dollar kursi o'zgarishi (10-kun va 20-kun)
                if day_offset in (9, 19):
                    shop.usd_rate = Decimal("12950.00") if day_offset == 9 else Decimal("13050.00")
                    shop.save(update_fields=["usd_rate"])
                    updated_n = reprice_usd_products(shop=shop, user=owner)
                    ctx["metrics"]["usd_reprices"] += updated_n

                # B) Xodimlar Keldi-Ketdi (yakshanba dam: day_offset % 7 != 6)
                if day_offset % 7 != 6:
                    for emp in ctx["employees"]:
                        late_min = rng.choice([0, 0, 0, 12, 25])
                        c_in = morning + timedelta(minutes=late_min)
                        c_out = evening
                        Attendance.objects.create(
                            shop=shop,
                            employee=emp,
                            date=cur_date,
                            check_in=c_in,
                            check_out=c_out,
                            status="LATE" if late_min > 5 else "PRESENT",
                            late_minutes=late_min,
                            worked_hours=Decimal("9.50"),
                            is_approved=True,
                            approved_by=owner,
                        )

                # C) Kassa smenasi ochish
                shift = open_shift(shop=shop, user=owner, opening_cash=Decimal("500000"), opened_at=morning)

                # D) Har 5 kunda ta'minotchidan Kirim (qisman qarzga + pachka/dona)
                if day_offset % 5 == 0:
                    p_in1 = products[0]
                    p_in2 = products[1]
                    p_in1.refresh_from_db()
                    p_in2.refresh_from_db()
                    cur_now[0] = morning + timedelta(minutes=30)
                    create_stock_in(
                        shop=shop,
                        user=owner,
                        supplier=sup1 if day_offset % 10 == 0 else sup2,
                        paid_amount=Decimal("2000000"),
                        payment_method="CASH",
                        note=f"{day_offset + 1}-kun kirim",
                        occurred_at=cur_now[0],
                        items=[
                            {"product": p_in1, "unit": units["pachka"], "quantity": Decimal("3"), "unit_cost": Decimal("420000")},
                            {"product": p_in2, "unit": units["dona"], "quantity": Decimal("80"), "unit_cost": p_in2.cost_price},
                        ],
                    )
                # Ta'minotchiga qarz to'lovi (15-kun va 28-kun)
                if day_offset in (14, 27):
                    for sup in (sup1, sup2):
                        sup.refresh_from_db()
                        if sup.balance > 0:
                            pay_amt = (sup.balance * Decimal("0.5")).quantize(Decimal("1"))
                            if pay_amt > 0:
                                pay_supplier(supplier=sup, user=owner, amount=pay_amt, payment_method="CASH", note="Qarz to'lovi")

                # E) Kunlik Savdolar (har do'konda kuniga 4–6 ta savdo: Naqd, Karta, Nasiya, Mixed, Offline Sync)
                day_sales = []
                for s_i in range(rng.randint(4, 6)):
                    chosen_prods = rng.sample(products, rng.randint(1, 3))
                    items = []
                    for pr in chosen_prods:
                        pr.refresh_from_db()
                        if pr.stock_qty < 5:
                            continue
                        qty = Decimal(str(rng.randint(2, 8)))
                        if pr.stock_qty >= qty:
                            items.append({"product": pr, "unit": pr.base_unit, "quantity": qty})
                    if not items:
                        continue

                    roll = rng.random()
                    cust = rng.choice(customers)
                    sold_dt = morning + timedelta(hours=1 + s_i, minutes=rng.randint(0, 50))
                    cur_now[0] = sold_dt

                    if roll < 0.42:
                        sale = create_sale(shop=shop, user=owner, items=items, payment_type="CASH", sold_at=sold_dt)
                    elif roll < 0.65:
                        sale = create_sale(shop=shop, user=owner, items=items, payment_type="CARD", sold_at=sold_dt)
                    elif roll < 0.80:
                        due_d = cur_date + timedelta(days=rng.choice([4, 6, 10]))
                        est_total = sum((it["product"].sell_price * it["quantity"] for it in items), Decimal("0"))
                        init_pay = (est_total * Decimal("0.25")).quantize(Decimal("1000")) if rng.random() < 0.5 else Decimal("0")
                        sale = create_sale(
                            shop=shop,
                            user=owner,
                            items=items,
                            payment_type="MIXED" if init_pay > 0 else "NASIYA",
                            paid_amount=init_pay,
                            customer=cust,
                            due_date=due_d,
                            sold_at=sold_dt,
                        )
                    else:
                        op_uuid = str(uuid.uuid4())
                        sync_payload = {
                            "device_id": f"apk-shop-{shop.id}",
                            "operations": [
                                {
                                    "client_uuid": op_uuid,
                                    "type": "sale_create",
                                    "payload": {
                                        "payment_type": "CASH",
                                        "sold_at": sold_dt.isoformat(),
                                        "items": [
                                            {"product_id": it["product"].id, "unit_id": it["unit"].id, "quantity": str(it["quantity"])}
                                            for it in items
                                        ],
                                    },
                                }
                            ],
                        }
                        r1 = ctx["owner_client"].post("/api/v1/sync/push/", sync_payload, format="json")
                        assert r1.status_code == 200 and r1.data["applied"] == 1, r1.data
                        r2 = ctx["owner_client"].post("/api/v1/sync/push/", sync_payload, format="json")
                        assert r2.status_code == 200 and r2.data["already_applied"] == 1, r2.data
                        ctx["metrics"]["offline_sync_applied"] += 1
                        ctx["metrics"]["offline_idempotent_skips"] += 1
                        sale = Sale.objects.get(client_uuid=op_uuid)
                    day_sales.append(sale)

                # F) Har 6 kunda bitta mijoz qisman tovar qaytaradi
                cur_now[0] = midday + timedelta(hours=2)
                if day_offset % 6 == 3 and day_sales:
                    target_sale = day_sales[0]
                    first_item = target_sale.items.first()
                    if first_item and first_item.quantity >= 2:
                        create_return(
                            sale=target_sale,
                            user=owner,
                            items=[{"sale_item": first_item.id, "quantity": Decimal("1")}],
                            reason="Mijoz o'lchami to'g'ri kelmadi",
                        )
                        ctx["metrics"]["returns"] += 1

                # G) Har 7 kunda Smeta / Bron (yarmi savdoga aylanadi, yarmi bekor bo'ladi)
                if day_offset % 7 == 2:
                    pr_q = products[2]
                    pr_q.refresh_from_db()
                    if pr_q.stock_qty >= 10:
                        q_obj = create_quote(
                            shop=shop,
                            user=owner,
                            items=[{"product": pr_q, "unit": pr_q.base_unit, "quantity": Decimal("5")}],
                            is_reserved=True,
                            customer=customers[0],
                            valid_until=cur_date + timedelta(days=3),
                            note="Oshxona zakazi bron",
                        )
                        ctx["metrics"]["quotes_created"] += 1
                        if day_offset % 14 == 2:
                            convert_quote_to_sale(quote=q_obj, user=owner, payment_type="CASH")
                            ctx["metrics"]["quotes_converted"] += 1
                        else:
                            cancel_quote(quote=q_obj, user=owner)
                            ctx["metrics"]["quotes_cancelled"] += 1

                # H) Mavjud Nasiyalarga qisman yoki to'liq to'lovlar
                cur_now[0] = midday + timedelta(hours=3)
                open_debts = list(Debt.objects.filter(shop=shop, status__in=["OPEN", "PARTIAL", "OVERDUE"], remaining_amount__gt=0))
                for d in open_debts:
                    if cur_date >= d.issued_date + timedelta(days=2) and rng.random() < 0.25:
                        if rng.random() < 0.65:
                            apply_debt_payment(debt=d, amount=d.remaining_amount, payment_method="CASH", received_by=owner, paid_at=cur_now[0])
                        else:
                            part = (d.remaining_amount * Decimal("0.5")).quantize(Decimal("1000"))
                            if part > 0 and part < d.remaining_amount:
                                apply_debt_payment(debt=d, amount=part, payment_method="CARD", received_by=owner, paid_at=cur_now[0])

                # I) Kunlik Xarajatlar
                if day_offset == 0:
                    create_expense(shop=shop, user=owner, category="RENT", amount=Decimal("3500000"), payment_method="CASH", note="Oylik do'kon ijarasi", occurred_at=midday)
                elif day_offset % 3 == 1:
                    create_expense(shop=shop, user=owner, category="TRANSPORT", amount=Decimal("85000"), payment_method="CASH", note="Yuk yetkazish", occurred_at=midday)
                    create_expense(shop=shop, user=owner, category="FOOD", amount=Decimal("60000"), payment_method="CASH", note="Xodimlar tushligi", occurred_at=midday)

                # J) Xodimlar avansi (15-kun) va bonus (29-kun)
                cur_now[0] = evening
                if day_offset == 14:
                    for emp in ctx["employees"]:
                        PayrollTransaction.objects.create(
                            shop=shop, employee=emp, tx_type="ADVANCE", amount=Decimal("1000000"),
                            year=cur_date.year, month=cur_date.month, note="O'rta oylik avans", created_by=owner,
                        )
                        CashboxTransaction.objects.create(
                            shop=shop, direction="OUT", source="SALARY", payment_method="CASH",
                            amount=Decimal("1000000"), note=f"Avans: {emp.full_name}", occurred_at=evening, created_by=owner,
                        )
                if day_offset == 28:
                    for emp in ctx["employees"]:
                        PayrollTransaction.objects.create(
                            shop=shop, employee=emp, tx_type="BONUS", amount=Decimal("250000"),
                            year=cur_date.year, month=cur_date.month, note="Yaxshi savdo bonusi", created_by=owner,
                        )

                # K) Kechqurun kassa smenasini yopish
                from apps.sales.services import shift_cash_totals

                expected_cash = shift_cash_totals(shift, until=evening)["expected_cash"]
                close_shift(shift=shift, user=owner, counted_cash=max(Decimal("0"), expected_cash), note="Smena yopildi", closed_at=evening)

            # L) Har kuni soat 09:05 da 5-SMS navbatchi worker ishlaydi!
            cur_now[0] = morning + timedelta(minutes=5)
            dispatch_due_sms_batch(now=cur_now[0])

    # =====================================================================
    # 4. QAT'IY BUXGALTERIYA, OMBOR, SMS VA MULTI-TENANT AUDIT TEKSHIRUVLARI
    # =====================================================================
    print("\n================ 30 KUNLIK x 5 DO'KON AUDIT VA HISOBOT ================")
    all_checks_ok = True

    sa_client = auth_client("+998900000001", "admin123")
    overview = sa_client.get("/api/v1/shops/overview/").json()

    total_platform_sales = Decimal("0")
    total_platform_profit = Decimal("0")

    for ctx in shop_contexts:
        shop = ctx["shop"]
        oc = ctx["owner_client"]

        # Check 1: Stock Ledger Integrity (HAR BIR MAHSULOTDA 0.000 TAFOVUT!)
        for prod in Product.objects.filter(shop=shop):
            ledger_sum = StockMovement.objects.filter(shop=shop, product=prod).aggregate(s=Sum("delta_qty_base"))["s"] or Decimal("0")
            assert prod.stock_qty == ledger_sum, f"OMBOR TAFOVUTI {shop.name} / {prod.name}: {prod.stock_qty} != {ledger_sum}"

        # Check 2: SMS Zero-Leak (Yopilgan qarzda PENDING SMS qolmagan!)
        leaked_sms = ScheduledSMS.objects.filter(shop=shop, debt__status="PAID", status="PENDING").count()
        assert leaked_sms == 0, f"SMS SIZISH {shop.name}: {leaked_sms} ta PENDING SMS yopilgan qarzda qolgan!"

        # Check 3: Multi-tenant isolation via API
        api_prods = oc.get("/api/v1/inventory/products/").json()["results"]
        assert all(Product.objects.get(pk=p["id"]).shop_id == shop.id for p in api_prods)

        # Check 4: Full Period Report API
        rep = oc.get(f"/api/v1/reports/period/?start_date={start_day}&end_date={today}").json()
        cash_bal = oc.get("/api/v1/sales/cashbox/balance/").json()
        pay_sum = oc.get(f"/api/v1/hr/payroll-summary/?year={today.year}&month={today.month}").json()

        # Check 5: Excel exports for all 5 types
        for exp_type in ("products", "sales", "debts", "stock_in", "expenses"):
            er = oc.get(f"/api/v1/reports/export/?type={exp_type}&file_format=xlsx")
            assert er.status_code == 200 and len(er.content) > 500, f"Excel xato {shop.name} {exp_type}"

        sms_sent = ScheduledSMS.objects.filter(shop=shop, status="SENT").count()
        sms_pending = ScheduledSMS.objects.filter(shop=shop, status="PENDING").count()
        sms_cancelled = ScheduledSMS.objects.filter(shop=shop, status="CANCELLED").count()
        debts_total = Debt.objects.filter(shop=shop).count()
        debts_paid = Debt.objects.filter(shop=shop, status="PAID").count()
        debts_open = Debt.objects.filter(shop=shop, status__in=["OPEN", "PARTIAL", "OVERDUE"]).count()
        debts_rem = Debt.objects.filter(shop=shop, status__in=["OPEN", "PARTIAL", "OVERDUE"]).aggregate(s=Sum("remaining_amount"))["s"] or 0
        shifts_count = CashShift.objects.filter(shop=shop, closed_at__isnull=False).count()

        total_platform_sales += Decimal(str(rep["net_sales"]))
        total_platform_profit += Decimal(str(rep["net_profit"]))

        m = ctx["metrics"]
        print(f"\n--- DO'KON #{shop.id}: {shop.name} (Tarif: {shop.plan.name}) ---")
        print(f"  Savdolar soni      : {rep['sales_count']} ta | Sof savdo: {fmt(rep['net_sales'])} so'm")
        print(f"  Yalpi foyda        : {fmt(rep['gross_profit'])} so'm | Xarajatlar: {fmt(rep['expenses_total'])} so'm")
        print(f"  Sof foyda          : {fmt(rep['net_profit'])} so'm | Qaytarishlar: {m['returns']} ta ({fmt(rep['returns_total'])} so'm)")
        print(f"  Kirimlar (30 kun)  : {fmt(rep['stock_in_total'])} so'm | Ta'minotchi qarzi: {fmt(rep['supplier_debt'])} so'm")
        print(f"  Ombor qiymati      : Tannarx {fmt(rep['stock_value']['cost'])} so'm | Sotish {fmt(rep['stock_value']['sell'])} so'm")
        print(f"  Kassa balansi      : Naqd {fmt(cash_bal['cash_balance'])} | Karta {fmt(cash_bal['card_balance'])} | Jami {fmt(cash_bal['total_balance'])} so'm")
        print(f"  Nasiyalar          : Jami {debts_total} ta (Yopilgan: {debts_paid}, Faol: {debts_open}, Qolgan qarz: {fmt(debts_rem)} so'm)")
        print(f"  5-SMS statistikasi : Yuborildi {sms_sent} | Kutilmoqda {sms_pending} | Bekor (to'langan) {sms_cancelled}")
        print(f"  Smeta/Bron         : Yaratildi {m['quotes_created']} | Savdoga o'tdi {m['quotes_converted']} | Bekor {m['quotes_cancelled']}")
        print(f"  Offline Sync       : {m['offline_sync_applied']} ta push | {m['offline_idempotent_skips']} ta dublikat bloklandi")
        print(f"  USD qayta hisob    : {m['usd_reprices']} ta narx yangilandi (oxirgi kurs: {fmt(shop.usd_rate)} so'm)")
        print(f"  Kassa smenalari    : {shifts_count} / 30 ta smena yopildi | Xodimlar oylik hisobi: {len(pay_sum['employees'])} nafar")

    print("\n================ SUPER ADMIN UMUMIY NATIJA (5 DO'KON / 30 KUN) ================")
    print(f"  Jami do'konlar           : {overview['total_shops']} ta (Faol: {overview['active_shops']})")
    print(f"  Jami foydalanuvchilar    : {overview['total_users']} nafar")
    print(f"  Obuna tushumi (SaaS)     : {fmt(overview['total_subscription_revenue'])} so'm")
    print(f"  5 do'kon jami sof savdo  : {fmt(total_platform_sales)} so'm")
    print(f"  5 do'kon jami sof foyda  : {fmt(total_platform_profit)} so'm")
    print(f"  Jami SMS (yuborildi/kut) : {overview['sms_stats']['sent']} yuborilgan / {overview['sms_stats']['pending']} kutilmoqda / {overview['sms_stats']['failed']} xato")
    print("  Audit tekshiruvlari      : Ombor ledjeri 0.000 xato | SMS sizish 0 | Multi-tenant izolyatsiya 100% | Excel (25 ta fayl) 100% OK!")

    # Cleanup temp simulation DB
    from django.db import connections

    connections.close_all()
    if SIM_DB.exists():
        SIM_DB.unlink()


if __name__ == "__main__":
    main()
