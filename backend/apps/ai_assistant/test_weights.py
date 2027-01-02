from django.test import TestCase

from apps.ai_assistant.services import quick_sale_command
from apps.inventory.models import Product, Unit
from apps.shops.models import Shop


class SpokenWeightTests(TestCase):
    """Oddiy tarozi: kassir og'irlikni ovoz bilan aytadi."""

    def setUp(self):
        self.shop = Shop.objects.create(name="Market", phone="+998900000011", shop_type="MARKET")
        kg = Unit.objects.create(shop=self.shop, name="Kilogramm", short_name="kg")
        dona = Unit.objects.create(shop=self.shop, name="Dona", short_name="dona")
        for name, unit in (("Shakar", kg), ("Kartoshka", kg), ("Non", dona), ("Choy", dona)):
            Product.objects.create(shop=self.shop, name=name, base_unit=unit, sell_price=10000, stock_qty=100)

    def test_weights(self):
        for text, want in {
            "bir kilo uch yuz gramm shakar": 1.3,
            "uch yuz ellik gramm shakar": 0.35,
            "1 kg 350 gramm kartoshka": 1.35,
            "1kg 350gr kartoshka": 1.35,
            "shakar yuz ellik gramm": 0.15,
            "kartoshka ikki kilo sakkiz yuz": 2.8,
            "bir butun uch yuz ellik shakar": 1.35,
            "ikki yarim kilo shakar": 2.5,
            "chorak kilo shakar": 0.25,
            "bir kilo shakar": 1,
            "20 minglik shakar": 2,
            "Bir kilo üç yüz gram şakar.": 1.3,
            "iki kilo elli gram şakar": 2.05,
        }.items():
            with self.subTest(text):
                result = quick_sale_command(self.shop, text)
                self.assertIsNotNone(result)
                self.assertEqual([i["quantity"] for i in result["items"]], [want])

    def test_several_items(self):
        result = quick_sale_command(self.shop, "ikki kilo yuz gramm shakar, uchta non va yarim kilo kartoshka")
        self.assertEqual([i["quantity"] for i in result["items"]], [2.1, 3, 0.5])

    def test_piece_goods_are_not_sold_by_fraction(self):
        # Donalab sotiladigan tovarga gramm aytilsa jim hisoblanmaydi, kassir tekshiradi
        self.assertIsNone(quick_sale_command(self.shop, "400 gramm choy"))
