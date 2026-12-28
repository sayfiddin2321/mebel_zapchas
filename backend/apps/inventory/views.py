from decimal import Decimal
from django.db.models import F
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response
from apps.audit.models import log_audit
from apps.common.mixins import TenantModelViewSet
from apps.common.permissions import make_employee_permission
from apps.inventory.models import (
    Category,
    InventoryCount,
    PriceHistory,
    Product,
    ProductUnitConversion,
    StockIn,
    StockMovement,
    Supplier,
    Unit,
)
from apps.inventory.serializers import (
    CategorySerializer,
    InventoryCountSerializer,
    PriceHistorySerializer,
    ProductSerializer,
    ProductUnitConversionSerializer,
    StockInSerializer,
    StockMovementSerializer,
    SupplierSerializer,
    UnitSerializer,
)


class CategoryViewSet(TenantModelViewSet):
    queryset = Category.objects.all()
    serializer_class = CategorySerializer
    permission_classes = [make_employee_permission("can_manage_products")]
    search_fields = ["name"]


class UnitViewSet(TenantModelViewSet):
    queryset = Unit.objects.all()
    serializer_class = UnitSerializer
    permission_classes = [make_employee_permission("can_manage_products")]
    search_fields = ["name", "short_name"]


class SupplierViewSet(TenantModelViewSet):
    queryset = Supplier.objects.all()
    serializer_class = SupplierSerializer
    permission_classes = [make_employee_permission("can_stock_in")]
    search_fields = ["name", "phone", "company"]


class ProductViewSet(TenantModelViewSet):
    queryset = Product.objects.select_related("category", "base_unit").prefetch_related("unit_conversions__from_unit")
    serializer_class = ProductSerializer
    permission_classes = [make_employee_permission("can_manage_products")]
    search_fields = ["name", "barcode", "warehouse_location"]
    filterset_fields = ["category", "base_unit", "warehouse_location"]

    @action(detail=False, methods=["get"], url_path="low-stock")
    def low_stock(self, request):
        qs = self.get_queryset().filter(stock_qty__lte=F("min_stock"))
        return Response(ProductSerializer(qs, many=True, context={"request": request}).data)

    @action(detail=False, methods=["get"], url_path="by-barcode")
    def by_barcode(self, request):
        code = (request.query_params.get("code") or "").strip()
        product = self.get_queryset().filter(barcode=code).first()
        if not product:
            return Response({"detail": "Shtrix-kod bo'yicha mahsulot topilmadi."}, status=status.HTTP_404_NOT_FOUND)
        return Response(ProductSerializer(product, context={"request": request}).data)

    @action(detail=True, methods=["post"], url_path="add-conversion")
    def add_conversion(self, request, pk=None):
        product = self.get_object()
        serializer = ProductUnitConversionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        conv, _ = ProductUnitConversion.objects.update_or_create(
            product=product,
            from_unit=serializer.validated_data["from_unit"],
            defaults={
                "shop": product.shop,
                "multiplier_to_base": serializer.validated_data["multiplier_to_base"],
                "sell_price_override": serializer.validated_data.get("sell_price_override"),
                "is_deleted": False,
            },
        )
        return Response(ProductUnitConversionSerializer(conv).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"], url_path="price-history")
    def price_history(self, request, pk=None):
        product = self.get_object()
        qs = PriceHistory.objects.filter(product=product).select_related("changed_by")
        return Response(PriceHistorySerializer(qs, many=True).data)

    @action(detail=True, methods=["post"], url_path="write-off")
    def write_off(self, request, pk=None):
        product = self.get_object()
        qty = Decimal(str(request.data.get("quantity", 0)))
        if qty <= 0:
            return Response({"detail": "Miqdor 0 dan katta bo'lishi kerak."}, status=400)
        unit_id = request.data.get("unit")
        unit = Unit.objects.filter(pk=unit_id, shop=product.shop).first() if unit_id else product.base_unit
        base_qty = product.convert_to_base_qty(qty, unit)
        movement = StockMovement.record(
            shop=product.shop,
            product=product,
            movement_type="WRITE_OFF",
            delta_qty_base=-base_qty,
            unit=unit,
            input_qty=qty,
            note=request.data.get("note", "Ombordan chiqim"),
            created_by=request.user,
        )
        log_audit(
            shop=product.shop,
            user=request.user,
            action="UPDATE",
            entity_type="Product",
            entity_id=product.id,
            summary=f"Ombordan chiqim: {product.name} (-{qty} {unit.short_name})",
        )
        return Response(StockMovementSerializer(movement).data, status=status.HTTP_201_CREATED)


class StockInViewSet(TenantModelViewSet):
    queryset = StockIn.objects.select_related("supplier", "received_by").prefetch_related("items__product", "items__unit")
    serializer_class = StockInSerializer
    permission_classes = [make_employee_permission("can_stock_in")]


class StockMovementViewSet(TenantModelViewSet):
    queryset = StockMovement.objects.select_related("product", "unit", "created_by")
    serializer_class = StockMovementSerializer
    http_method_names = ["get", "head", "options"]
    filterset_fields = ["product", "movement_type"]


class InventoryCountViewSet(TenantModelViewSet):
    queryset = InventoryCount.objects.select_related("product", "counted_by")
    serializer_class = InventoryCountSerializer
    permission_classes = [make_employee_permission("can_manage_products")]
