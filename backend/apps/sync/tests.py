import uuid
from datetime import timedelta
from decimal import Decimal
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.hr.models import EmployeeProfile
from apps.inventory.models import Category, Product, ProductUnitConversion, Unit
from apps.nasiya.models import Debt, ScheduledSMS
from apps.nasiya.services import dispatch_due_sms_batch
from apps.sales.models import CashboxTransaction, Customer, Sale
from apps.shops.models import Plan, Shop


class MebelPOSFullFlowTests(TestCase):
    def setUp(self):
        self.plan = Plan.objects.create(name="Pro", price_monthly=300000, max_employees=5, monthly_sms_limit=1000)
        self.superadmin = User.objects.create_superuser(phone="+998900000001", password="admin123")

        self.shop1 = Shop.objects.create(name="Toshkent Furnitura", phone="+998901112233", plan=self.plan, sms_balance=100)
        self.owner1 = User.objects.create_user(
            phone="+998901112233",
            password="owner123",
            full_name="Akmal",
            role="SHOP_OWNER",
            shop=self.shop1,
            can_sell=True,
            can_stock_in=True,
            can_manage_products=True,
            can_manage_nasiya=True,
            can_manage_expenses=True,
            can_view_reports=True,
            can_view_cost_price=True,
        )
        self.emp1 = User.objects.create_user(
            phone="+998901112244",
            password="emp123",
            full_name="Jasur",
            role="EMPLOYEE",
            shop=self.shop1,
            can_sell=True,
            can_view_cost_price=False,
        )
        EmployeeProfile.objects.create(
            shop=self.shop1, user=self.emp1, position="Sotuvchi", salary_type="MONTHLY", base_salary=Decimal("4000000")
        )

        self.shop2 = Shop.objects.create(name="Samarqand Zapchast", phone="+998915556677", plan=self.plan, sms_balance=100)
        self.owner2 = User.objects.create_user(
            phone="+998915556677",
            password="owner123",
            full_name="Dilshod",
            role="SHOP_OWNER",
            shop=self.shop2,
        )

        self.unit_dona = Unit.objects.create(shop=self.shop1, name="Dona", short_name="dona")
        self.unit_pachka = Unit.objects.create(shop=self.shop1, name="Pachka", short_name="pachka")
        self.unit_dona2 = Unit.objects.create(shop=self.shop2, name="Dona", short_name="dona")

        self.product1 = Product.objects.create(
            shop=self.shop1,
            name="Petlya GTV",
            barcode="478001",
            base_unit=self.unit_dona,
            cost_price=Decimal("8000"),
            sell_price=Decimal("12000"),
            stock_qty=Decimal("100"),
            min_stock=Decimal("20"),
            warehouse_location="A-01",
        )
        ProductUnitConversion.objects.create(
            shop=self.shop1,
            product=self.product1,
            from_unit=self.unit_pachka,
            multiplier_to_base=Decimal("50"),
            sell_price_override=Decimal("550000"),
        )
        self.product2 = Product.objects.create(
            shop=self.shop2,
            name="Samarqand Ruchka",
            base_unit=self.unit_dona2,
            cost_price=Decimal("5000"),
            sell_price=Decimal("9000"),
            stock_qty=Decimal("50"),
        )

    def _on_commit(self):
        """TestCase tranzaksiyani saqlamaydi, shuning uchun on_commit SMSlarini qo'lda ishga tushiramiz."""
        return self.captureOnCommitCallbacks(execute=True)

    def _auth_client(self, phone, password):
        client = APIClient()
        resp = client.post("/api/v1/auth/login/", {"phone": phone, "password": password}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {resp.data['access']}")
        return client

    def test_multi_tenant_isolation_and_cost_price_hiding(self):
        c1 = self._auth_client("+998901112233", "owner123")
        r1 = c1.get("/api/v1/inventory/products/")
        self.assertEqual(r1.status_code, 200)
        names1 = [p["name"] for p in r1.data["results"]]
        self.assertEqual(names1, ["Petlya GTV"])

        # Shop 2 cannot see Shop 1's product
        c2 = self._auth_client("+998915556677", "owner123")
        r2 = c2.get("/api/v1/inventory/products/")
        self.assertEqual([p["name"] for p in r2.data["results"]], ["Samarqand Ruchka"])

        # Employee without can_view_cost_price sees cost_price=None
        c_emp = self._auth_client("+998901112244", "emp123")
        r_emp = c_emp.get("/api/v1/inventory/products/")
        self.assertIsNone(r_emp.data["results"][0]["cost_price"])

    def test_multi_unit_stock_in_sale_and_return(self):
        c1 = self._auth_client("+998901112233", "owner123")

        # Stock-in 2 pachka = +100 dona (100 -> 200)
        res_in = c1.post(
            "/api/v1/inventory/stock-in/",
            {
                "note": "Yangi partiya",
                "items_input": [
                    {"product": self.product1.id, "unit": self.unit_pachka.id, "quantity": "2", "unit_cost": "400000"}
                ],
            },
            format="json",
        )
        self.assertEqual(res_in.status_code, 201, res_in.data)
        self.product1.refresh_from_db()
        self.assertEqual(self.product1.stock_qty, Decimal("200"))

        # Sale 1 pachka = -50 dona (200 -> 150)
        res_sale = c1.post(
            "/api/v1/sales/orders/",
            {
                "payment_type": "CASH",
                "items_input": [{"product": self.product1.id, "unit": self.unit_pachka.id, "quantity": "1"}],
            },
            format="json",
        )
        self.assertEqual(res_sale.status_code, 201, res_sale.data)
        self.assertEqual(Decimal(res_sale.data["total_amount"]), Decimal("550000"))
        self.product1.refresh_from_db()
        self.assertEqual(self.product1.stock_qty, Decimal("150"))

        # Return sale -> restores +50 dona (150 -> 200)
        sale_id = res_sale.data["id"]
        res_ret = c1.post(f"/api/v1/sales/orders/{sale_id}/return/", {"reason": "Mijoz almashtirdi"}, format="json")
        self.assertEqual(res_ret.status_code, 200)
        self.product1.refresh_from_db()
        self.assertEqual(self.product1.stock_qty, Decimal("200"))

    def test_nasiya_five_sms_lifecycle_partial_payment_and_cancel_on_payoff(self):
        c1 = self._auth_client("+998901112233", "owner123")
        due_date = timezone.localdate() + timedelta(days=5)

        with self._on_commit():
            res = c1.post(
                "/api/v1/sales/orders/",
                {
                    "payment_type": "MIXED",
                    "paid_amount": "200000",
                    "customer_full_name": "Usta Olim",
                    "customer_phone_input": "+998931234567",
                    "due_date": str(due_date),
                    "items_input": [{"product": self.product1.id, "unit": self.unit_dona.id, "quantity": "100"}],
                },
                format="json",
            )
        self.assertEqual(res.status_code, 201, res.data)

        debt = Debt.objects.get(shop=self.shop1, customer__phone="+998931234567")
        self.assertEqual(debt.total_amount, Decimal("1200000"))
        self.assertEqual(debt.remaining_amount, Decimal("1000000"))

        # Exactly 5 SMS created: ON_CREATE (SENT) + 4 reminders (PENDING)
        sms_qs = ScheduledSMS.objects.filter(debt=debt)
        self.assertEqual(sms_qs.count(), 5)
        self.assertEqual(sms_qs.filter(sms_type="ON_CREATE", status="SENT").count(), 1)
        self.assertEqual(sms_qs.filter(status="PENDING").count(), 4)

        # Partial payment of 400,000 -> remaining becomes 600,000
        pay1 = c1.post(f"/api/v1/nasiya/debts/{debt.id}/pay/", {"amount": "400000", "payment_method": "CASH"}, format="json")
        self.assertEqual(pay1.status_code, 201)
        debt.refresh_from_db()
        self.assertEqual(debt.remaining_amount, Decimal("600000"))
        self.assertEqual(debt.status, "PARTIAL")

        # Simulate time reaching 3 days before due_date -> REMINDER_3D fires with updated 600 000 so'm!
        sim_time = timezone.localtime().replace(hour=10, minute=0) + timedelta(days=2)
        stats = dispatch_due_sms_batch(now=sim_time)
        self.assertEqual(stats["sent"], 1)
        r3 = ScheduledSMS.objects.get(debt=debt, sms_type="REMINDER_3D")
        self.assertEqual(r3.status, "SENT")
        self.assertIn("600 000 so'm", r3.message)

        # Pay remaining 600,000 early -> remaining 3 reminders (2D, 1D, 0D) MUST be auto-CANCELLED!
        pay2 = c1.post(f"/api/v1/nasiya/debts/{debt.id}/pay/", {"amount": "600000", "payment_method": "CASH"}, format="json")
        self.assertEqual(pay2.status_code, 201)
        debt.refresh_from_db()
        self.assertEqual(debt.status, "PAID")
        self.assertEqual(ScheduledSMS.objects.filter(debt=debt, status="PENDING").count(), 0)
        self.assertEqual(ScheduledSMS.objects.filter(debt=debt, status="CANCELLED").count(), 3)

    def test_offline_sync_idempotency_and_delta_stock(self):
        c1 = self._auth_client("+998901112233", "owner123")
        sale1_uuid = str(uuid.uuid4())
        sale2_uuid = str(uuid.uuid4())
        due_date = str(timezone.localdate() + timedelta(days=4))

        batch_device_a = {
            "device_id": "phone-owner",
            "operations": [
                {
                    "client_uuid": sale1_uuid,
                    "type": "sale_create",
                    "payload": {
                        "payment_type": "NASIYA",
                        "paid_amount": "0",
                        "customer_name": "Offline Mijoz",
                        "customer_phone": "+998998887766",
                        "due_date": due_date,
                        "items": [{"product_id": self.product1.id, "quantity": "10", "unit_price": "12000"}],
                    },
                }
            ],
        }
        with self._on_commit():
            r_push1 = c1.post("/api/v1/sync/push/", batch_device_a, format="json")
        self.assertEqual(r_push1.status_code, 200, r_push1.data)
        self.assertEqual(r_push1.data["applied"], 1)
        self.product1.refresh_from_db()
        self.assertEqual(self.product1.stock_qty, Decimal("90"))

        # Retry exact same batch (simulate flaky network) -> MUST be ALREADY_APPLIED, stock stays 90!
        r_retry = c1.post("/api/v1/sync/push/", batch_device_a, format="json")
        self.assertEqual(r_retry.data["applied"], 0)
        self.assertEqual(r_retry.data["already_applied"], 1)
        self.product1.refresh_from_db()
        self.assertEqual(self.product1.stock_qty, Decimal("90"))

        # Device B pushes another offline sale of 15 dona -> delta stock becomes 75!
        batch_device_b = {
            "device_id": "phone-employee",
            "operations": [
                {
                    "client_uuid": sale2_uuid,
                    "type": "sale_create",
                    "payload": {
                        "payment_type": "CASH",
                        "items": [{"product_id": self.product1.id, "quantity": "15", "unit_price": "12000"}],
                    },
                }
            ],
        }
        r_push2 = c1.post("/api/v1/sync/push/", batch_device_b, format="json")
        self.assertEqual(r_push2.data["applied"], 1)
        self.product1.refresh_from_db()
        self.assertEqual(self.product1.stock_qty, Decimal("75"))

        # Offline Nasiya sale automatically scheduled 5 SMS & dispatched ON_CREATE upon sync!
        offline_debt = Debt.objects.get(shop=self.shop1, customer__phone="+998998887766")
        self.assertEqual(ScheduledSMS.objects.filter(debt=offline_debt).count(), 5)
        self.assertEqual(ScheduledSMS.objects.filter(debt=offline_debt, sms_type="ON_CREATE", status="SENT").count(), 1)

        # Pull with since_version=0 restores everything
        r_pull = c1.get("/api/v1/sync/pull/?since_version=0")
        self.assertEqual(r_pull.status_code, 200)
        self.assertGreaterEqual(len(r_pull.data["products"]), 1)
        self.assertGreaterEqual(len(r_pull.data["debts"]), 1)

    def test_hr_attendance_payroll_and_reports_export(self):
        c_emp = self._auth_client("+998901112244", "emp123")
        r_in = c_emp.post("/api/v1/hr/attendance/check-in/", {}, format="json")
        self.assertEqual(r_in.status_code, 200)
        r_out = c_emp.post("/api/v1/hr/attendance/check-out/", {}, format="json")
        self.assertEqual(r_out.status_code, 200)

        c_owner = self._auth_client("+998901112233", "owner123")
        att_id = r_in.data["id"]
        r_app = c_owner.post(f"/api/v1/hr/attendance/{att_id}/approve/", {}, format="json")
        self.assertEqual(r_app.status_code, 200)
        self.assertTrue(r_app.data["is_approved"])

        today = timezone.localdate()
        c_owner.post(
            "/api/v1/hr/payroll-transactions/",
            {"employee": self.emp1.id, "tx_type": "ADVANCE", "amount": "1000000", "year": today.year, "month": today.month},
            format="json",
        )
        c_owner.post(
            "/api/v1/hr/payroll-transactions/",
            {"employee": self.emp1.id, "tx_type": "BONUS", "amount": "200000", "year": today.year, "month": today.month},
            format="json",
        )
        r_pay = c_owner.get(f"/api/v1/hr/payroll-summary/?year={today.year}&month={today.month}")
        self.assertEqual(r_pay.status_code, 200)
        emp_row = [e for e in r_pay.data["employees"] if e["employee_id"] == self.emp1.id][0]
        # 4,000,000 + 200,000 bonus - 1,000,000 advance = 3,200,000 remaining
        self.assertEqual(emp_row["remaining_salary"], 3200000.0)

        # Dashboard + Excel export
        r_dash = c_owner.get("/api/v1/reports/dashboard/")
        self.assertEqual(r_dash.status_code, 200)
        r_xlsx = c_owner.get("/api/v1/reports/export/?type=products&file_format=xlsx")
        self.assertEqual(r_xlsx.status_code, 200)
        self.assertIn("spreadsheetml", r_xlsx["Content-Type"])

    def test_superadmin_overview_and_shop_blocking(self):
        c_sa = self._auth_client("+998900000001", "admin123")
        r_ov = c_sa.get("/api/v1/shops/overview/")
        self.assertEqual(r_ov.status_code, 200)
        self.assertEqual(r_ov.data["total_shops"], 2)

        # Block Shop 2
        r_blk = c_sa.post(f"/api/v1/shops/list/{self.shop2.id}/toggle-active/")
        self.assertEqual(r_blk.status_code, 200)
        self.assertFalse(r_blk.data["is_active"])

        # Shop 2 owner login is now rejected with 403
        client = APIClient()
        r_login = client.post("/api/v1/auth/login/", {"phone": "+998915556677", "password": "owner123"}, format="json")
        self.assertEqual(r_login.status_code, 403)
