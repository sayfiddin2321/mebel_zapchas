from django.test import TestCase

from apps.ai_assistant.services import quick_sale_command
from apps.inventory.models import Product, Unit
from apps.shops.models import Shop


class SpokenListTests(TestCase):
    """Ovozda vergul bo'lmaydi: oddiy ro'yxat AI'siz, darhol ajralishi kerak. Shubhali gap esa AI'ga (None) boradi."""

    def setUp(self):
        self.shop = Shop.objects.create(name="Market", phone="+998900000012", shop_type="MARKET")
        kg = Unit.objects.create(shop=self.shop, name="Kilogramm", short_name="kg")
        dona = Unit.objects.create(shop=self.shop, name="Dona", short_name="dona")
        for name, unit in (
            ("Shakar", kg), ("Kartoshka", kg), ("Non", dona), ("Sut 1L", dona), ("Tuxum 10 dona", dona), ("Coca-Cola 1.5L", dona),
        ):
            Product.objects.create(shop=self.shop, name=name, base_unit=unit, sell_price=10000, stock_qty=100)

    def say(self, text):
        result = quick_sale_command(self.shop, text)
        return result and [(i["name"], i["quantity"]) for i in result["items"]]

    def test_list_without_commas(self):
        for text, want in {
            "ikkita non bir kilo shakar bitta sut": [("Non", 2), ("Shakar", 1), ("Sut 1L", 1)],
            "menga ikkita non bilan bir kilo uch yuz gramm shakar bering": [("Non", 2), ("Shakar", 1.3)],
            "non ikkita shakar yarim kilo": [("Non", 2), ("Shakar", 0.5)],
            "2 ta non 1 kg shakar 500 gramm kartoshka": [("Non", 2), ("Shakar", 1), ("Kartoshka", 0.5)],
            "2ta non 1.5kg shakar": [("Non", 2), ("Shakar", 1.5)],
            "yigirma minglik shakar uchta non": [("Shakar", 2), ("Non", 3)],
            "ikkita kola bir yarim litr bitta non": [("Coca-Cola 1.5L", 2), ("Non", 1)],
            "иккита нон бир кило шакар": [("Non", 2), ("Shakar", 1)],
            "ikita non bir kilo şeker": [("Non", 2), ("Shakar", 1)],
        }.items():
            self.assertEqual(self.say(text), want, text)

    def test_unclear_order_is_left_to_ai(self):
        for text in (
            "non ikkita shakar",
            "ikkita non shakar bir kilo",
            "bitta tuxum 10 dona non",
            "bir kilo ucu ze gram shakar",
            "ikkita non bir kilo choynak",
        ):
            self.assertIsNone(self.say(text), text)
