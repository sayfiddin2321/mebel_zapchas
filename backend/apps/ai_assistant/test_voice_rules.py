from decimal import Decimal
from unittest.mock import patch

from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.ai_assistant import services
from apps.inventory.models import Product, Unit
from apps.sales.models import Customer
from apps.shops.models import Shop


class VoiceRulesTests(TestCase):
    def setUp(self):
        cache.clear()
        self.shop = Shop.objects.create(name="Market", phone="+998900000000", shop_type="MARKET")
        dona = Unit.objects.create(shop=self.shop, name="Dona", short_name="dona")
        kg = Unit.objects.create(shop=self.shop, name="Kg", short_name="kg")
        for name, unit, price in [
            ("Non", dona, 4000), ("Shakar", kg, 13000), ("Pepsi 1.5 L", dona, 13000), ("Pepsi 0.5 L", dona, 7000),
            ("Coca-Cola 1.5 L", dona, 14000), ("Coca-Cola 0.5 L", dona, 8000), ("Olma", kg, 18000),
        ]:
            Product.objects.create(shop=self.shop, name=name, base_unit=unit, sell_price=Decimal(price), stock_qty=100)
        owner = User.objects.create_user(phone="+998900000001", password="x", full_name="Ega", role="SHOP_OWNER", shop=self.shop)
        self.api = APIClient()
        self.api.force_authenticate(owner)

    def say(self, text):
        res = self.api.post("/api/v1/ai/parse-sale/", {"text": text}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        return res.data

    def items(self, text):
        return {i["name"]: i["quantity"] for i in self.say(text)["items"]}

    def test_numbers(self):
        self.assertEqual(self.items("yigirma beshta non"), {"Non": 25})
        self.assertEqual(self.items("ikki yuz ellikta non"), {"Non": 250})
        self.assertEqual(self.items("o'n ikkita non"), {"Non": 12})
        self.assertEqual(self.items("bir yarim kilo shakar"), {"Shakar": 1.5})
        self.assertEqual(self.items("2,5 kg shakar,3 ta non"), {"Shakar": 2.5, "Non": 3})
        self.assertEqual(self.items("yigirma ming so'mlik shakar"), {"Shakar": 1.538})

    def test_size_in_name_is_not_quantity(self):
        self.assertEqual(self.items("yarim kilo olma, bitta kola 1.5"), {"Olma": 0.5, "Coca-Cola 1.5 L": 1})
        self.assertEqual(self.items("2 ta pepsi 0.5 litr"), {"Pepsi 0.5 L": 2})

    def test_self_correction(self):
        self.assertEqual(self.items("uchta non yo'q ikkita non qil"), {"Non": 2})
        self.assertEqual(self.items("3 ta non yo'q ikkita"), {"Non": 2})
        self.assertEqual(self.items("2 ta non, shakar kerakmas"), {"Non": 2})

    def test_unknown_product_is_reported_and_ambiguous_offers_choice(self):
        data = self.say("2 ta choy, 1 ta non, 1 ta pepsi")
        self.assertEqual([u["query"] for u in data["unmatched"]], ["choy"])
        pepsi = next(i for i in data["items"] if i["name"].startswith("Pepsi"))
        self.assertEqual(len(pepsi["alternatives"]), 1)

    def test_item_dropped_by_ai_is_restored_and_private_data_not_sent(self):
        Customer.objects.create(shop=self.shop, full_name="Maxfiy Mijoz", phone="+998901234567")
        with patch.object(services, "has_gemini_key", return_value=True), patch.object(
            services, "_call_gemini_json", return_value={"items": [{"query": "Non", "quantity": 1}]}
        ) as gemini:
            data = self.say("2 ta choy, 1 ta non")
        self.assertEqual([u["query"] for u in data["unmatched"]], ["choy"])
        self.assertEqual([i["name"] for i in data["items"]], ["Non"])
        sent = str(gemini.call_args)
        self.assertNotIn("Maxfiy", sent)
        self.assertNotIn("13000", sent)

    def test_size_guessed_by_ai_is_offered_as_choice_and_customer_is_not_a_product(self):
        answer = {"items": [{"query": "Pepsi 0.5 L", "quantity": 2}], "customer_query": "Karim", "payment_mode": "NASIYA"}
        with patch.object(services, "has_gemini_key", return_value=True), patch.object(services, "_call_gemini_json", return_value=answer):
            data = self.say("2 ta pepsi, Karimga nasiya")
            self.assertEqual([a["name"] for a in data["items"][0]["alternatives"]], ["Pepsi 1.5 L"])
            self.assertEqual((data["unmatched"], data["customer_query"]), ([], "Karim"))
            exact = self.say("2 ta pepsi 0.5 litr")
            self.assertEqual(exact["items"][0]["alternatives"], [])
        data = self.say("2 ta pepsi, Karimga nasiya")
        self.assertEqual((data["unmatched"], data["customer_query"]), ([], "karim"))

    def test_simple_command_needs_no_ai_and_unclear_one_goes_to_ai(self):
        quick = services.quick_sale_command(self.shop, "2 ta non")
        self.assertEqual((quick["engine"], quick["items"][0]["quantity"]), ("local", 2.0))
        for unclear in ("", "2 ta choynak", "2 ta non, Karimga nasiya", "falonchi narsadan ber"):
            self.assertIsNone(services.quick_sale_command(self.shop, unclear), unclear)

    def test_missing_size_and_repeated_product_are_flagged(self):
        answer = {"items": [{"query": "Pepsi 3 L", "quantity": 1}, {"query": "Non", "quantity": 3}, {"query": "Non", "quantity": 2}]}
        with patch.object(services, "has_gemini_key", return_value=True), patch.object(services, "_call_gemini_json", return_value=answer):
            data = self.say("1 ta pepsi 3 litr, 3 ta non, 2 ta non")
        self.assertTrue(all(i["confidence"] <= 0.8 for i in data["items"]), data["items"])
        self.assertEqual(self.say("1 ta pepsi 1.5 litr")["items"][0]["confidence"] >= 0.9, True)

    def test_debt_never_goes_to_a_guessed_customer(self):
        for name in ("Alisher Karimov", "Usta Ali", "Ali Valiyev"):
            Customer.objects.create(shop=self.shop, full_name=name, phone="+99890" + str(abs(hash(name)))[:7])
        data = self.say("3 ta non Aliga nasiya")
        self.assertIsNone(data["customer"])
        data = self.say("3 ta non, Usta Aliga nasiya")
        self.assertEqual(data["customer"]["full_name"], "Usta Ali")

    @override_settings(AI_DAILY_LIMIT_PER_SHOP=2)
    def test_daily_limit_counts_only_real_ai_calls(self):
        def send(text):
            return self.api.post("/api/v1/ai/parse-sale/", {"text": text}, format="json").status_code

        self.assertEqual([send("1 ta choynak") for _ in range(3)], [200, 200, 429])
        self.assertEqual(send("1 ta non"), 200)

    def test_large_shop_sees_every_product(self):
        unit = Unit.objects.get(shop=self.shop, short_name="dona")
        Product.objects.bulk_create([Product(shop=self.shop, name=f"Tovar{i} Model{i}", base_unit=unit, sell_price=1) for i in range(3000)])
        Product.objects.create(shop=self.shop, name="Zira ziravor", base_unit=unit, sell_price=5000, stock_qty=5)
        self.assertEqual(self.items("2 ta zira"), {"Zira ziravor": 2})
