import secrets

from rest_framework import permissions, serializers
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.permissions import IsActiveShopMember, IsSuperAdmin
from apps.telegram_bot.client import (
    get_effective_admin_chats,
    get_effective_bot_token,
    get_me,
    send_document,
    send_message,
)
from apps.telegram_bot.handlers import ADMIN_KEYBOARD, SHOP_KEYBOARD, handle_update, run_scheduled_tasks
from apps.telegram_bot.models import ShopTelegramSettings, TelegramBotSettings
from apps.telegram_bot.reports import (
    build_admin_morning_summary,
    build_database_backup_bytes,
    build_shop_daily_report,
)


class AdminTelegramConfigSerializer(serializers.ModelSerializer):
    masked_token = serializers.SerializerMethodField()
    has_token = serializers.SerializerMethodField()
    admin_link_url = serializers.SerializerMethodField()
    linked_shops_count = serializers.SerializerMethodField()
    bot_token = serializers.CharField(write_only=True, required=False, allow_blank=True, max_length=255)

    class Meta:
        model = TelegramBotSettings
        fields = [
            "bot_token",
            "masked_token",
            "has_token",
            "bot_username",
            "admin_chat_ids",
            "admin_link_url",
            "is_enabled",
            "admin_morning_hour",
            "send_daily_backup",
            "linked_shops_count",
            "last_admin_summary_date",
            "last_backup_date",
            "updated_at",
        ]
        read_only_fields = ["bot_username", "last_admin_summary_date", "last_backup_date", "updated_at"]

    def get_masked_token(self, obj):
        if obj.bot_token:
            return obj.masked_token()
        eff = get_effective_bot_token(obj)
        return f"{eff[:8]}...{eff[-5:]} (.env)" if len(eff) > 12 else ""

    def get_has_token(self, obj):
        return bool(get_effective_bot_token(obj))

    def get_admin_link_url(self, obj):
        if not obj.bot_username:
            return ""
        return f"https://t.me/{obj.bot_username}?start=admin_{obj.admin_link_secret}"

    def get_linked_shops_count(self, obj):
        return ShopTelegramSettings.objects.exclude(chat_id="").filter(is_enabled=True).count()

    def update(self, instance, validated_data):
        raw_token = validated_data.pop("bot_token", None)
        if raw_token is not None and raw_token.strip():
            instance.bot_token = raw_token.strip()
            try:
                me = get_me(instance.bot_token)
                instance.bot_username = (me.get("username") or "").lstrip("@")
            except Exception:
                pass
        return super().update(instance, validated_data)


class AdminTelegramConfigView(APIView):
    permission_classes = [IsSuperAdmin]

    def get(self, request):
        cfg = TelegramBotSettings.get_solo()
        return Response(AdminTelegramConfigSerializer(cfg).data)

    def patch(self, request):
        cfg = TelegramBotSettings.get_solo()
        ser = AdminTelegramConfigSerializer(cfg, data=request.data, partial=True)
        ser.is_valid(raise_exception=True)
        ser.save()
        return Response(ser.data)


class AdminTelegramTestView(APIView):
    permission_classes = [IsSuperAdmin]

    def post(self, request):
        cfg = TelegramBotSettings.get_solo()
        tok = get_effective_bot_token(cfg)
        if not tok:
            return Response({"ok": False, "message": "Avval BotFather tokenini kiriting."}, status=400)
        try:
            me = get_me(tok)
            username = (me.get("username") or "").lstrip("@")
            if username and cfg.bot_username != username:
                cfg.bot_username = username
                cfg.save(update_fields=["bot_username", "updated_at"])
            chats = get_effective_admin_chats(cfg)
            sent = 0
            for cid in chats:
                send_message(
                    cid,
                    "✅ <b>SavdoPOS Telegram Boti muvaffaqiyatli ulandi va ishlayapti!</b>",
                    reply_markup=ADMIN_KEYBOARD,
                    token=tok,
                )
                sent += 1
            return Response({
                "ok": True,
                "bot_username": username,
                "sent_to": sent,
                "message": (
                    f"Bot @{username} ishlayapti! {sent} ta admin chatiga test xabar yuborildi."
                    if sent
                    else f"Bot @{username} tasdiqlandi! Endi pastdagi ulash tugmasi orqali o'z Telegramingizni ulang."
                ),
                "config": AdminTelegramConfigSerializer(cfg).data,
            })
        except Exception as exc:
            return Response({"ok": False, "message": str(exc)}, status=400)


class AdminTelegramSendSummaryView(APIView):
    permission_classes = [IsSuperAdmin]

    def post(self, request):
        cfg = TelegramBotSettings.get_solo()
        tok = get_effective_bot_token(cfg)
        chats = get_effective_admin_chats(cfg)
        if not tok or not chats:
            return Response({"detail": "Bot tokeni va Admin Chat ID kiritilishi kerak."}, status=400)
        text = build_admin_morning_summary()
        for cid in chats:
            send_message(cid, text, reply_markup=ADMIN_KEYBOARD, token=tok)
        return Response({"ok": True, "message": "Super Admin xulosasi Telegramga yuborildi!"})


class AdminTelegramSendBackupView(APIView):
    permission_classes = [IsSuperAdmin]

    def post(self, request):
        cfg = TelegramBotSettings.get_solo()
        tok = get_effective_bot_token(cfg)
        chats = get_effective_admin_chats(cfg)
        if not tok or not chats:
            return Response({"detail": "Bot tokeni va Admin Chat ID kiritilishi kerak."}, status=400)
        fname, raw = build_database_backup_bytes()
        for cid in chats:
            send_document(cid, fname, raw, caption="💾 <b>SavdoPOS Baza Zaxirasi</b>", token=tok)
        return Response({"ok": True, "filename": fname, "size_kb": round(len(raw) / 1024, 1), "message": f"{fname} Telegramga yuborildi!"})


class AdminTelegramRunScheduledView(APIView):
    permission_classes = [IsSuperAdmin]

    def post(self, request):
        stats = run_scheduled_tasks(
            force_shop_reports=bool(request.data.get("force_shop_reports")),
            force_admin=bool(request.data.get("force_admin")),
        )
        return Response({"ok": True, "stats": stats})


class ShopTelegramSerializer(serializers.ModelSerializer):
    bot_configured = serializers.SerializerMethodField()
    bot_username = serializers.SerializerMethodField()
    link_url = serializers.SerializerMethodField()
    is_linked = serializers.SerializerMethodField()

    class Meta:
        model = ShopTelegramSettings
        fields = [
            "chat_id",
            "is_linked",
            "bot_configured",
            "bot_username",
            "link_url",
            "is_enabled",
            "daily_report_enabled",
            "daily_report_hour",
            "alert_returns",
            "alert_discounts",
            "discount_threshold_pct",
            "alert_cash_out",
            "alert_write_off",
            "alert_low_stock",
            "allow_ai_chat",
            "last_daily_report_date",
        ]
        read_only_fields = ["last_daily_report_date"]

    def _bot_cfg(self):
        if not hasattr(self, "_cached_bot_cfg"):
            self._cached_bot_cfg = TelegramBotSettings.get_solo()
        return self._cached_bot_cfg

    def get_bot_configured(self, obj):
        return bool(get_effective_bot_token(self._bot_cfg()))

    def get_bot_username(self, obj):
        return self._bot_cfg().bot_username

    def get_link_url(self, obj):
        uname = self._bot_cfg().bot_username
        if not uname:
            return ""
        return f"https://t.me/{uname}?start=shop_{obj.link_token}"

    def get_is_linked(self, obj):
        return bool(obj.parsed_chat_ids())


class ShopTelegramSettingsView(APIView):
    permission_classes = [IsActiveShopMember]

    def _require_owner(self, request):
        if request.user.role not in ("SHOP_OWNER", "SUPER_ADMIN"):
            return Response({"detail": "Faqat do'kon egasi Telegram nazoratchini sozlay oladi."}, status=403)
        if not request.user.shop:
            return Response({"detail": "Do'kon topilmadi."}, status=400)
        return None

    def get(self, request):
        err = self._require_owner(request)
        if err:
            return err
        obj = ShopTelegramSettings.for_shop(request.user.shop)
        return Response(ShopTelegramSerializer(obj).data)

    def patch(self, request):
        err = self._require_owner(request)
        if err:
            return err
        obj = ShopTelegramSettings.for_shop(request.user.shop)
        ser = ShopTelegramSerializer(obj, data=request.data, partial=True)
        ser.is_valid(raise_exception=True)
        ser.save()
        return Response(ser.data)


class ShopTelegramTestView(APIView):
    permission_classes = [IsActiveShopMember]

    def post(self, request):
        if request.user.role not in ("SHOP_OWNER", "SUPER_ADMIN") or not request.user.shop:
            return Response({"detail": "Ruxsat yo'q."}, status=403)
        obj = ShopTelegramSettings.for_shop(request.user.shop)
        chats = obj.parsed_chat_ids()
        if not chats:
            return Response({"detail": "Avval Telegramingizni botga ulang yoki Chat ID kiriting."}, status=400)
        tok = get_effective_bot_token()
        if not tok:
            return Response({"detail": "Serverda Telegram bot hali sozlanmagan (Super Admin orqali yoqiladi)."}, status=400)
        report = build_shop_daily_report(request.user.shop)
        for cid in chats:
            send_message(cid, report, reply_markup=SHOP_KEYBOARD, token=tok)
        return Response({"ok": True, "message": "Bugungi hisobot Telegramingizga yuborildi!"})


class ShopTelegramUnlinkView(APIView):
    permission_classes = [IsActiveShopMember]

    def post(self, request):
        if request.user.role not in ("SHOP_OWNER", "SUPER_ADMIN") or not request.user.shop:
            return Response({"detail": "Ruxsat yo'q."}, status=403)
        obj = ShopTelegramSettings.for_shop(request.user.shop)
        obj.chat_id = ""
        obj.link_token = secrets.token_urlsafe(18)
        obj.save(update_fields=["chat_id", "link_token", "updated_at"])
        return Response(ShopTelegramSerializer(obj).data)


class TelegramWebhookView(APIView):
    """Production HTTPS webhook nuqtasi (polling o'rniga ham ishlaydi)."""

    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    def post(self, request, secret: str):
        cfg = TelegramBotSettings.get_solo()
        if secret != cfg.webhook_secret:
            return Response({"detail": "Forbidden"}, status=403)
        try:
            handle_update(request.data)
        except Exception:
            pass
        return Response({"ok": True})
