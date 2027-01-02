from decimal import Decimal
from django.conf import settings
from django.db import models, transaction
from django.db.models import F
from django.utils import timezone

from apps.common.exceptions import BusinessError
from apps.common.models import TenantModel


class Category(TenantModel):
    name = models.CharField(max_length=120)

    class Meta:
        ordering = ["name"]
        unique_together = [("shop", "name")]

    def __str__(self):
        return self.name


class Unit(TenantModel):
    name = models.CharField(max_length=60)
    short_name = models.CharField(max_length=20)
    is_default = models.BooleanField(default=False)

    class Meta:
        ordering = ["name"]
        unique_together = [("shop", "short_name")]

    def __str__(self):
        return f"{self.name} ({self.short_name})"


class Supplier(TenantModel):
    name = models.CharField(max_length=150)
    phone = models.CharField(max_length=20, blank=True, default="")
    company = models.CharField(max_length=150, blank=True, default="")
    note = models.TextField(blank=True, default="")
    balance = models.DecimalField(max_digits=14, decimal_places=2, default=0, help_text="Ta'minotchiga bizning qarzimiz; manfiy bo'lsa u bizdan qarzdor")

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class SupplierPayment(TenantModel):
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="payments")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    payment_method = models.CharField(max_length=16, choices=[("CASH", "Naqd"), ("CARD", "Karta")], default="CASH")
    note = models.CharField(max_length=255, blank=True, default="")
    paid_at = models.DateTimeField(default=timezone.now)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["-paid_at"]


class Product(TenantModel):
    name = models.CharField(max_length=200, db_index=True)
    barcode = models.CharField(max_length=64, blank=True, default="", db_index=True)
    category = models.ForeignKey(Category, on_delete=models.SET_NULL, null=True, blank=True, related_name="products")
    base_unit = models.ForeignKey(Unit, on_delete=models.PROTECT, related_name="products")
    price_currency = models.CharField(
        max_length=3, choices=[("UZS", "So'm"), ("USD", "Dollar ($)")], default="UZS"
    )
    cost_price = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    sell_price = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    wholesale_price = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    cost_price_usd = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    sell_price_usd = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    wholesale_price_usd = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    stock_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    min_stock = models.DecimalField(max_digits=14, decimal_places=3, default=5)
    warehouse_location = models.CharField(max_length=64, blank=True, default="", help_text="Masalan: A-01, B-03, 2-qator")
    extra_barcodes = models.CharField(max_length=500, blank=True, default="", help_text="Qo'shimcha shtrix-kodlar: ,kod1,kod2,")
    expiry_date = models.DateField(null=True, blank=True, db_index=True, help_text="Yaroqlilik muddati (oziq-ovqat uchun)")
    is_quick_item = models.BooleanField(default=False, db_index=True, help_text="Kassada 1 bosishda chiqadigan tez tugma (Non, Sut, Paket...)")
    attributes_note = models.CharField(max_length=120, blank=True, default="", help_text="O'lcham, rang yoki IMEI/seriya raqami")
    image_url = models.CharField(max_length=500, blank=True, default="", help_text="Mahsulot rasmi havolasi")
    description = models.TextField(blank=True, default="")

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return f"{self.name} [{self.warehouse_location or '-'}]"

    def save(self, *args, **kwargs):
        # Qoldiq faqat StockMovement.record orqali o'zgaradi: narx tahrirlanayotganda o'tgan savdo bekor bo'lib ketmasin
        if not self._state.adding and kwargs.get("update_fields") is None and not kwargs.get("force_insert"):
            kwargs["update_fields"] = {f.name for f in self._meta.concrete_fields if not f.primary_key and f.name != "stock_qty"}
        super().save(*args, **kwargs)

    def convert_to_base_qty(self, qty: Decimal, unit: Unit | None) -> Decimal:
        """Convert quantity in a given unit to product's base_unit."""
        qty = Decimal(str(qty))
        if not unit or unit.id == self.base_unit_id:
            return qty
        conv = self.unit_conversions.filter(from_unit=unit, is_deleted=False).first()
        if not conv:
            raise BusinessError(
                f"'{self.name}' uchun '{unit.short_name}' -> '{self.base_unit.short_name}' konvertatsiya kiritilmagan."
            )
        return qty * conv.multiplier_to_base


class ProductUnitConversion(TenantModel):
    """
    Allows 1 product to be tracked in multiple units.
    Example: Product base_unit = 'dona', from_unit = 'pachka', multiplier_to_base = 100
    means 1 pachka = 100 dona.
    """
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="unit_conversions")
    from_unit = models.ForeignKey(Unit, on_delete=models.PROTECT, related_name="conversions_from")
    multiplier_to_base = models.DecimalField(max_digits=14, decimal_places=4)
    sell_price_override = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)

    class Meta:
        unique_together = [("product", "from_unit")]

    def __str__(self):
        return f"{self.product.name}: 1 {self.from_unit.short_name} = {self.multiplier_to_base} {self.product.base_unit.short_name}"


class PriceHistory(TenantModel):
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="price_history")
    old_cost_price = models.DecimalField(max_digits=14, decimal_places=2)
    new_cost_price = models.DecimalField(max_digits=14, decimal_places=2)
    old_sell_price = models.DecimalField(max_digits=14, decimal_places=2)
    new_sell_price = models.DecimalField(max_digits=14, decimal_places=2)
    changed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]


class StockMovement(TenantModel):
    """
    Delta-based stock ledger for conflict-free multi-device offline sync.
    """
    MOVEMENT_TYPE_CHOICES = [
        ("INITIAL", "Boshlang'ich qoldiq"),
        ("STOCK_IN", "Kirim"),
        ("SALE", "Savdo"),
        ("RETURN", "Qaytarish"),
        ("ADJUSTMENT", "Inventarizatsiya / Tuzatish"),
        ("WRITE_OFF", "Ombordan chiqim"),
        ("SUPPLIER_RETURN", "Ta'minotchiga qaytarish"),
        ("RESERVE", "Bron (zakaz) band qilindi"),
        ("RESERVE_RELEASE", "Bron bekor qilindi"),
    ]

    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="stock_movements")
    movement_type = models.CharField(max_length=20, choices=MOVEMENT_TYPE_CHOICES)
    delta_qty_base = models.DecimalField(max_digits=14, decimal_places=3)
    unit = models.ForeignKey(Unit, on_delete=models.SET_NULL, null=True, blank=True)
    input_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    cost_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    reference_id = models.CharField(max_length=64, blank=True, default="")
    note = models.CharField(max_length=255, blank=True, default="")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]

    @classmethod
    @transaction.atomic
    def record(
        cls,
        *,
        shop,
        product: Product,
        movement_type: str,
        delta_qty_base: Decimal,
        unit: Unit | None = None,
        input_qty: Decimal = Decimal("0"),
        reference_id: str = "",
        note: str = "",
        created_by=None,
    ):
        delta_qty_base = Decimal(str(delta_qty_base))
        movement = cls.objects.create(
            shop=shop,
            product=product,
            movement_type=movement_type,
            delta_qty_base=delta_qty_base,
            unit=unit or product.base_unit,
            input_qty=input_qty or abs(delta_qty_base),
            cost_amount=(abs(delta_qty_base) * product.cost_price).quantize(Decimal("0.01")),
            reference_id=str(reference_id),
            note=note,
            created_by=created_by,
        )
        Product.objects.filter(pk=product.pk).update(stock_qty=F("stock_qty") + delta_qty_base)
        product.refresh_from_db(fields=["stock_qty"])
        # bump sync version on product so offline devices pull updated stock
        product.save(update_fields=["sync_version", "updated_at"])
        return movement


class StockIn(TenantModel):
    supplier = models.ForeignKey(Supplier, on_delete=models.SET_NULL, null=True, blank=True, related_name="stock_ins")
    total_cost = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    note = models.CharField(max_length=255, blank=True, default="")
    paid_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    debt_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    occurred_at = models.DateTimeField(default=timezone.now, db_index=True)
    received_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]


class StockInItem(TenantModel):
    stock_in = models.ForeignKey(StockIn, on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="stock_in_items")
    unit = models.ForeignKey(Unit, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    base_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    unit_cost = models.DecimalField(max_digits=14, decimal_places=2)
    subtotal = models.DecimalField(max_digits=14, decimal_places=2)


class SupplierReturn(TenantModel):
    """Brak yoki ortiqcha tovarni ta'minotchiga qaytarish."""

    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="returns")
    amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    refund_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0, help_text="Pul bo'lib qaytgan qismi")
    refund_method = models.CharField(max_length=16, choices=[("CASH", "Naqd"), ("CARD", "Karta")], default="CASH")
    note = models.CharField(max_length=255, blank=True, default="")
    occurred_at = models.DateTimeField(default=timezone.now, db_index=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["-occurred_at"]


class SupplierReturnItem(TenantModel):
    supplier_return = models.ForeignKey(SupplierReturn, on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="supplier_return_items")
    unit = models.ForeignKey(Unit, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    base_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    unit_cost = models.DecimalField(max_digits=14, decimal_places=2)
    subtotal = models.DecimalField(max_digits=14, decimal_places=2)


class InventoryCount(TenantModel):
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="inventory_counts")
    system_qty = models.DecimalField(max_digits=14, decimal_places=3)
    actual_qty = models.DecimalField(max_digits=14, decimal_places=3)
    difference_qty = models.DecimalField(max_digits=14, decimal_places=3)
    note = models.CharField(max_length=255, blank=True, default="")
    counted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]


class GlobalCatalogProduct(models.Model):
    """
    Barcha do'konlar uchun umumiy shtrix-kod va mahsulot rasmlari bazasi.
    1-do'kon kiritgan (yoki OpenFoodFacts/AI topgan) shtrix-kod barcha keyingi do'konlarda
    0.1 soniyada avtomatik nomi va rasmi bilan chiqib keladi!
    """
    # Ishonch tartibi: ADMIN va SOLIQ nomini do'konlar o'zgartira olmaydi
    TRUSTED_SOURCES = ("ADMIN", "SOLIQ")
    SOURCE_CHOICES = [
        ("SOLIQ", "Soliq tasnifi (MXIK)"),
        ("SHOP", "Do'kon kiritgan"),
        ("OPENFOODFACTS", "OpenFoodFacts"),
        ("AI", "Gemini AI"),
        ("ADMIN", "Admin / Excel"),
    ]
    barcode = models.CharField(max_length=64, unique=True, db_index=True)
    name = models.CharField(max_length=200)
    category_name = models.CharField(max_length=120, blank=True, default="")
    unit_short = models.CharField(max_length=20, default="dona")
    image_url = models.CharField(max_length=500, blank=True, default="")
    mxik_code = models.CharField(max_length=20, blank=True, default="", help_text="Soliq tasnifidagi MXIK kodi")
    SECTOR_CHOICES = [
        ("FOOD", "Oziq-ovqat"),
        ("HOUSE", "Uy kimyosi, gigiyena"),
        ("BUILD", "Qurilish, santexnika, mebel"),
        ("TECH", "Texnika, elektrika, avto"),
        ("WEAR", "Kiyim, to'qimachilik, o'yinchoq"),
        ("MEDICINE", "Dori"),
        ("", "Aniqlanmagan"),
    ]
    sector = models.CharField(max_length=12, choices=SECTOR_CHOICES, blank=True, default="", db_index=True)
    source = models.CharField(max_length=24, choices=SOURCE_CHOICES, default="SHOP")
    usage_count = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True, db_index=True)

    class Meta:
        ordering = ["-usage_count", "-updated_at"]

    def __str__(self):
        return f"{self.barcode} — {self.name}"


class CatalogContribution(models.Model):
    """
    Qaysi do'kon shu kodni qanday nom bilan kiritgan. Umumiy nom ko'pchilik do'kon yozgan nomdan olinadi,
    shuning uchun bitta do'konning xatosi hammaga tarqalib qolmaydi. Narx va qoldiq bu yerga yozilmaydi.
    """

    catalog_product = models.ForeignKey(GlobalCatalogProduct, on_delete=models.CASCADE, related_name="contributions")
    shop = models.ForeignKey("shops.Shop", on_delete=models.CASCADE, related_name="catalog_contributions")
    name = models.CharField(max_length=200)
    category_name = models.CharField(max_length=120, blank=True, default="")
    unit_short = models.CharField(max_length=20, default="dona")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["catalog_product", "shop"], name="one_contribution_per_shop")]
        ordering = ["created_at"]
