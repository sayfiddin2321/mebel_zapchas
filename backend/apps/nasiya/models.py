from decimal import Decimal
from django.conf import settings
from django.db import models
from django.utils import timezone
from apps.common.models import TenantModel


class Debt(TenantModel):
    STATUS_CHOICES = [
        ("OPEN", "Ochiq"),
        ("PARTIAL", "Qisman to'langan"),
        ("PAID", "To'liq yopilgan"),
        ("OVERDUE", "Muddati o'tgan"),
        ("CANCELLED", "Bekor qilingan"),
    ]

    customer = models.ForeignKey("sales.Customer", on_delete=models.PROTECT, related_name="debts")
    sale = models.OneToOneField("sales.Sale", on_delete=models.SET_NULL, null=True, blank=True, related_name="debt")
    items_summary = models.TextField(blank=True, default="")
    total_amount = models.DecimalField(max_digits=14, decimal_places=2)
    initial_payment = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    remaining_amount = models.DecimalField(max_digits=14, decimal_places=2)
    returned_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    issued_date = models.DateField(default=timezone.localdate)
    due_date = models.DateField(db_index=True)
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default="OPEN", db_index=True)
    note = models.CharField(max_length=255, blank=True, default="")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["due_date", "-created_at"]

    def __str__(self):
        return f"Nasiya #{self.id} - {self.customer.full_name} ({self.remaining_amount})"

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        # Mijozning qarzi hisoblanadigan maydon: telefonlar yangisini olishi uchun versiyasini ko'taramiz
        self.customer.save(update_fields=[])

    @property
    def paid_total(self) -> Decimal:
        return self.total_amount - self.returned_amount - self.remaining_amount


class DebtPayment(TenantModel):
    debt = models.ForeignKey(Debt, on_delete=models.CASCADE, related_name="payments")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    payment_method = models.CharField(max_length=16, choices=[("CASH", "Naqd"), ("CARD", "Karta")], default="CASH")
    note = models.CharField(max_length=255, blank=True, default="")
    received_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)
    paid_at = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ["-paid_at"]


class ScheduledSMS(TenantModel):
    SMS_TYPE_CHOICES = [
        ("ON_CREATE", "Nasiya berilgan zahoti"),
        ("REMINDER_3D", "3 kun oldin eslatma"),
        ("REMINDER_2D", "2 kun oldin eslatma"),
        ("REMINDER_1D", "1 kun oldin eslatma"),
        ("REMINDER_0D", "Qaytarish kuni eslatma"),
        ("PARTIAL_PAYMENT", "Qisman to'lov qabul qilindi"),
        ("PAID_OFF", "Nasiya to'liq yopildi"),
    ]
    STATUS_CHOICES = [
        ("PENDING", "Kutilmoqda"),
        ("SENDING", "Yuborilmoqda"),
        ("SENT", "Yuborildi"),
        ("FAILED", "Xatolik"),
        ("CANCELLED", "Bekor qilingan"),
    ]

    debt = models.ForeignKey(Debt, on_delete=models.CASCADE, related_name="scheduled_sms")
    payment = models.ForeignKey(
        DebtPayment, on_delete=models.SET_NULL, null=True, blank=True, related_name="sms_notifications"
    )
    sms_type = models.CharField(max_length=20, choices=SMS_TYPE_CHOICES)
    phone = models.CharField(max_length=20)
    message = models.TextField(blank=True, default="")
    scheduled_for = models.DateTimeField(db_index=True)
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default="PENDING", db_index=True)
    retry_count = models.PositiveSmallIntegerField(default=0)
    max_retries = models.PositiveSmallIntegerField(default=3)
    provider_name = models.CharField(max_length=32, blank=True, default="")
    provider_message_id = models.CharField(max_length=128, blank=True, default="")
    last_error = models.TextField(blank=True, default="")
    sent_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["scheduled_for"]
        constraints = [
            models.UniqueConstraint(
                fields=["debt", "sms_type"],
                condition=models.Q(payment__isnull=True),
                name="uniq_scheduled_sms_per_debt_type",
            ),
            models.UniqueConstraint(
                fields=["payment", "sms_type"],
                condition=models.Q(payment__isnull=False),
                name="uniq_payment_sms_per_payment",
            ),
        ]

    def __str__(self):
        return f"SMS [{self.sms_type}] -> {self.phone} ({self.status})"
