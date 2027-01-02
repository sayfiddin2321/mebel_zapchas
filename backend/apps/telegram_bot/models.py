import secrets

from django.db import models
from apps.shops.models import Shop


def _gen_token() -> str:
    return secrets.token_urlsafe(18)


class TelegramBotSettings(models.Model):
    """Super Admin tomonidan sozlanadigan yagona SavdoPOS Telegram Boti."""

    bot_token = models.CharField(max_length=255, blank=True, default="")
    bot_username = models.CharField(max_length=120, blank=True, default="")
    admin_chat_ids = models.CharField(
        max_length=300,
        blank=True,
        default="",
        help_text="Super Admin Telegram Chat ID(lari), vergul bilan",
    )
    admin_link_secret = models.CharField(max_length=64, default=_gen_token)
    webhook_secret = models.CharField(max_length=64, default=_gen_token)
    is_enabled = models.BooleanField(default=True)
    admin_morning_hour = models.PositiveSmallIntegerField(default=9, help_text="Ertalabki xulosa soati (0-23)")
    send_daily_backup = models.BooleanField(default=True)
    last_admin_summary_date = models.DateField(null=True, blank=True)
    last_backup_date = models.DateField(null=True, blank=True)
    last_update_id = models.BigIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Telegram bot sozlamasi"

    @classmethod
    def get_solo(cls) -> "TelegramBotSettings":
        obj, _ = cls.objects.get_or_create(pk=1)
        changed = []
        if not obj.admin_link_secret:
            obj.admin_link_secret = _gen_token()
            changed.append("admin_link_secret")
        if not obj.webhook_secret:
            obj.webhook_secret = _gen_token()
            changed.append("webhook_secret")
        if changed:
            obj.save(update_fields=changed)
        return obj

    def masked_token(self) -> str:
        t = (self.bot_token or "").strip()
        if len(t) <= 12:
            return "*" * len(t) if t else ""
        return f"{t[:8]}...{t[-5:]}"

    def parsed_admin_chats(self) -> list[str]:
        return [c.strip() for c in (self.admin_chat_ids or "").split(",") if c.strip()]


class ShopTelegramSettings(models.Model):
    """Har bir do'kon egasining «Cho'ntak Nazoratchi» Telegram sozlamalari."""

    shop = models.OneToOneField(Shop, on_delete=models.CASCADE, related_name="telegram_settings")
    chat_id = models.CharField(
        max_length=200,
        blank=True,
        default="",
        db_index=True,
        help_text="Do'kon egasi Telegram Chat ID (bir nechta bo'lsa vergul bilan)",
    )
    link_token = models.CharField(max_length=64, unique=True, default=_gen_token)
    is_enabled = models.BooleanField(default=True)
    daily_report_enabled = models.BooleanField(default=True)
    daily_report_hour = models.PositiveSmallIntegerField(default=22, help_text="Kechki hisobot soati (0-23)")
    alert_returns = models.BooleanField(default=True)
    alert_discounts = models.BooleanField(default=True)
    discount_threshold_pct = models.PositiveSmallIntegerField(default=5)
    alert_cash_out = models.BooleanField(default=True)
    alert_write_off = models.BooleanField(default=True)
    alert_low_stock = models.BooleanField(default=True)
    allow_ai_chat = models.BooleanField(default=True)
    last_daily_report_date = models.DateField(null=True, blank=True)
    last_expiry_alert_date = models.DateField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    @classmethod
    def for_shop(cls, shop: Shop) -> "ShopTelegramSettings":
        obj, _ = cls.objects.get_or_create(shop=shop)
        return obj

    def parsed_chat_ids(self) -> list[str]:
        return [c.strip() for c in (self.chat_id or "").split(",") if c.strip()]
