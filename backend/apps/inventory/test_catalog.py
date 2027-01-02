from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

import requests
from django.core.cache import cache
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.inventory import catalog
from apps.inventory.barcodes import gtin_valid, is_public_barcode, join_extra, normalize_barcode
from apps.inventory.models import GlobalCatalogProduct, Product, Unit
from apps.inventory.soliq import row_to_item
from apps.shops.models import Shop

COLA = "5449000000996"
PEPSI = "4780022620153"


class BarcodeRulesTests(SimpleTestCase):
    def test_same_product_read_differently_gives_one_code(self):
        self.assertEqual(normalize_barcode("012000001291"), "0012000001291")
        self.assertEqual(normalize_barcode("0012000001291"), "0012000001291")
        self.assertEqual(normalize_barcode("0" + COLA), COLA)
        self.assertEqual(normalize_barcode(f" {COLA}\r\n"), COLA)

    def test_asl_belgisi_datamatrix_gives_product_code(self):
        self.assertEqual(normalize_barcode(f"010{COLA}21abcDEF\x1d93Zx12"), COLA)
        self.assertEqual(normalize_barcode(f"]d2010{COLA}21abcDEF"), COLA)

    def test_wrong_check_digit_and_internal_codes_are_not_public(self):
        self.assertFalse(gtin_valid("4780015050016"))
        self.assertFalse(is_public_barcode("4780015050016"))
        self.assertFalse(is_public_barcode("2200012010005"))
        self.assertFalse(is_public_barcode("00012"))
        self.assertTrue(is_public_barcode(COLA))

    def test_soliq_row_gives_short_name(self):
        item = row_to_item({
            "internationalCode": "7891024128992", "subPositionName": "Tish pastasi", "brandName": "Colgate",
            "attributeName": "TripleAction, 100 ml", "mxikCode": "03306001001001001",
        })
        self.assertEqual(item["name"], "Tish pastasi Colgate, TripleAction, 100 ml")
        self.assertIsNone(row_to_item({"internationalCode": None, "brandName": "X"}))


class SharedCatalogTests(TestCase):
    def setUp(self):
        cache.clear()
        self.shops = [self._shop(i) for i in range(3)]

    def _shop(self, i):
        shop = Shop.objects.create(name=f"Market {i}", phone=f"+99890000000{i}", shop_type="MARKET")
        shop.dona = Unit.objects.create(shop=shop, name="Dona", short_name="dona", is_default=True)
        shop.kg = Unit.objects.create(shop=shop, name="Kilogramm", short_name="kg")
        owner = User.objects.create_user(phone=f"+99891000000{i}", password="x", full_name="Ega", role="SHOP_OWNER", shop=shop)
        shop.api = APIClient()
        shop.api.force_authenticate(owner)
        return shop

    def _push(self, shop, name, barcode, uuid=None, **extra):
        op = {"client_uuid": str(uuid or uuid4()), "type": "product_upsert",
              "payload": {"name": name, "barcode": barcode, "sell_price": 9000, "cost_price": 7000, "initial_stock_qty": 5, **extra}}
        res = shop.api.post("/api/v1/sync/push/", {"device_id": "t", "operations": [op]}, format="json")
        self.assertEqual(res.data["results"][0]["status"], "APPLIED", res.data)
        return Product.objects.get(client_uuid=op["client_uuid"])

    def _lookup(self, shop, code):
        return shop.api.get("/api/v1/inventory/barcode-lookup/", {"code": code}).data

    def test_product_from_one_shop_appears_in_another_without_price_or_stock(self):
        a, b, _ = self.shops
        self._push(a, "Pepsi 1 L", PEPSI)
        hit = self._lookup(b, PEPSI)
        self.assertTrue(hit["found"])
        self.assertFalse(hit["in_shop"])
        self.assertEqual(hit["name"], "Pepsi 1 L")
        self.assertNotIn("sell_price", hit)
        self.assertNotIn("stock_qty", hit)

    def test_majority_name_wins_over_one_wrong_shop(self):
        a, b, c = self.shops
        self._push(a, "xato nom", PEPSI)
        self._push(b, "Pepsi 1 L", PEPSI)
        self._push(c, "pepsi 1 l", PEPSI)
        g = GlobalCatalogProduct.objects.get(barcode=PEPSI)
        self.assertEqual(g.name, "Pepsi 1 L")
        self.assertEqual(g.usage_count, 3)

    def test_one_shop_cannot_vote_twice_and_cannot_change_trusted_name(self):
        a, b, _ = self.shops
        GlobalCatalogProduct.objects.create(barcode=COLA, name="Coca-Cola 0.33 L", source="SOLIQ")
        p = self._push(a, "kola", COLA)
        self._push(a, "kola 2", COLA, uuid=p.client_uuid)
        self._push(b, "kola", COLA)
        g = GlobalCatalogProduct.objects.get(barcode=COLA)
        self.assertEqual(g.name, "Coca-Cola 0.33 L")
        self.assertEqual(g.usage_count, 2)

    def test_misread_and_internal_codes_do_not_pollute_shared_catalog(self):
        self._push(self.shops[0], "Xato", "4780015050016")
        self._push(self.shops[0], "Tarozi", "00012")
        self.assertEqual(GlobalCatalogProduct.objects.count(), 0)

    def test_external_source_saved_once_then_no_internet_needed(self):
        item = {"barcode": PEPSI, "name": "Pepsi, 1,0 l", "category_name": "", "unit_short": "dona", "image_url": "", "mxik_code": "022"}
        with patch.object(catalog.soliq, "find_by_barcode", return_value=item) as soliq:
            self.assertEqual(self._lookup(self.shops[0], PEPSI)["source"], "SOLIQ")
            self.assertEqual(self._lookup(self.shops[1], PEPSI)["name"], "Pepsi, 1,0 l")
            self.assertEqual(soliq.call_count, 1)

    def test_not_found_is_remembered_but_network_error_is_not(self):
        with (
            patch.object(catalog, "_fetch_open_facts", return_value=None),
            patch.object(catalog, "_fetch_brocade", return_value=None),
            patch.object(catalog, "_fetch_upcitemdb", return_value=None),
            patch.object(catalog.soliq, "find_by_barcode") as soliq,
        ):
            soliq.side_effect = requests.ConnectionError
            self.assertFalse(self._lookup(self.shops[0], PEPSI)["found"])
            soliq.side_effect = None
            soliq.return_value = None
            self.assertFalse(self._lookup(self.shops[0], PEPSI)["found"])
            self.assertFalse(self._lookup(self.shops[0], PEPSI)["found"])
            self.assertEqual(soliq.call_count, 2)
        self._push(self.shops[1], "Pepsi 1 L", PEPSI)
        self.assertTrue(self._lookup(self.shops[0], PEPSI)["found"])

    def test_upc_saved_by_one_scanner_found_by_another(self):
        shop = self.shops[0]
        Product.objects.create(shop=shop, name="Eski yozuv", barcode="012000001291", base_unit=shop.dona)
        self.assertEqual(self._lookup(shop, "0012000001291")["name"], "Eski yozuv")

    def test_extra_barcodes_found_and_clash_refused(self):
        shop = self.shops[0]
        p = self._push(shop, "Pepsi", PEPSI, extra_barcodes=f"{COLA}")
        self.assertEqual(p.extra_barcodes, f",{COLA},")
        self.assertEqual(self._lookup(shop, COLA)["product_id"], p.id)
        other = self._push(shop, "Boshqa", "", extra_barcodes=f"{COLA},7891024128992")
        self.assertEqual(other.extra_barcodes, ",7891024128992,")
        res = shop.api.patch(f"/api/v1/inventory/products/{other.id}/", {"extra_barcodes": COLA}, format="json")
        self.assertEqual(res.status_code, 400)

    def test_scale_number_is_saved_and_never_repeats(self):
        shop = self.shops[0]
        fixed = Product.objects.create(shop=shop, name="Anor", barcode="1", base_unit=shop.kg, sell_price=1)
        plain = Product.objects.create(shop=shop, name="Banan", base_unit=shop.kg, sell_price=Decimal(20000))
        boxed = Product.objects.create(shop=shop, name="Choy", barcode=PEPSI, base_unit=shop.kg, sell_price=1)
        first = shop.api.get("/api/v1/inventory/scale-plu-export/").content
        for p in (fixed, plain, boxed):
            p.refresh_from_db()
        self.assertEqual((fixed.barcode, plain.barcode, boxed.barcode), ("1", "00002", PEPSI))
        self.assertEqual(boxed.extra_barcodes, join_extra(["00003"]))
        self.assertEqual(first, shop.api.get("/api/v1/inventory/scale-plu-export/").content)

    def test_catalog_sync_pages_and_returns_only_changes(self):
        GlobalCatalogProduct.objects.bulk_create([GlobalCatalogProduct(barcode=str(i), name=f"T{i}") for i in range(5)])
        api = self.shops[0].api
        seen, cursor = [], ""
        with patch.object(catalog, "SYNC_PAGE", 2):
            while True:
                data = api.get("/api/v1/inventory/catalog-sync/", {"cursor": cursor}).data
                seen += [r[0] for r in data["items"]]
                cursor = data["cursor"]
                if not data["has_more"]:
                    break
        self.assertEqual(sorted(seen), ["0", "1", "2", "3", "4"])
        self.assertEqual(api.get("/api/v1/inventory/catalog-sync/", {"cursor": cursor}).data["items"], [])
        GlobalCatalogProduct.objects.get(barcode="3").save()
        self.assertEqual([r[0] for r in api.get("/api/v1/inventory/catalog-sync/", {"cursor": cursor}).data["items"]], ["3"])

    def test_phone_gets_only_its_own_sector_but_scan_finds_everything(self):
        shop = self.shops[0]
        for code, sector in ((PEPSI, "FOOD"), ("4780099887763", "BUILD"), (COLA, "")):
            GlobalCatalogProduct.objects.create(barcode=code, name=sector or "Umumiy", sector=sector, source="SOLIQ")

        def sync(cursor=""):
            return shop.api.get("/api/v1/inventory/catalog-sync/", {"cursor": cursor}).data

        first = sync()
        self.assertEqual(({r[0] for r in first["items"]}, first["reset"]), ({PEPSI, COLA}, True))
        self.assertFalse(sync(first["cursor"])["reset"])
        self.assertTrue(self._lookup(shop, "4780099887763")["found"])
        Shop.objects.filter(pk=shop.pk).update(shop_type="BAZA")
        shop.api.force_authenticate(User.objects.get(shop=shop))
        changed = sync(first["cursor"])
        self.assertEqual(({r[0] for r in changed["items"]}, changed["reset"]), ({"4780099887763", COLA}, True))

    def test_starter_catalog_has_only_valid_codes_and_collects_old_products(self):
        shop = self.shops[0]
        Product.objects.create(shop=shop, name="Oldingi tovar", barcode="4780099887763", base_unit=shop.dona)
        res = catalog.seed_uzbekistan_catalog()
        self.assertGreater(res["created"], 130000)
        self.assertEqual([b for b in GlobalCatalogProduct.objects.values_list("barcode", flat=True) if not is_public_barcode(b)], [])
        self.assertTrue(GlobalCatalogProduct.objects.filter(barcode="4780099887763", source="SHOP").exists())
        self.assertEqual(catalog.seed_uzbekistan_catalog()["created"], 0)
