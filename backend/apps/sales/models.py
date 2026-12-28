from decimal import Decimal
from django.conf import settings
from django.db import models
from django.utils import timezone
from apps.common.models import TenantModel


class Customer(TenantModel):
    full_name = models.CharField(max_length=150, db_index=True)
    phone = models.CharField(max_length=20, db_index=True)
    address = models.CharField(max_length=255, blank=True, default="")
    note = models.TextField(blank=True, default="")
    price_type = models.CharField(
        max_length=16, choices=[("RETAIL", "Chakana"), ("WHOLESALE", "Ulgurji")], default="RETAIL"
    )
    credit_limit = models.DecimalField(max_digits=14, decimal_places=2, default=0, help_text="0 = cheklanmagan")

    class Meta:
        ordering = ["full_name"]

    def __str__(self):
        return f"{self.full_name} ({self.phone})"


class Sale(TenantModel):
    PAYMENT_TYPE_CHOICES = [
        ("CASH", "Naqd"),
        ("CARD", "Karta / O'tkazma"),
        ("SPLIT", "Naqd + Karta"),
        ("NASIYA", "Nasiya"),
        ("MIXED", "Qisman to'lov + Nasiya"),
    ]

    customer = models.ForeignKey(Customer, on_delete=models.SET_NULL, null=True, blank=True, related_name="sales")
    payment_type = models.CharField(max_length=16, choices=PAYMENT_TYPE_CHOICES, default="CASH")
    total_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    discount_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    paid_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    paid_cash = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    paid_card = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    debt_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    total_cost = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    returned_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    is_returned = models.BooleanField(default=False)
    returned_at = models.DateTimeField(null=True, blank=True)
    return_reason = models.CharField(max_length=255, blank=True, default="")
    note = models.CharField(max_length=255, blank=True, default="")
    sold_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="sales")
    sold_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        ordering = ["-sold_at", "-id"]

    @property
    def profit(self) -> Decimal:
        return (self.total_amount - self.discount_amount) - self.total_cost


class SaleItem(TenantModel):
    sale = models.ForeignKey(Sale, on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey("inventory.Product", on_delete=models.PROTECT, related_name="sale_items")
    unit = models.ForeignKey("inventory.Unit", on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    returned_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    base_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    unit_price = models.DecimalField(max_digits=14, decimal_places=2)
    cost_price_snapshot = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    subtotal = models.DecimalField(max_digits=14, decimal_places=2)


class SaleReturn(TenantModel):
    sale = models.ForeignKey(Sale, on_delete=models.CASCADE, related_name="returns")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    cost_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    debt_reduced = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    refund_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    refund_method = models.CharField(max_length=16, choices=[("CASH", "Naqd"), ("CARD", "Karta")], default="CASH")
    reason = models.CharField(max_length=255, blank=True, default="")
    occurred_at = models.DateTimeField(default=timezone.now, db_index=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["-occurred_at"]


class SaleReturnItem(TenantModel):
    sale_return = models.ForeignKey(SaleReturn, on_delete=models.CASCADE, related_name="items")
    sale_item = models.ForeignKey(SaleItem, on_delete=models.CASCADE, related_name="return_items")
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    amount = models.DecimalField(max_digits=14, decimal_places=2)


class CashShift(TenantModel):
    """Kassir smenasi: kutilgan naqd pul bilan sanalgan pul farqini ko'rsatadi."""

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="cash_shifts")
    opened_at = models.DateTimeField(default=timezone.now)
    opening_cash = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    closed_at = models.DateTimeField(null=True, blank=True)
    expected_cash = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    counted_cash = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    difference = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    note = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        ordering = ["-opened_at"]


class Expense(TenantModel):
    CATEGORY_CHOICES = [
        ("RENT", "Ijara"),
        ("TRANSPORT", "Transport / Yetkazish"),
        ("UTILITIES", "Kommunal"),
        ("FOOD", "Tushlik / Ovqat"),
        ("SALARY", "Ish haqi"),
        ("OTHER", "Boshqa xarajat"),
    ]

    category = models.CharField(max_length=24, choices=CATEGORY_CHOICES, default="OTHER")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    payment_method = models.CharField(max_length=16, choices=[("CASH", "Naqd"), ("CARD", "Karta")], default="CASH")
    note = models.CharField(max_length=255, blank=True, default="")
    occurred_at = models.DateTimeField(default=timezone.now, db_index=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]


class CashboxTransaction(TenantModel):
    DIRECTION_CHOICES = [
        ("IN", "Kirim"),
        ("OUT", "Chiqim"),
    ]
    SOURCE_CHOICES = [
        ("SALE", "Savdo"),
        ("DEBT_PAYMENT", "Nasiya to'lovi"),
        ("EXPENSE", "Xarajat"),
        ("RETURN", "Tovar qaytarish"),
        ("SALARY", "Oylik / Avans"),
        ("SUPPLIER", "Ta'minotchiga to'lov"),
        ("MANUAL", "Qo'lda kiritilgan"),
    ]

    direction = models.CharField(max_length=8, choices=DIRECTION_CHOICES)
    source = models.CharField(max_length=20, choices=SOURCE_CHOICES)
    payment_method = models.CharField(max_length=16, choices=[("CASH", "Naqd"), ("CARD", "Karta")], default="CASH")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    reference_id = models.CharField(max_length=64, blank=True, default="")
    note = models.CharField(max_length=255, blank=True, default="")
    occurred_at = models.DateTimeField(default=timezone.now, db_index=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]


class Quote(TenantModel):
    """Mebel ustalari uchun Smeta / Zakaz (ixtiyoriy ombor broni bilan)."""

    STATUS_CHOICES = [
        ("OPEN", "Ochiq smeta"),
        ("RESERVED", "Bron qilingan"),
        ("CONVERTED", "Savdoga aylantirilgan"),
        ("CANCELLED", "Bekor qilingan"),
    ]

    customer = models.ForeignKey(Customer, on_delete=models.SET_NULL, null=True, blank=True, related_name="quotes")
    customer_name = models.CharField(max_length=150, blank=True, default="")
    customer_phone = models.CharField(max_length=20, blank=True, default="")
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default="OPEN", db_index=True)
    is_reserved = models.BooleanField(default=False)
    valid_until = models.DateField(null=True, blank=True)
    total_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    discount_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    note = models.CharField(max_length=255, blank=True, default="")
    converted_sale = models.OneToOneField(Sale, on_delete=models.SET_NULL, null=True, blank=True, related_name="source_quote")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="quotes")

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"Smeta #{self.id} - {self.customer_name or 'Mijoz'} ({self.status})"


class QuoteItem(TenantModel):
    quote = models.ForeignKey(Quote, on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey("inventory.Product", on_delete=models.PROTECT, related_name="quote_items")
    unit = models.ForeignKey("inventory.Unit", on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    base_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    unit_price = models.DecimalField(max_digits=14, decimal_places=2)
    subtotal = models.DecimalField(max_digits=14, decimal_places=2)
