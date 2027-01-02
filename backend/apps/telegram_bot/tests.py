import gzip
from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.ai_assistant.models import AIProviderKey
from apps.inventory.models import Product, Unit
from apps.inventory.services import write_off
from apps.sales.models import Customer
from apps.sales.services import create_expense, create_manual_cash, create_return, create_sale
from apps.shops.models import Plan, Shop
from apps.telegram_bot.alerts import (
    notify_cash_out_alert,
    notify_return_alert,
    notify_sale_alerts,
    notify_write_off_alert,
)
from apps.telegram_bot.handlers import handle_update, run_scheduled_tasks
from apps.telegram_bot.models import ShopTelegramSettings, TelegramBotSettings
from apps.telegram_bot.reports import (
    build_admin_morning_summary,
    build_database_backup_bytes,
    build_shop_daily_report,
    build_shop_debtors_report,
    build_shop_low_stock_report,
)


class TelegramBotWatchdogAndAdminTests(TestCase):
    def setUp(self):
        cache.clear()
        self.plan = Plan.objects.create(name="Pro", price_monthly=250000, ai_enabled=True)
        self.shop = Shop.objects.create(
            name="Baraka Market",
            shop_type="MARKET",
            phone="+998901112233",
            plan=self.plan,
            ai_enabled=True,
            subscription_expires_at=timezone.localdate() + timedelta(days=2),
        )
        self.owner = User.objects.create_user(
            phone="+998901112233", password="pass1234", full_name="Akmal", role="SHOP_OWNER", shop=self.shop
        )
        self.cashier = User.objects.create_user(
            phone="+998901112244",
            password="pass1234",
            full_name="Sardor",
            role="EMPLOYEE",
            shop=self.shop,
            can_sell=True,
            can_give_discount=True,
            can_manage_expenses=True,
            can_manage_products=True,
        )
        self.admin = User.objects.create_superuser(phone="+998900009999", password="adminpass", full_name="Super")
        self.dona = Unit.objects.create(shop=self.shop, name="Dona", short_name="dona", is_default=True)
        self.prod = Product.objects.create(
            shop=self.shop,
            name="Pepsi 1.5L",
            barcode="4780011223344",
            base_unit=self.dona,
            cost_price=Decimal("9000"),
            sell_price=Decimal("12000"),
            stock_qty=Decimal("6"),
            min_stock=Decimal("5"),
            expiry_date=timezone.localdate() + timedelta(days=2),
        )
        self.customer = Customer.objects.create(shop=self.shop, full_name="Ali", phone="+998931112233")
        self.bot_cfg = TelegramBotSettings.get_solo()
        self.bot_cfg.bot_token = "123456:TEST_TOKEN_SECRET"
        self.bot_cfg.bot_username = "SavdoPOSBot"
        self.bot_cfg.save()
        self.shop_tg = ShopTelegramSettings.for_shop(self.shop)
        self.client = APIClient()

    @patch("apps.telegram_bot.handlers.send_message")
    def test_deep_link_shop_and_admin_and_commands(self, mock_send):
        # 1) Do'kon egasi 1-bosishda ulanadi
        out = handle_update(
            {"message": {"chat": {"id": 555001}, "text": f"/start shop_{self.shop_tg.link_token}"}},
            token="123456:TEST_TOKEN_SECRET",
        )
        self.assertIn("muvaffaqiyatli ulandi", out)
        self.shop_tg.refresh_from_db()
        self.assertIn("555001", self.shop_tg.parsed_chat_ids())

        # 2) Super Admin 1-bosishda ulanadi
        out_adm = handle_update(
            {"message": {"chat": {"id": 999001}, "text": f"/start admin_{self.bot_cfg.admin_link_secret}"}},
            token="123456:TEST_TOKEN_SECRET",
        )
        self.assertIn("Super Admin", out_adm)
        self.bot_cfg.refresh_from_db()
        self.assertIn("999001", self.bot_cfg.parsed_admin_chats())

        # 3) Do'kon buyruqlari (/bugun, /kam, /qarz)
        r_bugun = handle_update({"message": {"chat": {"id": 555001}, "text": "📊 Bugungi hisobot"}}, token="t")
        self.assertIn("Kunlik hisobot", r_bugun)
        self.assertIn("SOF FOYDA", r_bugun)

        r_kam = handle_update({"message": {"chat": {"id": 555001}, "text": "📦 Kam qolganlar"}}, token="t")
        self.assertIn("Pepsi 1.5L", r_kam)
        self.assertIn("Yaroqlilik muddati", r_kam)

        # 4) Super Admin xulosasi (3 kunda tugaydigan do'kon + AI holati)
        AIProviderKey.objects.create(name="Groq #1", provider="GROQ", api_key="gsk_1234567890", is_active=True)
        r_adm = handle_update({"message": {"chat": {"id": 999001}, "text": "🏢 Biznes xulosa"}}, token="t")
        self.assertIn("Baraka Market", r_adm)
        self.assertIn("3 kunda tugaydigan", r_adm)
        self.assertIn("AI kalitlar havzasi", r_adm)
        self.assertGreaterEqual(mock_send.call_count, 5)

    @patch("apps.telegram_bot.alerts.send_async")
    def test_realtime_staff_watchdog_alerts(self, mock_async):
        self.shop_tg.chat_id = "777001"
        self.shop_tg.save()

        # 1) Katta chegirma (10% >= 5%) + qoldiq minimaldan (6 - 2 = 4 <= 5) tushishi -> 2 ta signal
        sale = create_sale(
            shop=self.shop,
            user=self.cashier,
            items=[{"product": self.prod, "unit": self.dona, "quantity": Decimal("2"), "unit_price": Decimal("12000")}],
            discount_amount=Decimal("2400"),
            payment_type="CASH",
            paid_amount=Decimal("21600"),
        )
        notify_sale_alerts(sale)
        sent_texts = [call.args[1] for call in mock_async.call_args_list]
        self.assertTrue(any("Katta chegirma" in t for t in sent_texts))
        self.assertTrue(any("Tovar tugab qolyapti" in t for t in sent_texts))

        # 2) Vozvrat (chek qaytarish) signali
        mock_async.reset_mock()
        ret = create_return(sale=sale, user=self.cashier, reason="Mijoz qaytardi")
        notify_return_alert(ret)
        self.assertTrue(any("VOZVRAT" in call.args[1] for call in mock_async.call_args_list))

        # 3) Xarajat va kassadan pul olish signali
        mock_async.reset_mock()
        exp = create_expense(shop=self.shop, user=self.cashier, category="FOOD", amount=Decimal("35000"), note="Tushlik")
        notify_cash_out_alert(exp.shop, exp.created_by, exp.amount, exp.payment_method, exp.note, kind="Xarajat")
        tx = create_manual_cash(shop=self.shop, user=self.cashier, direction="OUT", amount=Decimal("50000"), note="Avans")
        notify_cash_out_alert(tx.shop, self.cashier, tx.amount, tx.payment_method, tx.note, kind="Kassadan pul olish")
        self.assertEqual(mock_async.call_count, 2)

        # 4) Ombordan hisobdan chiqarish signali
        mock_async.reset_mock()
        mv = write_off(product=self.prod, user=self.cashier, quantity=Decimal("1"), note="Singan")
        notify_write_off_alert(mv)
        self.assertTrue(any("hisobdan chiqarildi" in call.args[1] for call in mock_async.call_args_list))

    @patch("apps.telegram_bot.handlers.send_message")
    @patch("apps.telegram_bot.handlers.download_file", return_value=(b"ogg-bytes", "audio/ogg"))
    @patch("apps.telegram_bot.handlers.answer_report_question")
    def test_telegram_ai_text_and_voice_chat(self, mock_ai, mock_dl, mock_send):
        self.shop_tg.chat_id = "888001"
        self.shop_tg.save()
        mock_ai.return_value = {"question": "Bugun qancha foyda?", "answer": "Bugun sof foyda 120 000 so'm.", "highlights": ["Savdo: 500 000 so'm"]}

        # Ovozli savol (golos)
        out = handle_update(
            {"message": {"chat": {"id": 888001}, "voice": {"file_id": "voice_abc"}}},
            token="t",
        )
        self.assertIn("Bugun sof foyda 120 000 so'm", out)
        mock_dl.assert_called_once()
        mock_ai.assert_called_once()

    @patch("apps.telegram_bot.handlers.send_document")
    @patch("apps.telegram_bot.handlers.send_message")
    def test_scheduled_tasks_and_backup_generation(self, mock_msg, mock_doc):
        self.shop_tg.chat_id = "555002"
        self.shop_tg.save()
        self.bot_cfg.admin_chat_ids = "999002"
        self.bot_cfg.save()

        stats = run_scheduled_tasks(force_shop_reports=True, force_admin=True)
        self.assertEqual(stats["shop_reports_sent"], 1)
        self.assertEqual(stats["admin_summary_sent"], 1)
        self.assertEqual(stats["backup_sent"], 1)
        self.assertGreaterEqual(mock_msg.call_count, 2)
        mock_doc.assert_called_once()

        # Backup fayli haqiqiy gzip arxiv ekanini tekshiramiz
        fname, raw = build_database_backup_bytes()
        self.assertTrue(fname.endswith(".gz"))
        decompressed = gzip.decompress(raw)
        self.assertGreater(len(decompressed), 10)

    def test_api_permissions_and_settings_crud(self):
        # Xodim do'kon telegram sozlamalariga kira olmaydi
        self.client.force_authenticate(user=self.cashier)
        self.assertEqual(self.client.get("/api/v1/telegram/shop-settings/").status_code, 403)
        self.assertEqual(self.client.get("/api/v1/telegram/admin-config/").status_code, 403)

        # Do'kon egasi o'z sozlamasini oladi va o'zgartiradi, lekin admin-configga kira olmaydi
        self.client.force_authenticate(user=self.owner)
        self.assertEqual(self.client.get("/api/v1/telegram/admin-config/").status_code, 403)
        r_shop = self.client.get("/api/v1/telegram/shop-settings/")
        self.assertEqual(r_shop.status_code, 200)
        self.assertIn("https://t.me/SavdoPOSBot?start=shop_", r_shop.data["link_url"])
        r_patch = self.client.patch("/api/v1/telegram/shop-settings/", {"daily_report_hour": 21, "discount_threshold_pct": 10}, format="json")
        self.assertEqual(r_patch.status_code, 200)
        self.assertEqual(r_patch.data["daily_report_hour"], 21)

        # Super Admin admin-config ni boshqaradi (token hech qachon ochiq qaytmaydi)
        self.client.force_authenticate(user=self.admin)
        r_adm = self.client.get("/api/v1/telegram/admin-config/")
        self.assertEqual(r_adm.status_code, 200)
        self.assertNotIn("bot_token", r_adm.data)
        self.assertTrue(r_adm.data["has_token"])
        self.assertIn("https://t.me/SavdoPOSBot?start=admin_", r_adm.data["admin_link_url"])


class TelegramDeliveryTests(TestCase):
    """Bitta chat ishlamasa ham hisobot kuniga bir marta borsin va token hech qayerga chiqmasin."""

    def test_blocked_chat_does_not_repeat_report(self):
        from apps.telegram_bot import handlers
        from apps.telegram_bot.models import ShopTelegramSettings, TelegramBotSettings

        cfg = TelegramBotSettings.get_solo()
        cfg.bot_token = "1:test"
        cfg.save()
        shop = Shop.objects.create(name="D", phone="+998901112233")
        sc = ShopTelegramSettings.for_shop(shop)
        sc.chat_id, sc.daily_report_hour = "111, 222", 0
        sc.save()
        got = []

        def send(cid, text, **kw):
            if cid == "222":
                raise RuntimeError("blocked by the user")
            got.append(cid)

        with patch.object(handlers, "send_message", side_effect=send):
            handlers.run_scheduled_tasks()
            handlers.run_scheduled_tasks()
        self.assertEqual(got, ["111"])

    def test_network_error_hides_bot_token(self):
        import requests

        from apps.telegram_bot import client

        err = requests.ConnectionError("https://api.telegram.org/bot1:SECRET/getFile")
        with patch.object(client.requests, "post", side_effect=err), self.assertRaises(RuntimeError) as cm:
            client.tg_call("getFile", token="1:SECRET")
        self.assertNotIn("SECRET", str(cm.exception))
