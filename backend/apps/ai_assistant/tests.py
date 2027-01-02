from datetime import timedelta
from decimal import Decimal
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.inventory.models import Product, Unit
from apps.sales.models import Customer
from apps.shops.models import Plan, Shop


class ShopModesAndAIAssistantTests(TestCase):
    def setUp(self):
        self.plan = Plan.objects.create(name="Pro AI", price_monthly=250000, ai_enabled=True)
        self.shop = Shop.objects.create(
            name="Baraka Minimarket",
            shop_type="MARKET",
            ai_enabled=True,
            phone="+998901112233",
            plan=self.plan,
        )
        self.owner = User.objects.create_user(
            phone="+998901112233",
            password="pass1234",
            full_name="Akmal",
            role="SHOP_OWNER",
            shop=self.shop,
        )
        self.dona = Unit.objects.create(shop=self.shop, name="Dona", short_name="dona", is_default=True)
        self.kg = Unit.objects.create(shop=self.shop, name="Kilogramm", short_name="kg")
        self.non = Product.objects.create(
            shop=self.shop,
            name="Issiq non",
            base_unit=self.dona,
            cost_price=Decimal("3000"),
            sell_price=Decimal("4000"),
            stock_qty=Decimal("50"),
            is_quick_item=True,
            expiry_date=timezone.localdate() + timedelta(days=2),
        )
        self.shakar = Product.objects.create(
            shop=self.shop,
            name="Shakar oq",
            base_unit=self.kg,
            cost_price=Decimal("12000"),
            sell_price=Decimal("14000"),
            stock_qty=Decimal("100"),
            is_quick_item=True,
        )
        self.choy = Product.objects.create(
            shop=self.shop,
            name="Ko'k choy 95",
            base_unit=self.kg,
            cost_price=Decimal("40000"),
            sell_price=Decimal("50000"),
            stock_qty=Decimal("2"),
            min_stock=Decimal("5"),
        )
        self.customer = Customer.objects.create(
            shop=self.shop, full_name="Usta Ali", phone="+998931234567"
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.owner)

    def test_parse_sale_command_exact_math_and_gram_conversion(self):
        res = self.client.post(
            "/api/v1/ai/parse-sale/",
            {"text": "3 ta issiq non, 2.5 kg shakar, 500 gr choy, Aliga nasiya 10 kunga"},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.content)
        data = res.json()
        self.assertEqual(len(data["items"]), 3)
        # 3 * 4000 = 12000, 2.5 * 14000 = 35000, 0.5 * 50000 = 25000 => 72000
        self.assertEqual(data["total_amount"], 72000.0)
        self.assertEqual(data["payment_mode"], "NASIYA")
        self.assertEqual(data["customer"]["full_name"], "Usta Ali")
        self.assertEqual(data["due_date"], (timezone.localdate() + timedelta(days=10)).isoformat())

    def test_ai_insights_includes_expiring_and_low_stock(self):
        res = self.client.get("/api/v1/ai/insights/")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["metrics"]["shop_type"], "MARKET")
        self.assertEqual(len(data["metrics"]["expiring"]), 1)
        self.assertEqual(data["metrics"]["expiring"][0]["name"], "Issiq non")
        self.assertEqual(len(data["metrics"]["low_stock"]), 1)
        self.assertTrue(len(data["bullets"]) >= 2)

    def test_ai_blocked_when_disabled_on_shop(self):
        self.shop.ai_enabled = False
        self.shop.save(update_fields=["ai_enabled"])
        res = self.client.post("/api/v1/ai/parse-sale/", {"text": "2 ta non"}, format="json")
        self.assertEqual(res.status_code, 403)

    def test_global_catalog_barcode_crowdsourcing_and_scale_plu_export(self):
        from apps.inventory.catalog import contribute_to_global_catalog, lookup_barcode
        from apps.inventory.models import GlobalCatalogProduct

        # 1-do'kon yangi shtrix-kod qo'shsa umumiy bazaga saqlanadi
        prod = Product.objects.create(
            shop=self.shop,
            name="Chortoq Suv 1.5L",
            barcode="4780099887763",
            base_unit=self.dona,
            sell_price=Decimal("7000"),
            image_url="https://example.com/chortoq.jpg",
        )
        contribute_to_global_catalog(prod)
        self.assertTrue(GlobalCatalogProduct.objects.filter(barcode="4780099887763").exists())

        # 2-do'kon o'sha shtrix-kodni qidirganda avtomatik nomi va rasmi chiqadi
        shop2 = Shop.objects.create(name="Ikkinchi Market", shop_type="MARKET", phone="+998909998877")
        Unit.objects.create(shop=shop2, name="Dona", short_name="dona", is_default=True)
        hit = lookup_barcode(shop2, "4780099887763", allow_external=False)
        self.assertTrue(hit["found"])
        self.assertFalse(hit["in_shop"])
        self.assertEqual(hit["name"], "Chortoq Suv 1.5L")
        self.assertEqual(hit["image_url"], "https://example.com/chortoq.jpg")

        # Tarozi PLU CSV eksporti kg tovarlarni chiqaradi
        plu_res = self.client.get("/api/v1/inventory/scale-plu-export/")
        self.assertEqual(plu_res.status_code, 200)
        csv_text = plu_res.content.decode("utf-8-sig")
        self.assertIn("Shakar oq", csv_text)
        self.assertIn("Ko'k choy 95", csv_text)

    def test_superadmin_global_catalog_seed_crud_and_excel_import(self):
        from django.core.files.uploadedfile import SimpleUploadedFile

        # Oddiy do'kon egasi Super Admin katalogiga kira olmaydi
        r_denied = self.client.get("/api/v1/inventory/global-catalog/")
        self.assertEqual(r_denied.status_code, 403)

        # Super Admin yaratamiz
        admin = User.objects.create_superuser(phone="+998900009999", password="pass", full_name="Super")
        self.client.force_authenticate(user=admin)

        # 1) O'zbekiston boshlang'ich bazasini yuklash
        r_seed = self.client.post("/api/v1/inventory/global-catalog/seed-uzbekistan/")
        self.assertEqual(r_seed.status_code, 200)
        self.assertGreaterEqual(r_seed.data["created"], 50)

        # 2) Statistika va qidiruv
        r_stats = self.client.get("/api/v1/inventory/global-catalog/stats/")
        self.assertEqual(r_stats.status_code, 200)
        self.assertGreaterEqual(r_stats.data["total"], 50)

        r_search = self.client.get("/api/v1/inventory/global-catalog/?search=Pepsi")
        self.assertEqual(r_search.status_code, 200)
        self.assertGreaterEqual(len(r_search.data["results"]), 1)

        # 3) Shablon Excel yuklab olish va qayta import qilish
        r_tpl = self.client.get("/api/v1/inventory/global-catalog/template-excel/")
        self.assertEqual(r_tpl.status_code, 200)

        csv_bytes = "Shtrix-kod;Nomi;Kategoriya;Birlik;Rasm URL\n4780088776658;Ermak Pista 100g;Sneklar;dona;\n".encode("utf-8")
        up = SimpleUploadedFile("catalog.csv", csv_bytes, content_type="text/csv")
        r_imp = self.client.post("/api/v1/inventory/global-catalog/import-excel/", {"file": up}, format="multipart")
        self.assertEqual(r_imp.status_code, 200)
        self.assertEqual(r_imp.data["created"], 1)

        # 4) Do'kon egasi o'sha import qilingan tovarni shtrix-kod orqali topa oladi
        self.client.force_authenticate(user=self.owner)
        r_lookup = self.client.get("/api/v1/inventory/barcode-lookup/?code=4780088776658")
        self.assertEqual(r_lookup.status_code, 200)
        self.assertTrue(r_lookup.data["found"])
        self.assertEqual(r_lookup.data["name"], "Ermak Pista 100g")

    def test_filler_words_filtered_and_by_amount_voice_calculation(self):
        # Parazit so'zlar ("mmm, xmm, haligi, aaa") tozalanib, "20 minglik shakar" aniq kg ga aylanadi
        res = self.client.post(
            "/api/v1/ai/parse-sale/",
            {"text": "mmm xmm haligi 2 ta non, aaa anaqa 20 minglik shakar, iltimos"},
            format="json",
        )
        self.assertEqual(res.status_code, 200)
        by_name = {it["name"]: it for it in res.data["items"]}
        self.assertIn("Issiq non", by_name)
        self.assertEqual(by_name["Issiq non"]["quantity"], 2.0)
        self.assertIn("Shakar oq", by_name)
        self.assertAlmostEqual(by_name["Shakar oq"]["quantity"], 1.429, places=3)
        self.assertEqual(by_name["Shakar oq"]["by_amount_uzs"], 20000.0)

        # Faqat parazit / shovqin bo'lsa hech narsa o'ylab topilmaydi
        res_empty = self.client.post(
            "/api/v1/ai/parse-sale/",
            {"text": "mmm xmm aaa eee haligi anaqa"},
            format="json",
        )
        self.assertEqual(res_empty.status_code, 200)
        self.assertEqual(res_empty.data["items"], [])

    def test_unit_soft_delete_preserves_products_and_supports_restore(self):
        # "kg" birligi mahsulotda ishlatilayotgan bo'lsa ham xavfsiz (soft) o'chiriladi, mahsulot saqlanadi!
        r_del = self.client.delete(f"/api/v1/inventory/units/{self.kg.id}/")
        self.assertEqual(r_del.status_code, 204)
        self.shakar.refresh_from_db()
        self.assertEqual(self.shakar.base_unit.short_name, "kg")

        # O'chirilgan birliklar ro'yxatida chiqadi
        r_list = self.client.get("/api/v1/inventory/units/deleted/")
        self.assertEqual(r_list.status_code, 200)
        self.assertTrue(any(u["short_name"] == "kg" for u in r_list.data))

        # 1 bosishda tiklash ishlaydi
        r_res = self.client.post(f"/api/v1/inventory/units/{self.kg.id}/restore/")
        self.assertEqual(r_res.status_code, 200)
        self.kg.refresh_from_db()
        self.assertFalse(self.kg.is_deleted)

        # Qayta o'chirib, shu short_name bilan yangidan yaratilsa avtomatik tiklanadi
        self.client.delete(f"/api/v1/inventory/units/{self.kg.id}/")
        r_recreate = self.client.post("/api/v1/inventory/units/", {"name": "Kilogramm", "short_name": "kg"}, format="json")
        self.assertEqual(r_recreate.status_code, 201)
        self.assertEqual(r_recreate.data["id"], self.kg.id)

    def test_enriched_z_report_and_ai_ask_report(self):
        today = str(timezone.localdate())
        r_rep = self.client.get(f"/api/v1/reports/period/?start_date={today}&end_date={today}")
        self.assertEqual(r_rep.status_code, 200)
        for key in ("stock_in_paid", "stock_in_debt", "cashbox_balance", "customer_debt", "supplier_debt", "net_debt_balance"):
            self.assertIn(key, r_rep.data)
        self.assertGreaterEqual(r_rep.data["stock_value"]["products_count"], 1)

        r_ai = self.client.post(
            "/api/v1/ai/ask-report/",
            {"question": "Omborda qancha summalik tovar bor?", "start_date": today, "end_date": today},
            format="json",
        )
        self.assertEqual(r_ai.status_code, 200)
        self.assertIn("Omborda", r_ai.data["answer"])

    def test_superadmin_edit_shop_reset_password_extend_and_edit_plan(self):
        from apps.shops.models import SubscriptionPayment

        admin = User.objects.create_superuser(phone="+998900008888", password="adminpass", full_name="SuperAdmin")
        self.client.force_authenticate(user=admin)

        # 1) Do'konni tahrirlash
        r_edit = self.client.patch(
            f"/api/v1/shops/list/{self.shop.id}/",
            {"name": "Baraka Pro Market", "shop_type": "DOKON", "sms_balance": 250},
            format="json",
        )
        self.assertEqual(r_edit.status_code, 200)
        self.assertEqual(r_edit.data["name"], "Baraka Pro Market")
        self.assertEqual(r_edit.data["shop_type"], "DOKON")

        # 2) Do'kon egasining parolini o'zgartirish va yangi parol bilan kirish
        r_pwd = self.client.post(
            f"/api/v1/shops/list/{self.shop.id}/reset-owner-password/",
            {"new_password": "newpass999", "owner_full_name": "Akmaljon"},
            format="json",
        )
        self.assertEqual(r_pwd.status_code, 200)
        self.owner.refresh_from_db()
        self.assertTrue(self.owner.check_password("newpass999"))
        self.assertEqual(self.owner.full_name, "Akmaljon")

        # 3) Obunani +30 kun uzaytirish + SMS qo'shish + to'lov tarixiga yozish
        r_ext = self.client.post(
            f"/api/v1/shops/list/{self.shop.id}/extend/",
            {"days": 30, "plan_id": self.plan.id, "add_sms": 100, "record_payment": True, "amount": 250000},
            format="json",
        )
        self.assertEqual(r_ext.status_code, 200)
        self.shop.refresh_from_db()
        self.assertEqual(self.shop.sms_balance, 350)
        self.assertEqual(self.shop.subscription_expires_at, timezone.localdate() + timedelta(days=30))
        self.assertTrue(SubscriptionPayment.objects.filter(shop=self.shop, amount=250000).exists())

        # 4) Tarifni tahrirlash
        r_plan = self.client.patch(
            f"/api/v1/shops/plans/{self.plan.id}/",
            {"price_monthly": "300000", "max_employees": 15, "ai_enabled": False},
            format="json",
        )
        self.assertEqual(r_plan.status_code, 200)
        self.plan.refresh_from_db()
        self.assertEqual(self.plan.max_employees, 15)
        self.assertFalse(self.plan.ai_enabled)

    def test_superadmin_ai_key_pool_round_robin_cooldown_and_limits(self):
        from django.core.cache import cache
        from apps.ai_assistant.key_pool import get_candidate_keys, record_failure, record_success
        from apps.ai_assistant.models import AIProviderKey

        cache.clear()

        # Oddiy do'kon egasi AI kalitlariga kira olmaydi
        self.assertEqual(self.client.get("/api/v1/ai/keys/").status_code, 403)

        admin = User.objects.create_superuser(phone="+998900007777", password="adminpass", full_name="Super")
        self.client.force_authenticate(user=admin)

        # 2 ta bir xil priority'dagi kalit ulaymiz (Gemini + Groq)
        r1 = self.client.post(
            "/api/v1/ai/keys/",
            {"name": "Gemini #1", "provider": "GEMINI", "api_key": "AIzaSyTestKeyNumberOne12345", "priority": 1},
            format="json",
        )
        r2 = self.client.post(
            "/api/v1/ai/keys/",
            {"name": "Groq #2", "provider": "GROQ", "api_key": "gsk_TestKeyNumberTwo67890", "priority": 1, "daily_limit": 2},
            format="json",
        )
        self.assertEqual(r1.status_code, 201)
        self.assertEqual(r2.status_code, 201)
        # Xom kalit javobda hech qachon qaytmaydi, faqat niqoblangan ko'rinish!
        self.assertNotIn("api_key", r1.data)
        self.assertEqual(r1.data["masked_key"], "AIzaSy...2345")

        # Round-robin: birinchi bo'lib #1 chiqadi, muvaffaqiyatdan keyin #2 oldinga o'tadi
        cands = get_candidate_keys("json")
        self.assertEqual([c.name for c in cands[:2]], ["Gemini #1", "Groq #2"])
        record_success(cands[0])
        cands_after = get_candidate_keys("json")
        self.assertEqual(cands_after[0].name, "Groq #2")

        # Groq #2 da 429 xatosi bo'lsa avtomatik tanaffusga (cooldown) tushadi va darhol Gemini #1 yopib ketadi
        record_failure(cands_after[0], RuntimeError("HTTP 429 rate limit exceeded"))
        cands_failover = get_candidate_keys("json")
        self.assertEqual([c.name for c in cands_failover], ["Gemini #1"])

        # Summary va reset-cooldown tekshiruvi
        r_sum = self.client.get("/api/v1/ai/keys/summary/")
        self.assertEqual(r_sum.status_code, 200)
        self.assertEqual(r_sum.data["in_cooldown"], 1)
        self.assertEqual(r_sum.data["healthy"], 1)

        k2_id = r2.data["id"]
        r_rst = self.client.post(f"/api/v1/ai/keys/{k2_id}/reset-cooldown/")
        self.assertEqual(r_rst.status_code, 200)
        self.assertFalse(r_rst.data["is_in_cooldown"])
        self.assertEqual(AIProviderKey.objects.count(), 2)

    def test_universal_providers_bulk_add_equalize_and_strict_equal_distribution(self):
        from collections import Counter
        from django.core.cache import cache
        from apps.ai_assistant.key_pool import _extract_json, get_candidate_keys
        from apps.ai_assistant.models import AIProviderKey

        cache.clear()
        admin = User.objects.create_superuser(phone="+998900006666", password="adminpass", full_name="Super")
        self.client.force_authenticate(user=admin)

        # 1) Ko'plab aralash AI kalitlarni bitta so'rovda avto-aniqlash bilan ulash
        bulk_text = "\n".join([
            "Gemini A | AIzaSyEqualTestKey00001",
            "Groq B | gsk_EqualTestKey00002",
            "Claude C | sk-ant-EqualTestKey00003",
            "OpenRouter D | sk-or-EqualTestKey00004",
            "xAI E | xai-EqualTestKey00005",
            "Groq B | gsk_EqualTestKey00002",  # takroriy — o'tkazib yuboriladi
        ])
        r_bulk = self.client.post(
            "/api/v1/ai/keys/bulk-add/",
            {"provider": "AUTO", "keys_text": bulk_text, "priority": 1},
            format="json",
        )
        self.assertEqual(r_bulk.status_code, 200)
        self.assertEqual(r_bulk.data["created"], 5)
        self.assertEqual(r_bulk.data["skipped_duplicates"], 1)

        provs = {k["name"]: k["provider"] for k in r_bulk.data["keys"]}
        self.assertEqual(provs["Gemini A"], "GEMINI")
        self.assertEqual(provs["Groq B"], "GROQ")
        self.assertEqual(provs["Claude C"], "ANTHROPIC")
        self.assertEqual(provs["OpenRouter D"], "OPENROUTER")
        self.assertEqual(provs["xAI E"], "XAI")

        # 2) Custom AI (base_url majburiy) + placeholder model_name tozalanishi
        r_bad_custom = self.client.post(
            "/api/v1/ai/keys/",
            {"name": "Custom Bad", "provider": "CUSTOM", "api_key": "custom-key-12345"},
            format="json",
        )
        self.assertEqual(r_bad_custom.status_code, 400)

        r_custom = self.client.post(
            "/api/v1/ai/keys/",
            {
                "name": "Qwen Custom",
                "provider": "CUSTOM",
                "api_key": "custom-key-12345",
                "base_url": "https://api.deepinfra.com/v1/openai",
                "model_name": "Qwen/Qwen2.5-72B-Instruct",
                "priority": 3,
            },
            format="json",
        )
        self.assertEqual(r_custom.status_code, 201)

        # 3) Hammasini tenglashtirish (#1 priority) -> barcha 6 ta AI teng ulush oladi!
        r_eq = self.client.post("/api/v1/ai/keys/equalize/")
        self.assertEqual(r_eq.status_code, 200)
        self.assertEqual(r_eq.data["updated"], 6)

        # 4) 18 ta ketma-ket so'rov 6 ta AI kalit o'rtasida QAT'IY TENG (har biriga aniq 3 tadan!) taqsimlanadi
        counts = Counter()
        for _ in range(18):
            first = get_candidate_keys("json")[0]
            counts[first.name] += 1
        self.assertEqual(len(counts), 6)
        self.assertTrue(all(v == 3 for v in counts.values()), f"Teng emas: {counts}")

        # 5) _extract_json matn ichidagi JSONni ham toza ajratib oladi
        self.assertEqual(_extract_json('Mana natija: {"ok": true, "n": 2} rahmat!'), {"ok": True, "n": 2})
        self.assertEqual(AIProviderKey.objects.count(), 6)

    def test_ovozai_audio_priority_and_autodetect(self):
        from apps.ai_assistant.key_pool import detect_provider_from_key, get_candidate_keys
        from apps.ai_assistant.models import AIProviderKey

        self.assertEqual(detect_provider_from_key("ovz_TestSample123456"), "OVOZAI")
        AIProviderKey.objects.create(name="Gemini #1", provider="GEMINI", api_key="AIzaSyAudioFallback111", priority=1)
        AIProviderKey.objects.create(name="Groq #1", provider="GROQ", api_key="gsk_AudioFallback222", priority=1)
        AIProviderKey.objects.create(name="OvozAI #1", provider="OVOZAI", api_key="ovz_PrimaryUzbek333", priority=1)

        # Ovozli so'rovlarda OvozAI har doim 1-o'rinda, Groq va Gemini esa zaxira sifatida undan keyin turadi!
        audio_cands = get_candidate_keys("audio")
        self.assertEqual(audio_cands[0].provider, "OVOZAI")
        self.assertEqual(set(c.provider for c in audio_cands[1:3]), {"GEMINI", "GROQ"})

        # Matnli JSON so'rovlarida esa OvozAI qatnashmaydi (u faqat STT audio uchun!)
        json_cands = get_candidate_keys("json")
        self.assertFalse(any(c.provider == "OVOZAI" for c in json_cands))
