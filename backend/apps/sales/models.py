from decimal import Decimal
from django.conf import settings
from django.db import models
from apps.common.models import TenantModel


class Customer(TenantModel):
    full_name = models.CharField(max_length=150, db_index=True)
    phone = models.CharField(max_length=20, db_index=True)
    address = models.CharField(max_length=255, blank=True, default="")
    note = models.TextField(blank=True, default="")

    class Meta:
        ordering = ["full_name"]

    def __str__(self):
        return f"{self.full_name} ({self.phone})"


class Sale(TenantModel):
    PAYMENT_TYPE_CHOICES = [
        ("CASH", "Naqd"),
        ("CARD", "Karta / O'tkazma"),
        ("NASIYA", "Nasiya"),
        ("MIXED", "Qisman to'lov + Nasiya"),
    ]

    customer = models.ForeignKey(Customer, on_delete=models.SET_NULL, null=True, blank=True, related_name="sales")
    payment_type = models.CharField(max_length=16, choices=PAYMENT_TYPE_CHOICES, default="CASH")
    total_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    discount_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    paid_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    debt_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    total_cost = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    is_returned = models.BooleanField(default=False)
    returned_at = models.DateTimeField(null=True, blank=True)
    return_reason = models.CharField(max_length=255, blank=True, default="")
    note = models.CharField(max_length=255, blank=True, default="")
    sold_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="sales")
    sold_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]

    @property
    def profit(self) -> Decimal:
        return (self.total_amount - self.discount_amount) - self.total_cost


class SaleItem(TenantModel):
    sale = models.ForeignKey(Sale, on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey("inventory.Product", on_delete=models.PROTECT, related_name="sale_items")
    unit = models.ForeignKey("inventory.Unit", on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    base_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    unit_price = models.DecimalField(max_digits=14, decimal_places=2)
    cost_price_snapshot = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    subtotal = models.DecimalField(max_digits=14, decimal_places=2)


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
        ("MANUAL", "Qo'lda kiritilgan"),
    ]

    direction = models.CharField(max_length=8, choices=DIRECTION_CHOICES)
    source = models.CharField(max_length=20, choices=SOURCE_CHOICES)
    payment_method = models.CharField(max_length=16, choices=[("CASH", "Naqd"), ("CARD", "Karta")], default="CASH")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    reference_id = models.CharField(max_length=64, blank=True, default="")
    note = models.CharField(max_length=255, blank=True, default="")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
