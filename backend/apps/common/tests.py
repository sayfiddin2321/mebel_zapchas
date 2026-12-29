"""Pul, ruxsat va sinxron qoidalarining regressiya testlari."""
import io
import tempfile
import uuid
from datetime import timedelta
from decimal import Decimal as D

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.utils import timezone
from openpyxl import Workbook, load_workbook
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.audit.models import AuditLog
from apps.hr.models import Attendance, PayrollTransaction
from apps.inventory.models import Category, Product, ProductUnitConversion, StockMovement, Supplier, Unit
from apps.nasiya.models import Debt, ScheduledSMS
from apps.nasiya.services import dispatch_due_sms_batch, dispatch_single_sms
from apps.sales.models import CashboxTransaction, CashShift, Customer, Sale
from apps.shops.models import Plan, Shop


class BaseCase(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.plan = Plan.objects.create(name="T", max_employees=2)
        cls.shop = Shop.objects.create(name="A", phone="+998900000010", plan=cls.plan)
        cls.other = Shop.objects.create(name="B", phone="+998900000020")
        cls.dona = Unit.objects.create(shop=cls.shop, name="Dona", short_name="dona")
        cls.quti = Unit.objects.create(shop=cls.shop, name="Quti", short_name="quti")
        cls.product = Product.objects.create(
            shop=cls.shop, name="Petlya", barcode="111", base_unit=cls.dona, cost_price=100, sell_price=200, wholesale_price=150, stock_qty=100
        )
        ProductUnitConversion.objects.create(shop=cls.shop, product=cls.product, from_unit=cls.quti, multiplier_to_base=10)
        cls.owner = User.objects.create_user("+998901000001", "pass123", full_name="Ega", role="SHOP_OWNER", shop=cls.shop)
        cls.emp = User.objects.create_user("+998901000002", "pass123", full_name="Xodim", role="EMPLOYEE", shop=cls.shop)

    def setUp(self):
        cache.clear()
        self.o, self.e = self.client_for(self.owner), self.client_for(self.emp)

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(User.objects.get(pk=user.pk))
        return client

    def push(self, client, op_type, payload, op_uuid=None):
        body = {"operations": [{"type": op_type, "client_uuid": str(op_uuid or uuid.uuid4()), "payload": payload}]}
        resp = client.post("/api/v1/sync/push/", body, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp.data["results"][0]

    def sell(self, client=None, qty="10", expect=201, **extra):
        body = {"items_input": [{"product": self.product.id, "quantity": qty, **extra.pop("item", {})}], **extra}
        resp = (client or self.o).post("/api/v1/sales/orders/", body, format="json")
        self.assertEqual(resp.status_code, expect, resp.content)
        return resp.data

    def nasiya(self, paid="500", qty="10", **extra):
        return self.sell(
            payment_type="NASIYA", paid_amount=paid, qty=qty, customer_full_name="Mijoz", customer_phone_input="901112233",
            due_date=str(timezone.localdate() + timedelta(days=10)), **extra,
        )

    def stock(self):
        return Product.objects.get(pk=self.product.pk).stock_qty

    def cash(self):
        total = D(0)
        for tx in CashboxTransaction.objects.filter(shop=self.shop):
            total += tx.amount if tx.direction == "IN" else -tx.amount
        return total


class PermissionTests(BaseCase):
    def test_owner_cannot_escalate_role(self):
        r = self.o.patch(f"/api/v1/auth/staff/{self.owner.id}/", {"role": "SUPER_ADMIN", "is_active": False}, format="json")
        self.assertEqual(r.status_code, 200)
        self.owner.refresh_from_db()
        self.assertEqual((self.owner.role, self.owner.is_active), ("SHOP_OWNER", True))
        self.o.patch(f"/api/v1/auth/staff/{self.emp.id}/", {"role": "SHOP_OWNER", "can_stock_in": True}, format="json")
        self.emp.refresh_from_db()
        self.assertEqual((self.emp.role, self.emp.can_stock_in), ("EMPLOYEE", True))

    def test_staff_delete_blocks_and_plan_limit_applies(self):
        self.assertEqual(self.o.delete(f"/api/v1/auth/staff/{self.emp.id}/").status_code, 204)
        self.emp.refresh_from_db()
        self.assertFalse(self.emp.is_active)
        self.assertEqual(self.o.delete(f"/api/v1/auth/staff/{self.owner.id}/").status_code, 403)
        codes = [
            self.o.post("/api/v1/auth/staff/", {"full_name": "X", "phone": f"90100001{i}", "password": "pass123"}, format="json").status_code
            for i in range(3)
        ]
        self.assertEqual(codes, [201, 201, 400])

    def test_sync_checks_permission_per_operation(self):
        for op, payload in [
            ("product_upsert", {"name": "X", "sell_price": 1}),
            ("expense_create", {"amount": 5}),
            ("stock_in_create", {"items": [{"product_id": self.product.id, "quantity": 1, "unit_cost": 1}]}),
            ("cashbox_manual_create", {"direction": "OUT", "amount": 5}),
        ]:
            self.assertEqual(self.push(self.e, op, payload)["status"], "FAILED", op)
        self.assertEqual(self.push(self.e, "product_upsert", {"sell_price": 1}, self.product.client_uuid)["status"], "FAILED")
        self.product.refresh_from_db()
        self.assertEqual(self.product.sell_price, 200)

    def test_financial_records_are_immutable(self):
        sale_id = self.sell(self.e)["id"]
        for client in (self.e, self.o):
            self.assertEqual(client.delete(f"/api/v1/sales/orders/{sale_id}/").status_code, 405)
            self.assertEqual(client.patch(f"/api/v1/sales/orders/{sale_id}/", {"note": "x"}, format="json").status_code, 405)
        tx = CashboxTransaction.objects.first()
        self.assertEqual(self.o.delete(f"/api/v1/sales/cashbox/{tx.id}/").status_code, 405)

    def test_employee_cannot_touch_hr_records(self):
        tx = PayrollTransaction.objects.create(shop=self.shop, employee=self.emp, tx_type="ADVANCE", amount=1000, year=2026, month=1)
        self.assertEqual(self.e.patch(f"/api/v1/hr/payroll-transactions/{tx.id}/", {"amount": 1}, format="json").status_code, 405)
        self.assertEqual(self.e.delete(f"/api/v1/hr/payroll-transactions/{tx.id}/").status_code, 403)
        att = Attendance.objects.create(shop=self.shop, employee=self.emp, date=timezone.localdate())
        self.assertEqual(self.e.patch(f"/api/v1/hr/attendance/{att.id}/", {"is_approved": True}, format="json").status_code, 403)

    def test_employee_cannot_read_money(self):
        for url in ("sales/expenses/", "sales/cashbox/", "sales/cashbox/balance/", "reports/period/", "audit/", "inventory/suppliers/"):
            self.assertEqual(self.e.get(f"/api/v1/{url}").status_code, 403, url)
        self.assertIsNone(self.e.get("/api/v1/reports/dashboard/").data["cashbox_balance"])

    def test_foreign_shop_objects_rejected(self):
        category = Category.objects.create(shop=self.other, name="Begona")
        r = self.o.patch(f"/api/v1/inventory/products/{self.product.id}/", {"category": category.id}, format="json")
        self.assertEqual(r.status_code, 400)
        stranger = Customer.objects.create(shop=self.other, full_name="Y", phone="+998909999999")
        self.sell(expect=400, customer=stranger.id)

    def test_login_throttled(self):
        client = APIClient()
        codes = [client.post("/api/v1/auth/login/", {"phone": "+998901000001", "password": "x"}, format="json").status_code for _ in range(12)]
        self.assertEqual((codes[0], codes[-1]), (401, 429))

    def test_expired_subscription_is_read_only(self):
        Shop.objects.filter(pk=self.shop.pk).update(subscription_expires_at=timezone.localdate() - timedelta(days=30))
        self.o = self.client_for(self.owner)
        self.sell(expect=403)
        self.assertEqual(self.o.post("/api/v1/sync/push/", {"operations": []}, format="json").status_code, 403)
        pull = self.o.get("/api/v1/sync/pull/")
        self.assertEqual(pull.status_code, 200)
        self.assertTrue(pull.data["shop"]["subscription_expired"])


class SaleTests(BaseCase):
    def test_quantity_and_stock_rules(self):
        self.sell(qty="-5", expect=400)
        self.sell(qty="0", expect=400)
        self.sell(qty="101", expect=400)
        self.sell(qty="2.5")
        self.assertEqual(self.stock(), D("97.5"))
        Shop.objects.filter(pk=self.shop.pk).update(allow_negative_stock=True)
        self.o = self.client_for(self.owner)
        self.sell(qty="200")

    def test_failed_sale_leaves_nothing(self):
        self.sell(discount_amount="999999", expect=400)
        self.assertEqual((Sale.objects.count(), self.stock(), self.cash()), (0, 100, 0))

    def test_offline_oversell_accepted_with_warning(self):
        r = self.push(self.e, "sale_create", {"items": [{"product_id": self.product.id, "quantity": 150, "unit_price": 200}]})
        self.assertEqual(r["status"], "APPLIED")
        self.assertEqual(self.stock(), -50)
        self.assertTrue(AuditLog.objects.filter(summary__startswith="DIQQAT!").exists())

    def test_discount_and_price_permission(self):
        self.sell(self.e, discount_amount="100", expect=400)
        self.sell(self.e, item={"unit_price": "150"}, expect=400)
        self.assertEqual(
            self.push(self.e, "sale_create", {"items": [{"product_id": self.product.id, "quantity": 1, "unit_price": 1}]})["status"], "FAILED"
        )
        sale = self.sell(discount_amount="100", item={"unit_price": "180"})
        self.assertEqual(D(sale["paid_amount"]), 1700)

    def test_offline_sale_with_old_price_is_accepted(self):
        self.o.patch(f"/api/v1/inventory/products/{self.product.id}/", {"sell_price": "300"}, format="json")
        r = self.push(self.e, "sale_create", {"items": [{"product_id": self.product.id, "quantity": 1, "unit_price": 200}]})
        self.assertEqual(r["status"], "APPLIED")

    def test_split_payment(self):
        self.sell(payment_type="SPLIT", payments=[{"method": "CASH", "amount": "500"}, {"method": "CARD", "amount": "1000"}], expect=400)
        sale = self.sell(payment_type="SPLIT", payments=[{"method": "CASH", "amount": "500"}, {"method": "CARD", "amount": "1500"}])
        self.assertEqual((sale["payment_type"], D(sale["paid_card"])), ("SPLIT", 1500))
        self.assertEqual(CashboxTransaction.objects.filter(payment_method="CARD").count(), 1)

    def test_wholesale_price_and_credit_limit(self):
        customer = Customer.objects.create(
            shop=self.shop, full_name="Usta", phone="+998901112233", price_type="WHOLESALE", credit_limit=1000
        )
        self.assertEqual(D(self.sell(self.e, customer=customer.id)["total_amount"]), 1500)
        self.sell(customer=customer.id, payment_type="NASIYA", expect=400)
        self.sell(customer=customer.id, payment_type="NASIYA", paid_amount="600")

    def test_cash_sale_creates_no_fake_customer(self):
        self.push(self.e, "sale_create", {"customer_phone": "+998", "items": [{"product_id": self.product.id, "quantity": 1, "unit_price": 200}]})
        self.assertEqual(Customer.objects.count(), 0)

    def test_offline_debt_without_phone_fails_loudly(self):
        r = self.push(self.o, "sale_create", {"payment_type": "NASIYA", "items": [{"product_id": self.product.id, "quantity": 1}]})
        self.assertEqual(r["status"], "FAILED")

    def test_repeated_push_applied_once(self):
        op = uuid.uuid4()
        payload = {"items": [{"product_id": self.product.id, "quantity": 1, "unit_price": 200}]}
        self.assertEqual([self.push(self.e, "sale_create", payload, op)["status"] for _ in range(2)], ["APPLIED", "ALREADY_APPLIED"])
        self.assertEqual(self.stock(), 99)


class ReturnTests(BaseCase):
    def ret(self, sale, expect=200, **body):
        r = self.o.post(f"/api/v1/sales/orders/{sale['id']}/return/", body, format="json")
        self.assertEqual(r.status_code, expect, r.content)
        return r.data

    def test_partial_then_full_return_with_discount(self):
        sale = self.sell(discount_amount="200")  # 2000 - 200 = 1800
        item = sale["items"][0]["id"]
        first = self.ret(sale, items=[{"sale_item": item, "quantity": "3"}])
        self.assertEqual((D(first["return"]["refund_amount"]), first["is_returned"], self.stock()), (540, False, 93))
        self.ret(sale, expect=400, items=[{"sale_item": item, "quantity": "8"}])
        self.assertTrue(self.ret(sale)["is_returned"])
        self.assertEqual((self.cash(), self.stock()), (0, 100))
        self.ret(sale, expect=400)

    def test_return_reduces_debt_first_then_refunds_all_paid(self):
        sale = self.nasiya()  # 2000, 500 to'langan
        debt = Debt.objects.get()
        self.o.post(f"/api/v1/nasiya/debts/{debt.id}/pay/", {"amount": "1000"}, format="json")
        data = self.ret(sale)
        self.assertEqual((D(data["return"]["debt_reduced"]), D(data["return"]["refund_amount"])), (500, 1500))
        debt.refresh_from_db()
        self.assertEqual((debt.status, debt.remaining_amount, self.cash()), ("CANCELLED", 0, 0))
        self.assertFalse(ScheduledSMS.objects.filter(status="PENDING").exists())

    def test_multi_unit_return(self):
        sale = self.sell(qty="3", item={"unit": self.quti.id})
        self.assertEqual(self.stock(), 70)
        self.ret(sale, items=[{"sale_item": sale["items"][0]["id"], "quantity": "1"}])
        self.assertEqual(self.stock(), 80)


class DebtTests(BaseCase):
    def test_half_paid_offline_sale_keeps_customer_address(self):
        due = str(timezone.localdate() + timedelta(days=15))
        payload = {
            "payment_type": "MIXED", "payments": [{"method": "CASH", "amount": 1000}], "due_date": due,
            "customer_name": "Usta Ali", "customer_phone": "901234567", "customer_address": "Chilonzor 9, 12-uy",
            "items": [{"product_id": self.product.id, "quantity": 10, "unit_price": 200}],
        }
        self.assertEqual(self.push(self.e, "sale_create", payload)["status"], "APPLIED")
        self.push(self.e, "sale_create", {**payload, "customer_name": "Boshqa", "customer_address": "Boshqa manzil"})
        debt = self.e.get("/api/v1/sync/pull/").data["debts"][0]
        self.assertEqual((debt["customer_address"], D(debt["remaining_amount"]), debt["due_date"]), ("Chilonzor 9, 12-uy", 1000, due))

    def test_overpayment_rejected(self):
        self.nasiya()
        debt = Debt.objects.get()
        r = self.o.post(f"/api/v1/nasiya/debts/{debt.id}/pay/", {"amount": "9000"}, format="json")
        self.assertEqual((r.status_code, self.cash()), (400, 500))

    def test_customer_debt_resynced_after_payment(self):
        self.nasiya()
        version = self.o.get("/api/v1/sync/pull/").data["current_sync_version"]
        self.o.post(f"/api/v1/nasiya/debts/{Debt.objects.get().id}/pay/", {"amount": "500"}, format="json")
        customers = self.o.get(f"/api/v1/sync/pull/?since_version={version}").data["customers"]
        self.assertEqual([D(str(c["active_debt"])) for c in customers], [1000])

    def test_reschedule_moves_reminders(self):
        self.nasiya()
        debt = Debt.objects.get()
        new = timezone.localdate() + timedelta(days=20)
        r = self.o.post(f"/api/v1/nasiya/debts/{debt.id}/reschedule/", {"due_date": str(new)}, format="json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(timezone.localdate(ScheduledSMS.objects.get(sms_type="REMINDER_0D").scheduled_for), new)

    def test_sms_sent_once_and_late_reminder_cancelled(self):
        self.nasiya()
        sms = ScheduledSMS.objects.get(sms_type="ON_CREATE")
        dispatch_single_sms(sms)
        dispatch_single_sms(sms)  # eskirgan nusxa bilan qayta chaqirish
        self.shop.refresh_from_db()
        self.assertEqual(self.shop.sms_balance, 499)
        stats = dispatch_due_sms_batch(now=timezone.now() + timedelta(days=9))
        self.assertEqual(stats["cancelled"], 2)

    def test_owner_cannot_dispatch_all_shops(self):
        self.assertEqual(self.o.post("/api/v1/nasiya/sms/dispatch-due/").status_code, 403)


class StockAndSupplierTests(BaseCase):
    def test_offline_stock_in_updates_cost_and_supplier_debt(self):
        supplier = Supplier.objects.create(shop=self.shop, name="GTV")
        payload = {"supplier_id": supplier.id, "paid_amount": 500, "items": [{"product_id": self.product.id, "quantity": 10, "unit_cost": 150}]}
        self.assertEqual(self.push(self.o, "stock_in_create", payload)["status"], "APPLIED")
        self.product.refresh_from_db()
        supplier.refresh_from_db()
        self.assertEqual((self.product.cost_price, supplier.balance, self.cash()), (150, 1000, -500))
        url = f"/api/v1/inventory/suppliers/{supplier.id}/pay/"
        self.assertEqual(self.o.post(url, {"amount": "2000"}, format="json").status_code, 400)
        self.assertEqual(self.o.post(url, {"amount": "1000"}, format="json").status_code, 201)
        supplier.refresh_from_db()
        self.assertEqual((supplier.balance, self.cash()), (0, -1500))

    def test_stock_only_changes_through_ledger(self):
        self.o.patch(f"/api/v1/inventory/products/{self.product.id}/", {"stock_qty": "9999"}, format="json")
        self.assertEqual(self.stock(), 100)
        r = self.o.post("/api/v1/inventory/products/", {"name": "Yangi", "base_unit": self.dona.id, "stock_qty": "7"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(StockMovement.objects.get(product_id=r.data["id"]).movement_type, "INITIAL")

    def test_count_and_write_off(self):
        self.o.post("/api/v1/inventory/inventory-counts/", {"product": self.product.id, "actual_qty": "90"}, format="json")
        self.assertEqual(self.stock(), 90)
        url = f"/api/v1/inventory/products/{self.product.id}/write-off/"
        self.assertEqual(self.o.post(url, {"quantity": "100"}, format="json").status_code, 400)
        self.assertEqual(self.o.post(url, {"quantity": "5"}, format="json").status_code, 201)
        report = self.o.get("/api/v1/reports/period/").data
        self.assertEqual((report["stock_losses"], report["net_profit"]), (1500.0, -1500.0))

    def test_supplier_return(self):
        supplier = Supplier.objects.create(shop=self.shop, name="GTV", balance=600)
        url = f"/api/v1/inventory/suppliers/{supplier.id}/return/"

        def send(qty, **extra):
            body = {"items": [{"product": self.product.id, "quantity": qty, "unit_cost": 100, **extra.pop("item", {})}], **extra}
            return self.o.post(url, body, format="json")

        self.assertEqual(send(101).status_code, 400)
        self.assertEqual(send(5, refund_amount=501).status_code, 400)
        self.assertEqual((self.stock(), self.cash()), (100, 0))
        # Qarzdan ayriladi, takror so'rov ikkinchi marta yozilmaydi
        key = str(uuid.uuid4())
        for _ in range(2):
            self.assertEqual(send(4, client_uuid=key).status_code, 201)
        supplier.refresh_from_db()
        self.assertEqual((self.stock(), supplier.balance, self.cash()), (96, 200, 0))
        # 1 quti = 10 dona, 300 so'mi naqd qaytdi, qolgani uchun ta'minotchi bizdan qarzdor
        self.assertEqual(send(1, item={"unit": self.quti.id, "unit_cost": 1000}, refund_amount=300).status_code, 201)
        supplier.refresh_from_db()
        self.assertEqual((self.stock(), supplier.balance, self.cash()), (86, -500, 300))
        self.assertEqual(len(self.o.get(f"/api/v1/inventory/suppliers/{supplier.id}/history/").data["returns"]), 2)
        report = self.o.get("/api/v1/reports/period/").data
        self.assertEqual((report["net_profit"], report["supplier_debt"], report["cash_flow"][0]["label"]), (0.0, 0.0, "Ta'minotchidan qaytgan pul"))
        self.assertEqual(self.e.post(url, {}, format="json").status_code, 403)

    def test_cash_flow_report_matches_cashbox(self):
        self.nasiya(paid="500")
        self.push(self.o, "expense_create", {"category": "RENT", "amount": 120, "payment_method": "CARD"})
        self.o.post("/api/v1/hr/payroll-transactions/", {"employee": self.emp.id, "tx_type": "ADVANCE", "amount": 80, "payment_method": "CARD", "year": timezone.localdate().year, "month": timezone.localdate().month}, format="json")
        flow = {r["source"]: r for r in self.o.get("/api/v1/reports/period/").data["cash_flow"]}
        self.assertEqual({k: (r["direction"], r["total"]) for k, r in flow.items()}, {"SALE": ("IN", 500.0), "EXPENSE": ("OUT", 120.0), "SALARY": ("OUT", 80.0)})
        self.assertEqual((flow["EXPENSE"]["card"], flow["SALARY"]["card"], self.cash()), (120.0, 80.0, D(300)))
        for exp_type in ("cashbox", "payroll", "full"):
            resp = self.o.get(f"/api/v1/reports/export/?type={exp_type}&file_format=xlsx")
            self.assertEqual(resp.status_code, 200, exp_type)
            self.assertGreater(len(resp.content), 500)
        csv_resp = self.o.get("/api/v1/reports/export/?type=cashbox&file_format=csv")
        self.assertEqual(csv_resp.status_code, 200)
        self.assertTrue(csv_resp.content.startswith(b"\xef\xbb\xbf"))
        # Xarajatni tahrirlash kassa balansini to'g'ri qayta hisoblaydi
        exp_id = self.o.get("/api/v1/sales/expenses/").data["results"][0]["id"]
        patch_r = self.o.patch(f"/api/v1/sales/expenses/{exp_id}/", {"amount": 200, "payment_method": "CASH", "note": "Ijara yangi"}, format="json")
        self.assertEqual(patch_r.status_code, 200)
        self.assertEqual(self.cash(), D(220))  # 500 - 200(exp) - 80(salary) = 220

    def test_excel_import(self):
        Unit.objects.create(shop=self.shop, name="Metr", short_name="m")
        self.assertEqual(self.o.get("/api/v1/inventory/products/import-template/").status_code, 200)
        wb = Workbook()
        wb.active.append(["Наименование", "Штрих-код", "Категория", "Ед. изм.", "Цена продажи", "Остаток"])
        for row in (
            ["Ручка хром", 222.0, "Ручки", "шт", "12 500", 12],
            ["Petlya", "111", "", "дона", 250, 999],
            ["Направляющий", "333", "Механизм", "жуфт", 20000, 50],
            ["Тандембокс", "444", "Механизм", "комплект", 480000, 10],
            ["Кромка ПВХ", "555", "Кромка", "метр", 2500, 200],
            ["Xato", "", "", "12345", 1, 1],
        ):
            wb.active.append(row)
        buf = io.BytesIO()
        wb.save(buf)
        r = self.o.post("/api/v1/inventory/products/import-excel/", {"file": SimpleUploadedFile("a.xlsx", buf.getvalue())}, format="multipart")
        self.assertEqual((r.status_code, r.data["created"], r.data["updated"], len(r.data["errors"])), (200, 4, 1, 1), r.data)
        self.assertEqual(Product.objects.get(barcode="222").stock_qty, 12)
        self.assertEqual(Product.objects.get(barcode="222").sell_price, D("12500.00"))
        self.assertEqual(Product.objects.get(barcode="333").base_unit.short_name, "juft")
        self.assertEqual(Product.objects.get(barcode="444").base_unit.short_name, "komplekt")
        self.assertEqual(Product.objects.get(barcode="555").base_unit.short_name, "m")
        self.assertEqual(self.stock(), 100)
        bad = self.o.post("/api/v1/inventory/products/import-excel/", {"file": SimpleUploadedFile("a.xlsx", b"nope")}, format="multipart")
        self.assertEqual(bad.status_code, 400)


class ShiftAndReportTests(BaseCase):
    def test_shift_difference(self):
        shift_uuid = uuid.uuid4()
        self.assertEqual(self.push(self.e, "shift_open", {"opening_cash": 1000}, shift_uuid)["status"], "APPLIED")
        self.assertEqual(self.push(self.e, "shift_open", {})["status"], "FAILED")
        self.sell(self.e)
        self.sell()  # egasining savdosi xodim smenasiga kirmaydi
        self.assertEqual(self.push(self.e, "shift_close", {"shift_uuid": str(shift_uuid), "counted_cash": 2900})["status"], "APPLIED")
        shift = CashShift.objects.get()
        self.assertEqual((shift.expected_cash, shift.difference), (3000, -100))

    def test_offline_sale_reported_on_sale_day(self):
        past = timezone.now() - timedelta(days=2)
        self.push(self.o, "sale_create", {"sold_at": past.isoformat(), "items": [{"product_id": self.product.id, "quantity": 1}]})
        self.assertEqual(self.o.get("/api/v1/reports/dashboard/").data["today_sales_total"], 0)
        day = str(timezone.localdate(past))
        self.assertEqual(self.o.get(f"/api/v1/reports/period/?start_date={day}&end_date={day}").data["net_sales"], 200.0)

    def test_profit_after_return_expense_and_salary(self):
        sale = self.sell()  # tushum 2000, tannarx 1000
        self.o.post(f"/api/v1/sales/orders/{sale['id']}/return/", {"items": [{"sale_item": sale["items"][0]["id"], "quantity": "5"}]}, format="json")
        exp = self.o.post("/api/v1/sales/expenses/", {"category": "RENT", "amount": "100"}, format="json")
        today = timezone.localdate()
        pay = self.o.post(
            "/api/v1/hr/payroll-transactions/",
            {"employee": self.emp.id, "tx_type": "ADVANCE", "amount": "50", "year": today.year, "month": today.month}, format="json",
        )
        r = self.o.get("/api/v1/reports/period/").data
        self.assertEqual((r["net_sales"], r["gross_profit"], r["net_profit"]), (1000.0, 500.0, 350.0))
        self.assertEqual((r["top_products"][0]["qty"], r["top_products"][0]["profit"]), (5.0, 500.0))
        # Bekor qilish kassani tiklaydi
        self.o.delete(f"/api/v1/sales/expenses/{exp.data['id']}/")
        self.o.delete(f"/api/v1/hr/payroll-transactions/{pay.data['id']}/")
        self.assertEqual(self.cash(), 1000)

    def test_exports(self):
        self.sell()
        for kind in ("products", "sales", "debts", "stock_in", "expenses"):
            r = self.o.get(f"/api/v1/reports/export/?type={kind}")
            self.assertEqual(r.status_code, 200, kind)
            load_workbook(io.BytesIO(r.content))


class SyncPullTests(BaseCase):
    def test_pagination_returns_every_row(self):
        for _ in range(620):
            Sale.objects.create(shop=self.shop, total_amount=1)
        self.o = self.client_for(self.owner)
        seen, since, pages = set(), 0, 0
        while True:
            data = self.o.get(f"/api/v1/sync/pull/?since_version={since}").data
            seen |= {s["client_uuid"] for s in data["sales"]}
            since, pages = data["current_sync_version"], pages + 1
            if not data["has_more"]:
                break
            self.assertLess(pages, 10)
        self.assertEqual((len(seen), pages), (620, 2))

    def test_deleted_only_in_deleted_list(self):
        self.o.delete(f"/api/v1/inventory/products/{self.product.id}/")
        data = self.o.get("/api/v1/sync/pull/").data
        self.assertEqual((data["products"], data["deleted_uuids"]["products"]), ([], [str(self.product.client_uuid)]))

    def test_employee_scope(self):
        self.sell()
        Attendance.objects.create(shop=self.shop, employee=self.owner, date=timezone.localdate())
        data = self.e.get("/api/v1/sync/pull/").data
        self.assertEqual((data["sales"], data["attendance"], data["expenses"]), ([], [], []))
        self.assertIsNone(data["products"][0]["cost_price"])

    def test_attendance_lateness_computed_by_server(self):
        now = timezone.localtime()
        check_in = (now - timedelta(days=1)).replace(hour=9, minute=40, second=0, microsecond=0)
        payload = {"date": str(check_in.date()), "check_in": check_in.isoformat(), "late_minutes": 0, "status": "PRESENT"}
        self.push(self.e, "attendance_upsert", payload)
        # Qayta bosish birinchi vaqtni o'zgartirmaydi
        self.push(self.e, "attendance_upsert", {**payload, "check_in": (check_in + timedelta(hours=1)).isoformat()})
        att = Attendance.objects.get()
        self.assertEqual((att.status, att.late_minutes, att.check_in), ("LATE", 40, check_in))


class ReleaseTests(BaseCase):
    def test_uploaded_apk_is_downloadable_without_login(self):
        admin = User.objects.create_superuser("+998901000099", "pass123")
        client = APIClient()
        client.force_authenticate(admin)
        with tempfile.TemporaryDirectory() as media, self.settings(MEDIA_ROOT=media):
            body = {"version_name": "1.1.0", "version_code": 5, "download_url": "", "force_update": "false", "is_active": "true"}
            bad = client.post("/api/v1/shops/releases/", {**body, "apk_file": SimpleUploadedFile("x.exe", b"x")})
            self.assertEqual(bad.status_code, 400)
            ok = client.post("/api/v1/shops/releases/", {**body, "apk_file": SimpleUploadedFile("m.apk", b"PK-apk")})
            self.assertEqual(ok.status_code, 201, ok.data)
            res = APIClient().get("/api/v1/shops/app/download/")
            self.assertEqual(b"".join(res.streaming_content), b"PK-apk")
            self.assertEqual(APIClient().get("/api/v1/shops/app/version/").data["version_code"], 5)
        client.post("/api/v1/shops/releases/", {"version_name": "1.2.0", "version_code": 6, "is_active": "true", "download_url": "https://example.com/a.apk"})
        self.assertRedirects(APIClient().get("/api/v1/shops/app/download/"), "https://example.com/a.apk", fetch_redirect_response=False)
