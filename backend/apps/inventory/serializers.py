from decimal import Decimal
from django.db import transaction
from rest_framework import serializers
from apps.inventory.models import (
    Category,
    InventoryCount,
    PriceHistory,
    Product,
    ProductUnitConversion,
    StockIn,
    StockInItem,
    StockMovement,
    Supplier,
    Unit,
)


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
        fields = ["id", "client_uuid", "name", "phone", "company", "note", "sync_version", "updated_at"]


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
            "cost_price",
            "sell_price",
            "stock_qty",
            "min_stock",
            "is_low_stock",
            "warehouse_location",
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
        return data

    def update(self, instance, validated_data):
        old_cost = instance.cost_price
        old_sell = instance.sell_price
        updated = super().update(instance, validated_data)
        if updated.cost_price != old_cost or updated.sell_price != old_sell:
            request = self.context.get("request")
            PriceHistory.objects.create(
                shop=updated.shop,
                product=updated,
                old_cost_price=old_cost,
                new_cost_price=updated.cost_price,
                old_sell_price=old_sell,
                new_sell_price=updated.sell_price,
                changed_by=request.user if request and request.user.is_authenticated else None,
            )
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

    class Meta:
        model = StockIn
        fields = [
            "id",
            "client_uuid",
            "supplier",
            "supplier_name",
            "total_cost",
            "note",
            "received_by_name",
            "items",
            "items_input",
            "created_at",
        ]
        read_only_fields = ["total_cost"]

    @transaction.atomic
    def create(self, validated_data):
        items_data = validated_data.pop("items_input", [])
        if not items_data:
            raise serializers.ValidationError({"items_input": "Kamida bitta mahsulot kiriting."})
        request = self.context.get("request")
        shop = validated_data.get("shop") or request.user.shop
        user = request.user if request and request.user.is_authenticated else None

        stock_in = StockIn.objects.create(
            shop=shop,
            supplier=validated_data.get("supplier"),
            note=validated_data.get("note", ""),
            received_by=user,
            client_uuid=validated_data.get("client_uuid") if validated_data.get("client_uuid") else StockIn._meta.get_field("client_uuid").default(),
        )
        total_cost = Decimal("0")
        for item in items_data:
            product = item["product"]
            if product.shop_id != shop.id:
                raise serializers.ValidationError("Boshqa do'kon mahsulotiga kirim qilib bo'lmaydi.")
            unit = item.get("unit") or product.base_unit
            qty = Decimal(str(item["quantity"]))
            unit_cost = Decimal(str(item["unit_cost"]))
            base_qty = product.convert_to_base_qty(qty, unit)
            subtotal = qty * unit_cost
            total_cost += subtotal

            StockInItem.objects.create(
                shop=shop,
                stock_in=stock_in,
                product=product,
                unit=unit,
                quantity=qty,
                base_quantity=base_qty,
                unit_cost=unit_cost,
                subtotal=subtotal,
            )
            StockMovement.record(
                shop=shop,
                product=product,
                movement_type="STOCK_IN",
                delta_qty_base=base_qty,
                unit=unit,
                input_qty=qty,
                reference_id=f"STOCKIN-{stock_in.id}",
                note=validated_data.get("note", "Kirim"),
                created_by=user,
            )
            # Update latest cost price per base unit
            if base_qty > 0:
                new_base_cost = (subtotal / base_qty).quantize(Decimal("0.01"))
                if new_base_cost != product.cost_price:
                    PriceHistory.objects.create(
                        shop=shop,
                        product=product,
                        old_cost_price=product.cost_price,
                        new_cost_price=new_base_cost,
                        old_sell_price=product.sell_price,
                        new_sell_price=product.sell_price,
                        changed_by=user,
                    )
                    product.cost_price = new_base_cost
                    product.save(update_fields=["cost_price", "sync_version", "updated_at"])

        stock_in.total_cost = total_cost
        stock_in.save(update_fields=["total_cost", "sync_version", "updated_at"])
        return stock_in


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

    @transaction.atomic
    def create(self, validated_data):
        request = self.context.get("request")
        shop = validated_data.get("shop") or request.user.shop
        user = request.user if request and request.user.is_authenticated else None
        product = validated_data["product"]
        actual_qty = Decimal(str(validated_data["actual_qty"]))
        system_qty = product.stock_qty
        diff = actual_qty - system_qty

        inv = InventoryCount.objects.create(
            shop=shop,
            product=product,
            system_qty=system_qty,
            actual_qty=actual_qty,
            difference_qty=diff,
            note=validated_data.get("note", ""),
            counted_by=user,
        )
        if diff != 0:
            StockMovement.record(
                shop=shop,
                product=product,
                movement_type="ADJUSTMENT",
                delta_qty_base=diff,
                unit=product.base_unit,
                input_qty=abs(diff),
                reference_id=f"INV-{inv.id}",
                note=validated_data.get("note", "Inventarizatsiya tuzatishi"),
                created_by=user,
            )
        return inv
