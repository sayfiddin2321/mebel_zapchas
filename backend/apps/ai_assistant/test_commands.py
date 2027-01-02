from decimal import Decimal
from unittest.mock import patch

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.ai_assistant import services
from apps.inventory.models import Product, Unit
from apps.sales.models import Sale
from apps.shops.models import Shop


class AssistantCommandTests(TestCase):
    def setUp(self):
        cache.clear()
        self.shop = Shop.objects.create(name="Market", phone="+998900000000", shop_type="MARKET")
        dona = Unit.objects.create(shop=self.shop, name="Dona", short_name="dona")
        kg = Unit.objects.create(shop=self.shop, name="Kg", short_name="kg")
        self.p = {
            name: Product.objects.create(shop=self.shop, name=name, base_unit=u, sell_price=Decimal(price), stock_qty=qty, min_stock=5)
            for name, u, price, qty in [
                ("Non", dona, 4000, 30), ("Shakar", kg, 13000, 12.5), ("Sement M400", kg, 1200, 0),
                ("Pepsi 1.5 L", dona, 13000, 8), ("Pepsi 0.5 L", dona, 7000, 9), ("Tozalash vositasi", dona, 9000, 9),
            ]
        }
        self.owner = User.objects.create_user(phone="+998900000001", password="x", full_name="Ega", role="SHOP_OWNER", shop=self.shop)
        self.seller = User.objects.create_user(phone="+998900000002", password="x", full_name="Xodim", role="EMPLOYEE", shop=self.shop)
        Sale.objects.create(shop=self.shop, sold_by=self.owner, total_amount=100000, total_cost=70000)
        Sale.objects.create(shop=self.shop, sold_by=self.seller, total_amount=50000, total_cost=30000)

    def say(self, text, user=None):
        api = APIClient()
        api.force_authenticate(user or self.owner)
        res = api.post("/api/v1/ai/parse-sale/", {"text": text}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        return res.data

    def cmd(self, text, user=None):
        return self.say(text, user).get("command") or {}

    def test_cart_commands(self):
        for text, action in [
            ("Oxirgi mahsulotni olib tashla", "REMOVE_LAST"), ("oxirgisini o'chir", "REMOVE_LAST"), ("Savatni tozala", "CLEAR"),
            ("Jami qancha bo'ldi?", "TOTAL"), ("hammasi necha pul", "TOTAL"), ("to'lovga o't", "CHECKOUT"), ("savdoni yakunla", "CHECKOUT"),
            ("Жами қанча бўлди?", "TOTAL"),
        ]:
            self.assertEqual(self.cmd(text).get("action"), action, text)
        removed = self.cmd("shakarni olib tashla")
        self.assertEqual((removed["action"], removed["product_uuids"]), ("REMOVE_ITEM", [str(self.p["Shakar"].client_uuid)]))
        self.assertEqual(len(self.cmd("pepsini o'chir")["product_uuids"]), 2)

    def test_voice_is_written_down_without_seeing_product_list(self):
        api = APIClient()
        api.force_authenticate(self.owner)
        for heard, check in [
            ("oxirgisini olib tashla", lambda d: d["command"]["action"] == "REMOVE_LAST"),
            ("ikkita non", lambda d: d["items"][0]["quantity"] == 2),
        ]:
            with patch("apps.ai_assistant.key_pool.has_any_ai_key", return_value=True), patch.object(
                services, "_call_gemini_json", return_value={"transcript": heard}
            ) as ai:
                audio = SimpleUploadedFile("v.webm", b"x" * 500, content_type="audio/webm")
                data = api.post("/api/v1/ai/parse-sale/", {"audio": audio}).data
            self.assertTrue(check(data), data)
            self.assertEqual(ai.call_count, 1)
            self.assertNotIn("Sement M400", str(ai.call_args))

    def test_money_received(self):
        for text, amount, mode in [
            ("20 ming naqd oldim", 20000, "CASH"), ("yigirma besh ming besh yuz so'm berdi", 25500, "CASH"),
            ("100000 kartadan to'ladi", 100000, "CARD"), ("bir million naqd oldim", 1000000, "CASH"),
        ]:
            c = self.cmd(text)
            self.assertEqual((c.get("action"), c.get("amount"), c.get("mode")), ("PAY", amount, mode), text)

    def test_stock_and_price_come_from_database(self):
        self.assertIn("Sement M400: 0 kg (tugagan)", self.cmd("omborda nechta sement bor")["answer"])
        self.assertIn("Shakar: 12.5 kg", self.cmd("shakar qancha qoldi")["answer"])
        self.assertIn("Pepsi 0.5 L: 9 dona", self.cmd("pepsi bormi")["answer"])
        self.assertIn("13 000 so'm", self.cmd("shakar narxi qancha")["answer"])
        self.assertIn("topilmadi", self.cmd("omborda nechta choynak bor")["answer"])
        self.assertIn("Sement", self.cmd("nimalar tugab qoldi")["answer"])

    def test_seller_sees_only_own_sales_and_no_profit(self):
        self.assertIn("150 000", self.cmd("bugungi savdom qancha?")["answer"])
        self.assertIn("2 ta chek", self.cmd("bugungi savdo qancha")["answer"])
        self.assertIn("50 000", self.cmd("bugungi savdom qancha?", self.seller)["answer"])
        self.assertIn("ruxsat yo'q", self.cmd("bugun qancha foyda qildik", self.seller)["answer"])
        self.assertIn("50 000", self.cmd("bugun qancha foyda qildik")["answer"])
        self.assertIn("0 ta chek", self.cmd("kecha savdo qancha bo'ldi")["answer"])

    def test_sales_are_never_taken_for_commands(self):
        for text, names in [
            ("2 ta non, 1 kilo shakar", ["Non", "Shakar"]), ("uchta non yo'q ikkita non qil", ["Non"]), ("bitta tozalash vositasi", ["Tozalash vositasi"]),
            ("2 ta non, shakar kerakmas", ["Non"]), ("20 minglik shakar", ["Shakar"]), ("3 ta non oldim", ["Non"]),
        ]:
            data = self.say(text)
            self.assertNotIn("command", data, text)
            self.assertEqual([i["name"] for i in data["items"]], names, text)
