from datetime import timedelta
from decimal import Decimal
import uuid

from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.inventory.models import PriceHistory, Product, Unit
from apps.inventory.services import create_stock_in
from apps.nasiya.models import Debt, ScheduledSMS
from apps.sales.models import Quote
from apps.shops.models import Plan, Shop


class UsdAndQuoteTests(TestCase):
    def setUp(self):
        cache.clear()  # login cheklovi hisoblagichi testlar orasida qolmasin
        self.addCleanup(cache.clear)
        plan = Plan.objects.create(name="Pro", price_monthly=300000, max_employees=5, monthly_sms_limit=1000)
        self.shop = Shop.objects.create(
            name="Toshkent Furnitura",
            phone="+998901112233",
            plan=plan,
            sms_balance=100,
            usd_rate=Decimal("12900.00"),
        )
        self.owner = User.objects.create_user(
            phone="+998901112233",
            password="owner123",
            full_name="Akmal",
            role="SHOP_OWNER",
            shop=self.shop,
            can_sell=True,
            can_stock_in=True,
            can_manage_products=True,
            can_manage_nasiya=True,
            can_manage_expenses=True,
            can_give_discount=True,
            can_view_reports=True,
            can_view_cost_price=True,
        )
        self.unit_dona = Unit.objects.create(shop=self.shop, name="Dona", short_name="dona")
        self.client = APIClient()
        res = self.client.post("/api/v1/auth/login/", {"phone": "+998901112233", "password": "owner123"}, format="json")
        self.assertEqual(res.status_code, 200)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {res.data['access']}")

    def test_usd_product_and_daily_rate_repricing(self):
        # Create a USD product ($1.00 cost, $2.00 sell) at rate 12,900 -> 12,900 / 25,800 so'm
        r = self.client.post(
            "/api/v1/inventory/products/",
            {
                "name": "Blum Petlya Clip-Top",
                "base_unit": self.unit_dona.id,
                "price_currency": "USD",
                "cost_price_usd": "1.00",
                "sell_price_usd": "2.00",
                "wholesale_price_usd": "1.75",
                "stock_qty": "100",
                "warehouse_location": "A-01",
            },
            format="json",
        )
        self.assertEqual(r.status_code, 201, r.data)
        prod_id = r.data["id"]
        self.assertEqual(Decimal(r.data["sell_price"]), Decimal("25800.00"))
        self.assertEqual(Decimal(r.data["cost_price"]), Decimal("12900.00"))
        self.assertEqual(Decimal(r.data["wholesale_price"]), Decimal("22575.00"))

        # Update shop USD rate to 13,000 -> product auto-reprices to 13,000 / 26,000 / 22,750!
        r_rate = self.client.patch("/api/v1/shops/my-shop/", {"usd_rate": "13000"}, format="json")
        self.assertEqual(r_rate.status_code, 200, r_rate.data)
        self.assertEqual(r_rate.data["updated_usd_products"], 1)

        prod = Product.objects.get(pk=prod_id)
        self.assertEqual(prod.cost_price, Decimal("13000.00"))
        self.assertEqual(prod.sell_price, Decimal("26000.00"))
        self.assertEqual(prod.wholesale_price, Decimal("22750.00"))
        self.assertEqual(PriceHistory.objects.filter(product=prod).count(), 1)

        # Sync pull exposes updated usd_rate and product USD fields
        pull = self.client.get("/api/v1/sync/pull/?since_version=0")
        self.assertEqual(pull.status_code, 200)
        self.assertEqual(pull.data["shop"]["usd_rate"], 13000.0)
        p_row = [p for p in pull.data["products"] if p["id"] == prod_id][0]
        self.assertEqual(p_row["price_currency"], "USD")
        self.assertEqual(Decimal(p_row["sell_price_usd"]), Decimal("2.0000"))

    def test_quote_bron_cancel_and_convert_to_nasiya_sale(self):
        prod = Product.objects.create(
            shop=self.shop,
            name="Ruchka Qora 160mm",
            base_unit=self.unit_dona,
            cost_price=Decimal("10000"),
            sell_price=Decimal("15000"),
            stock_qty=Decimal("50"),
            warehouse_location="B-02",
        )

        # 1) Create Bron quote for 10 dona -> stock drops 50 -> 40
        r_q1 = self.client.post(
            "/api/v1/sales/quotes/",
            {
                "customer_name": "Usta Sardor",
                "customer_phone": "+998931112233",
                "is_reserved": True,
                "valid_until": str(timezone.localdate() + timedelta(days=3)),
                "note": "Oshxona zakazi",
                "items_input": [{"product": prod.id, "unit": self.unit_dona.id, "quantity": "10"}],
            },
            format="json",
        )
        self.assertEqual(r_q1.status_code, 201, r_q1.data)
        q1_id = r_q1.data["id"]
        self.assertEqual(r_q1.data["status"], "RESERVED")
        prod.refresh_from_db()
        self.assertEqual(prod.stock_qty, Decimal("40"))

        # Cancel Bron -> stock returns 40 -> 50!
        r_cancel = self.client.post(f"/api/v1/sales/quotes/{q1_id}/cancel/")
        self.assertEqual(r_cancel.status_code, 200)
        self.assertEqual(r_cancel.data["status"], "CANCELLED")
        prod.refresh_from_db()
        self.assertEqual(prod.stock_qty, Decimal("50"))

        # 2) Create Bron via offline sync push (20 dona -> stock 50 -> 30) & convert to Nasiya Sale!
        q2_uuid = str(uuid.uuid4())
        r_push = self.client.post(
            "/api/v1/sync/push/",
            {
                "device_id": "phone-1",
                "operations": [
                    {
                        "client_uuid": q2_uuid,
                        "type": "quote_create",
                        "payload": {
                            "is_reserved": True,
                            "customer_name": "Usta Rustam",
                            "customer_phone": "+998935556677",
                            "valid_until": str(timezone.localdate() + timedelta(days=2)),
                            "items": [{"product_id": prod.id, "quantity": "20", "unit_price": "15000"}],
                        },
                    }
                ],
            },
            format="json",
        )
        self.assertEqual(r_push.status_code, 200, r_push.data)
        self.assertEqual(r_push.data["applied"], 1)
        prod.refresh_from_db()
        self.assertEqual(prod.stock_qty, Decimal("30"))

        q2 = Quote.objects.get(client_uuid=q2_uuid)
        due = str(timezone.localdate() + timedelta(days=5))
        r_conv = self.client.post(
            f"/api/v1/sales/quotes/{q2.id}/convert/",
            {"payment_type": "MIXED", "paid_amount": "100000", "due_date": due},
            format="json",
        )
        self.assertEqual(r_conv.status_code, 201, r_conv.data)
        self.assertEqual(r_conv.data["quote"]["status"], "CONVERTED")
        # Stock stays 30 (bron released +20 and real sale deducted -20 -> net 30, no double deduction!)
        prod.refresh_from_db()
        self.assertEqual(prod.stock_qty, Decimal("30"))

        # Nasiya debt + 5 SMS created cleanly!
        debt = Debt.objects.get(shop=self.shop, customer__phone="+998935556677")
        self.assertEqual(debt.remaining_amount, Decimal("200000"))
        self.assertEqual(ScheduledSMS.objects.filter(debt=debt).count(), 5)

    def _usd_product(self):
        return Product.objects.create(
            shop=self.shop, name="Blum Tandem", base_unit=self.unit_dona, price_currency="USD",
            cost_price_usd=Decimal("1"), sell_price_usd=Decimal("2"),
            cost_price=Decimal("12900"), sell_price=Decimal("25800"), stock_qty=Decimal("10"),
        )

    def test_new_stock_in_cost_survives_rate_change(self):
        prod = self._usd_product()
        create_stock_in(shop=self.shop, user=self.owner, items=[{"product": prod, "quantity": "5", "unit_cost": "15480"}])
        prod.refresh_from_db()
        self.assertEqual(prod.cost_price_usd, Decimal("1.2"))
        r = self.client.patch("/api/v1/shops/my-shop/", {"usd_rate": "13000"}, format="json")
        self.assertEqual(r.status_code, 200)
        prod.refresh_from_db()
        self.assertEqual(prod.cost_price, Decimal("15600"))
        self.assertEqual(prod.sell_price, Decimal("26000"))

    def test_zero_rate_is_rejected_and_not_saved(self):
        for bad in ("0", "-5"):
            r = self.client.patch("/api/v1/shops/my-shop/", {"usd_rate": bad}, format="json")
            self.assertEqual(r.status_code, 400)
        self.shop.refresh_from_db()
        self.assertEqual(self.shop.usd_rate, Decimal("12900"))

    def test_shift_totals_endpoint(self):
        shift = self.client.post("/api/v1/sales/shifts/open/", {"opening_cash": "1000"}, format="json")
        self.assertEqual(shift.status_code, 201, shift.data)
        r = self.client.get(f"/api/v1/sales/shifts/{shift.data['id']}/totals/")
        self.assertEqual(r.status_code, 200)

    def test_quote_cannot_be_closed_twice(self):
        prod = self._usd_product()
        q = self.client.post("/api/v1/sales/quotes/", {
            "is_reserved": True, "customer_name": "Usta", "customer_phone": "+998931112299",
            "items_input": [{"product": prod.id, "unit": self.unit_dona.id, "quantity": "4"}],
        }, format="json")
        self.assertEqual(q.status_code, 201, q.data)
        url = f"/api/v1/sales/quotes/{q.data['id']}"
        body = {"payment_type": "NASIYA", "due_date": str(timezone.localdate() + timedelta(days=5)), "customer_address": "Chilonzor 9"}
        self.assertEqual(self.client.post(f"{url}/convert/", body, format="json").status_code, 201)
        self.assertEqual(self.client.post(f"{url}/convert/", body, format="json").status_code, 400)
        self.assertEqual(self.client.post(f"{url}/cancel/").status_code, 400)
        prod.refresh_from_db()
        self.assertEqual(prod.stock_qty, Decimal("6"))
        self.assertEqual(Debt.objects.get(shop=self.shop).customer.address, "Chilonzor 9")
