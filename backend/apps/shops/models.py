from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.db import models
from django.utils import timezone


class Plan(models.Model):
    name = models.CharField(max_length=100, unique=True)
    description = models.TextField(blank=True, default="")
    price_monthly = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    price_yearly = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    max_employees = models.PositiveIntegerField(default=5)
    monthly_sms_limit = models.PositiveIntegerField(default=500)
    ai_enabled = models.BooleanField(default=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["price_monthly"]

    def __str__(self):
        return self.name


class Shop(models.Model):
    SHOP_TYPE_CHOICES = [
        ("BAZA", "Qurilish / Santexnika / Mebel / Optom"),
        ("MARKET", "Oziq-ovqat / Minimarket"),
        ("DOKON", "Kiyim / Texnika / Universal"),
    ]

    name = models.CharField(max_length=150)
    shop_type = models.CharField(max_length=16, choices=SHOP_TYPE_CHOICES, default="BAZA", db_index=True)
    phone = models.CharField(max_length=20)
    address = models.CharField(max_length=255, blank=True, default="")
    currency = models.CharField(max_length=10, default="UZS")
    usd_rate = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("12900.00"))
    plan = models.ForeignKey(Plan, on_delete=models.SET_NULL, null=True, blank=True, related_name="shops")
    is_active = models.BooleanField(default=True, db_index=True)
    ai_enabled = models.BooleanField(default=True)
    subscription_expires_at = models.DateField(null=True, blank=True)
    sms_enabled = models.BooleanField(default=True)
    allow_negative_stock = models.BooleanField(default=False)
    receipt_footer = models.CharField(max_length=255, blank=True, default="Xaridingiz uchun rahmat!")
    sms_sender_name = models.CharField(max_length=32, blank=True, default="")
    sms_balance = models.IntegerField(default=500)
    work_start_time = models.TimeField(default="09:00:00")
    work_end_time = models.TimeField(default="18:00:00")
    sync_version = models.BigIntegerField(default=1)
    last_synced_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        # sync_version faqat F() orqali oshadi; eskirgan nusxa uni orqaga qaytarmasligi kerak
        if not self._state.adding and kwargs.get("update_fields") is None:
            kwargs["update_fields"] = [
                f.name for f in self._meta.concrete_fields if not f.primary_key and f.name != "sync_version"
            ]
        super().save(*args, **kwargs)

    @property
    def is_subscription_expired(self) -> bool:
        if not self.subscription_expires_at:
            return False
        grace = timedelta(days=settings.SUBSCRIPTION_GRACE_DAYS)
        return timezone.localdate() > self.subscription_expires_at + grace


class SubscriptionPayment(models.Model):
    BILLING_PERIOD_CHOICES = [
        ("MONTHLY", "Oylik"),
        ("YEARLY", "Yillik"),
    ]

    shop = models.ForeignKey(Shop, on_delete=models.CASCADE, related_name="subscription_payments")
    plan = models.ForeignKey(Plan, on_delete=models.SET_NULL, null=True, related_name="payments")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    billing_period = models.CharField(max_length=16, choices=BILLING_PERIOD_CHOICES, default="MONTHLY")
    paid_at = models.DateTimeField(default=timezone.now)
    valid_until = models.DateField()
    note = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        ordering = ["-paid_at"]

    def __str__(self):
        return f"{self.shop.name} - {self.amount} ({self.billing_period})"


class AppRelease(models.Model):
    version_name = models.CharField(max_length=32, unique=True)
    version_code = models.PositiveIntegerField(unique=True)
    changelog = models.TextField(blank=True, default="")
    apk_file = models.FileField(upload_to="apk_releases/", null=True, blank=True)
    download_url = models.URLField(blank=True, default="")
    force_update = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    published_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-version_code"]

    def __str__(self):
        return f"v{self.version_name} ({self.version_code})"
