from rest_framework import serializers
from apps.inventory.barcodes import is_public_barcode, join_extra, normalize_barcode, split_extra
from apps.inventory.models import (
    Category,
    GlobalCatalogProduct,
    InventoryCount,
    PriceHistory,
    Product,
    ProductUnitConversion,
    StockIn,
    StockInItem,
    StockMovement,
    Supplier,
    SupplierPayment,
    SupplierReturn,
    Unit,
)
from apps.inventory.services import count_product, create_product, create_stock_in, log_price_change


class CategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = Category
        fields = ["id", "client_uuid", "name", "sync_version", "updated_at"]


class UnitSerializer(serializers.ModelSerializer):
    class Meta:
        model = Unit
        fields = ["id", "client_uuid", "name", "short_name", "is_default", "sync_version", "updated_at"]


class SupplierSerializer(serializers.ModelSerializer):
    class Meta:
        model = Supplier
        fields = ["id", "client_uuid", "name", "phone", "company", "note", "balance", "sync_version", "updated_at"]
        read_only_fields = ["balance"]


class ProductUnitConversionSerializer(serializers.ModelSerializer):
    from_unit_name = serializers.CharField(source="from_unit.short_name", read_only=True)

    class Meta:
        model = ProductUnitConversion
        fields = [
            "id",
            "client_uuid",
            "product",
            "from_unit",
            "from_unit_name",
            "multiplier_to_base",
            "sell_price_override",
            "sync_version",
        ]
        read_only_fields = ["product"]


class PriceHistorySerializer(serializers.ModelSerializer):
    changed_by_name = serializers.CharField(source="changed_by.full_name", read_only=True, default="")

    class Meta:
        model = PriceHistory
        fields = [
            "id",
            "old_cost_price",
            "new_cost_price",
            "old_sell_price",
            "new_sell_price",
            "changed_by_name",
            "created_at",
        ]


class ProductSerializer(serializers.ModelSerializer):
    category_name = serializers.CharField(source="category.name", read_only=True, default="")
    base_unit_name = serializers.CharField(source="base_unit.short_name", read_only=True)
    conversions = ProductUnitConversionSerializer(source="unit_conversions", many=True, read_only=True)
    is_low_stock = serializers.SerializerMethodField()
    stock_qty = serializers.DecimalField(max_digits=14, decimal_places=3, required=False, min_value=0)
    cost_price = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, min_value=0)
    sell_price = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, min_value=0)

    class Meta:
        model = Product
        fields = [
            "id",
            "client_uuid",
            "name",
            "barcode",
            "category",
            "category_name",
            "base_unit",
            "base_unit_name",
            "price_currency",
            "cost_price",
            "sell_price",
            "wholesale_price",
            "cost_price_usd",
            "sell_price_usd",
            "wholesale_price_usd",
            "stock_qty",
            "min_stock",
            "is_low_stock",
            "warehouse_location",
            "extra_barcodes",
            "expiry_date",
            "is_quick_item",
            "attributes_note",
            "image_url",
            "description",
            "conversions",
            "sync_version",
            "updated_at",
        ]

    def get_is_low_stock(self, obj):
        return obj.stock_qty <= obj.min_stock

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        if request and request.user.is_authenticated:
            if request.user.role == "EMPLOYEE" and not request.user.can_view_cost_price:
                data["cost_price"] = None
                data["cost_price_usd"] = None
        return data

    def _user(self):
        request = self.context.get("request")
        return request.user if request and request.user.is_authenticated else None

    def validate_barcode(self, value):
        value = normalize_barcode(value)
        self._check_clash([value])
        return value

    def validate_extra_barcodes(self, value):
        self._check_clash(split_extra(value))
        return join_extra(value)

    def _check_clash(self, codes):
        from apps.inventory.catalog import find_shop_product

        user = self._user()
        for code in codes if user and user.shop_id else []:
            clash = find_shop_product(user.shop, code)
            if clash and clash.pk != getattr(self.instance, "pk", None):
                raise serializers.ValidationError(f"{code} shtrix-kodi '{clash.name}' mahsulotiga biriktirilgan.")

    def create(self, validated_data):
        return create_product(user=self._user(), initial_stock=validated_data.pop("stock_qty", 0), **validated_data)

    def update(self, instance, validated_data):
        # Qoldiq faqat kirim, savdo yoki inventarizatsiya orqali o'zgaradi
        validated_data.pop("stock_qty", None)
        if instance.base_unit_id != getattr(validated_data.get("base_unit"), "id", instance.base_unit_id):
            if instance.stock_movements.exists():
                raise serializers.ValidationError({"base_unit": "Harakati bor mahsulotning asosiy birligini o'zgartirib bo'lmaydi."})
        user = self._user()
        if user and user.role == "EMPLOYEE" and not user.can_view_cost_price:
            validated_data.pop("cost_price", None)
            validated_data.pop("cost_price_usd", None)
        old_cost, old_sell = instance.cost_price, instance.sell_price
        eff_currency = validated_data.get("price_currency", instance.price_currency)
        if eff_currency == "USD":
            from apps.inventory.services import apply_usd_pricing

            merged = {
                "price_currency": "USD",
                "cost_price_usd": validated_data.get("cost_price_usd", instance.cost_price_usd),
                "sell_price_usd": validated_data.get("sell_price_usd", instance.sell_price_usd),
                "wholesale_price_usd": validated_data.get("wholesale_price_usd", instance.wholesale_price_usd),
            }
            apply_usd_pricing(instance.shop, merged)
            for k in ("cost_price", "sell_price", "wholesale_price"):
                if k in merged:
                    validated_data[k] = merged[k]
        updated = super().update(instance, validated_data)
        log_price_change(updated, old_cost, old_sell, user)
        from apps.inventory.catalog import contribute_to_global_catalog

        contribute_to_global_catalog(updated)
        return updated


class StockMovementSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    unit_name = serializers.CharField(source="unit.short_name", read_only=True, default="")
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, default="")

    class Meta:
        model = StockMovement
        fields = [
            "id",
            "product",
            "product_name",
            "movement_type",
            "delta_qty_base",
            "unit",
            "unit_name",
            "input_qty",
            "reference_id",
            "note",
            "created_by_name",
            "created_at",
        ]


class StockInItemInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    unit = serializers.PrimaryKeyRelatedField(queryset=Unit.objects.all(), required=False, allow_null=True)
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3)
    unit_cost = serializers.DecimalField(max_digits=14, decimal_places=2)


class StockInItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    unit_name = serializers.CharField(source="unit.short_name", read_only=True)

    class Meta:
        model = StockInItem
        fields = ["id", "product", "product_name", "unit", "unit_name", "quantity", "base_quantity", "unit_cost", "subtotal"]


class StockInSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source="supplier.name", read_only=True, default="")
    received_by_name = serializers.CharField(source="received_by.full_name", read_only=True, default="")
    items = StockInItemSerializer(many=True, read_only=True)
    items_input = StockInItemInputSerializer(many=True, write_only=True)
    paid_amount = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, allow_null=True, min_value=0)
    payment_method = serializers.ChoiceField(choices=["CASH", "CARD"], write_only=True, required=False)

    class Meta:
        model = StockIn
        fields = [
            "id",
            "client_uuid",
            "supplier",
            "supplier_name",
            "total_cost",
            "paid_amount",
            "debt_amount",
            "payment_method",
            "occurred_at",
            "note",
            "received_by_name",
            "items",
            "items_input",
            "created_at",
        ]
        read_only_fields = ["total_cost", "debt_amount"]

    def create(self, validated_data):
        return create_stock_in(user=self.context["request"].user, items=validated_data.pop("items_input"), **validated_data)


class SupplierPaymentSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, default="")

    class Meta:
        model = SupplierPayment
        fields = ["id", "supplier", "amount", "payment_method", "note", "paid_at", "created_by_name"]


class SupplierReturnInputSerializer(serializers.Serializer):
    items = StockInItemInputSerializer(many=True)
    refund_amount = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, default=0, min_value=0)
    refund_method = serializers.ChoiceField(choices=["CASH", "CARD"], required=False, default="CASH")
    note = serializers.CharField(required=False, allow_blank=True, default="", max_length=255)
    client_uuid = serializers.UUIDField(required=False)


class SupplierReturnSerializer(serializers.ModelSerializer):
    items = StockInItemSerializer(many=True, read_only=True)

    class Meta:
        model = SupplierReturn
        fields = ["id", "client_uuid", "supplier", "amount", "refund_amount", "refund_method", "note", "occurred_at", "items"]


class InventoryCountSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    counted_by_name = serializers.CharField(source="counted_by.full_name", read_only=True, default="")

    class Meta:
        model = InventoryCount
        fields = [
            "id",
            "client_uuid",
            "product",
            "product_name",
            "system_qty",
            "actual_qty",
            "difference_qty",
            "note",
            "counted_by_name",
            "created_at",
        ]
        read_only_fields = ["system_qty", "difference_qty"]

    def create(self, validated_data):
        return count_product(
            product=validated_data["product"],
            user=self.context["request"].user,
            actual_qty=validated_data["actual_qty"],
            note=validated_data.get("note", ""),
        )


class GlobalCatalogProductSerializer(serializers.ModelSerializer):
    class Meta:
        model = GlobalCatalogProduct
        fields = [
            "id",
            "barcode",
            "name",
            "category_name",
            "unit_short",
            "image_url",
            "mxik_code",
            "source",
            "usage_count",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["usage_count", "created_at", "updated_at"]

    def validate_barcode(self, value):
        code = normalize_barcode(value)
        if not is_public_barcode(code):
            raise serializers.ValidationError("Shtrix-kod raqami xato: qadoqdagi 8 yoki 13 xonali kodni to'liq yozing.")
        return code
