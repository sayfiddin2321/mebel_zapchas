import uuid
from decimal import Decimal
from unittest.mock import patch

from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.inventory.models import Product, StockMovement, Unit
from apps.sales.models import Sale
from apps.shops.models import Plan, Shop


class ManyCashiersTests(TestCase):
    """Bir do'konda har bir xodim o'z telefonidan sotadi."""

    def setUp(self):
        self.shop = Shop.objects.create(name="Market", phone="+998900000010", plan=Plan.objects.create(name="P", max_employees=10))
        self.unit = Unit.objects.create(shop=self.shop, name="Kilogramm", short_name="kg")
        self.product = Product.objects.create(shop=self.shop, name="Shakar", base_unit=self.unit, sell_price=10000, stock_qty=100)
        self.users = [
            User.objects.create_user(phone=f"+99890000002{i}", password="secret1", full_name=f"Xodim {i}", role="EMPLOYEE", shop=self.shop)
            for i in range(3)
        ]

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def sale(self, qty="0.350"):
        return {
            "client_uuid": str(uuid.uuid4()),
            "type": "sale_create",
            "payload": {
                "items": [{"product_uuid": str(self.product.client_uuid), "unit_name": "kg", "quantity": qty, "unit_price": "10000"}],
                "payment_type": "CASH",
                "payments": [{"method": "CASH", "amount": str(Decimal(qty) * 10000)}],
            },
        }

    def push(self, user, *ops):
        return self.client_for(user).post("/api/v1/sync/push/", {"device_id": f"t{user.pk}", "operations": list(ops)}, format="json").data

    def test_each_cashier_sells_and_others_see_the_stock(self):
        for user in self.users:
            result = self.push(user, self.sale())
            self.assertEqual(result["applied"], 1, result)
        data = self.client_for(self.users[0]).get("/api/v1/sync/pull/?since_version=0").data
        self.assertEqual(Decimal(data["products"][0]["stock_qty"]), Decimal("98.950"))
        self.assertEqual(len(data["sales"]), 1)  # hisobot ruxsati yo'q xodim faqat o'z savdosini ko'radi

    def test_repeated_push_is_sold_once(self):
        op = self.sale()
        self.assertEqual(self.push(self.users[0], op)["applied"], 1)
        self.assertEqual(self.push(self.users[0], op)["already_applied"], 1)
        self.assertEqual(Sale.objects.count(), 1)

    def test_pull_without_changes_is_light(self):
        client = self.client_for(self.users[0])
        version = client.get("/api/v1/sync/pull/").data["current_sync_version"]
        with patch("apps.sync.views.ProductSerializer", side_effect=AssertionError("so'ralmasligi kerak")):
            data = client.get(f"/api/v1/sync/pull/?since_version={version}").data
        self.assertEqual((data["products"], data["sales"], data["current_sync_version"]), ([], [], version))
        self.push(self.users[1], self.sale())
        self.assertEqual(len(client.get(f"/api/v1/sync/pull/?since_version={version}").data["products"]), 1)

    def test_price_edit_does_not_undo_a_sale(self):
        opened_before_sale = Product.objects.get(pk=self.product.pk)
        StockMovement.record(shop=self.shop, product=self.product, movement_type="SALE", delta_qty_base=Decimal("-5"))
        opened_before_sale.sell_price = 12000
        opened_before_sale.save()
        fresh = Product.objects.get(pk=self.product.pk)
        self.assertEqual((fresh.sell_price, fresh.stock_qty), (Decimal("12000"), Decimal("95")))
