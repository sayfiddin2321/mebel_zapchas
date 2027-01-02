from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone

from apps.ai_assistant import key_pool as kp
from apps.ai_assistant.models import AIProviderKey
from apps.ai_assistant.services import question_period

SCHEMA = {"type": "object", "properties": {"ok": {"type": "boolean"}}}


def res(status, body):
    import json

    return SimpleNamespace(status_code=status, text=json.dumps(body), json=lambda: body, content=b"x")


GOOD = res(200, {"choices": [{"message": {"content": '{"ok": true}'}}]})
GONE = res(404, {"error": {"message": "The model does not exist"}})


class PoolReliabilityTests(TestCase):
    def setUp(self):
        cache.clear()

    def key(self, **kw):
        return AIProviderKey.objects.create(**{"name": "k", "provider": "GROQ", "api_key": "gsk_test_12345", **kw})

    def test_single_cooling_key_is_still_tried(self):
        self.key(cooldown_until=timezone.now() + timedelta(seconds=50))
        self.assertTrue(kp.has_any_ai_key("json"))
        with patch.object(kp.requests, "post", return_value=GOOD):
            self.assertEqual(kp.execute_json_with_pool("x", SCHEMA), {"ok": True})

    def test_ready_key_goes_before_cooling_one(self):
        self.key(cooldown_until=timezone.now() + timedelta(seconds=50))
        ok = self.key(api_key="gsk_second_999")
        self.assertEqual([e.id for e in kp.get_candidate_keys("json")], [ok.id])

    def test_retired_models_are_replaced_by_live_list(self):
        self.key(provider="CUSTOM", base_url="http://ai.test/v1", model_name="old-model")
        models = res(200, {"data": [{"id": "text-embed"}, {"id": "qwen-big"}, {"id": "qwen-flash"}]})
        asked = []

        def post(url, json=None, **kw):
            asked.append(json["model"])
            return GOOD if json["model"] == "qwen-flash" else GONE

        with patch.object(kp.requests, "post", side_effect=post), patch.object(kp.requests, "get", return_value=models):
            self.assertEqual(kp.execute_json_with_pool("x", SCHEMA), {"ok": True})
            self.assertEqual(asked, ["old-model", "qwen-flash"])
            kp.execute_json_with_pool("x", SCHEMA)
        self.assertEqual(asked[2:], ["qwen-flash"])

    def test_key_without_money_is_left_at_once(self):
        self.key(provider="OPENAI", api_key="sk-proj-empty1")
        broke = res(429, {"error": {"type": "insufficient_quota"}})
        with patch.object(kp.requests, "post", return_value=broke) as post, self.assertRaises(RuntimeError):
            kp.execute_json_with_pool("x", SCHEMA)
        self.assertEqual(post.call_count, 1)


class QuestionPeriodTests(TestCase):
    def test_periods(self):
        today = date(2027, 1, 6)  # chorshanba
        for q, want in {
            "Bugun qancha foyda bo'ldi?": (today, today),
            "kecha savdo qancha edi": (date(2027, 1, 5), date(2027, 1, 5)),
            "Shu hafta eng ko'p nima sotildi?": (date(2027, 1, 4), today),
            "O'tgan hafta qancha savdo bo'ldi": (date(2026, 12, 28), date(2027, 1, 3)),
            "shu oy foyda qancha": (date(2027, 1, 1), today),
            "o'tgan oyda nima sotildi": (date(2026, 12, 1), date(2026, 12, 31)),
            "за эту неделю": None,
            "xodimlarga oylik qancha berildi": None,
            "kim qarz to'lamadi": None,
        }.items():
            self.assertEqual(question_period(q, today), want, q)


class AddedWordTests(TestCase):
    def test_word_the_seller_did_not_say_becomes_a_choice(self):
        from apps.ai_assistant.services import ProductIndex, _resolve_sale_items_deterministic
        from apps.inventory.models import Product, Unit
        from apps.shops.models import Shop

        shop = Shop.objects.create(name="D", phone="+998901112299")
        unit = Unit.objects.create(shop=shop, name="Dona", short_name="dona")
        for n in ("Petlya GTV", "Petlya Blum", "Coca-Cola 1.5 L", "Coca-Cola 0.5 L"):
            Product.objects.create(shop=shop, name=n, base_unit=unit, sell_price=1000, cost_price=500, stock_qty=50)
        index = ProductIndex(list(Product.objects.filter(shop=shop).select_related("base_unit")))

        def one(said, query):
            return _resolve_sale_items_deterministic(shop, {"transcript": said, "items": [{"query": query, "quantity": 2}]}, index, [])["items"][0]

        vague = one("petlyadan ikkita", "Petlya GTV")
        self.assertLess(vague["confidence"], 0.99)
        self.assertEqual([a["name"] for a in vague["alternatives"]], ["Petlya Blum"])
        for said, query in [("gtv petlyadan ikkita", "Petlya GTV"), ("kola 1.5 litr ikkita", "Coca-Cola 1.5 L")]:
            exact = one(said, query)
            self.assertEqual((exact["name"], exact["alternatives"]), (query, []), said)
            self.assertGreaterEqual(exact["confidence"], 0.85)


class SecondListenTests(TestCase):
    def test_gemini_listens_again_only_when_first_ai_understood_nothing(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        from rest_framework.test import APIClient

        from apps.accounts.models import User
        from apps.ai_assistant import views
        from apps.inventory.models import Product, Unit
        from apps.shops.models import Shop

        cache.clear()
        shop = Shop.objects.create(name="D", phone="+998901112298")
        owner = User.objects.create_user(phone="+998901112298", password="x", full_name="E", role="SHOP_OWNER", shop=shop)
        unit = Unit.objects.create(shop=shop, name="Dona", short_name="dona")
        Product.objects.create(shop=shop, name="Non", base_unit=unit, sell_price=4000, cost_price=3000, stock_qty=50)
        for prov, k in (("OVOZAI", "ovz_1234567"), ("GEMINI", "AIza1234567")):
            AIProviderKey.objects.create(name=prov, provider=prov, api_key=k)
        api = APIClient()
        api.force_authenticate(owner)
        for heard, calls in [({False: "iki ton", True: "ikkita non"}, 2), ({False: "ikkita non", True: "boshqa"}, 1)]:
            with patch.object(views, "transcribe_audio", side_effect=lambda a, m, only_gemini=False: heard[only_gemini]) as ear, patch.object(
                views, "parse_sale_command", return_value={"items": [], "unmatched": [{"query": "iki ton"}]}
            ):
                audio = SimpleUploadedFile("v.webm", b"x" * 500, content_type="audio/webm")
                data = api.post("/api/v1/ai/parse-sale/", {"audio": audio}).data
            self.assertEqual(([(i["name"], i["quantity"]) for i in data["items"]], ear.call_count), ([("Non", 2.0)], calls))
