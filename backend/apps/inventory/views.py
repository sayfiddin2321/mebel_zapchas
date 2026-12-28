from django.db.models import F
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from apps.audit.models import log_audit
from apps.common.exceptions import BusinessError
from apps.common.mixins import TenantModelViewSet
from apps.common.permissions import make_employee_permission, user_can
from apps.inventory.importer import build_template, import_products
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
    SupplierPaymentSerializer,
    SupplierReturnInputSerializer,
    SupplierReturnSerializer,
    SupplierSerializer,
    UnitSerializer,
)
from apps.inventory.services import pay_supplier, return_to_supplier, write_off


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
    permission_classes = [make_employee_permission("can_stock_in", restrict_read=True)]
    search_fields = ["name", "phone", "company"]

    def perform_destroy(self, instance):
        if instance.balance != 0:
            raise BusinessError("Ta'minotchi bilan hisob-kitob yopilmagan.")
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"], url_path="pay")
    def pay(self, request, pk=None):
        if not user_can(request.user, "can_manage_expenses"):
            raise PermissionDenied("Kassadan to'lov qilishga ruxsatingiz yo'q.")
        payment = pay_supplier(
            supplier=self.get_object(),
            user=request.user,
            amount=request.data.get("amount"),
            payment_method=request.data.get("payment_method", "CASH"),
            note=request.data.get("note", ""),
        )
        return Response(
            {"payment": SupplierPaymentSerializer(payment).data, "supplier": SupplierSerializer(payment.supplier).data},
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["post"], url_path="return")
    def return_goods(self, request, pk=None):
        supplier = self.get_object()
        serializer = SupplierReturnInputSerializer(data=request.data, context=self.get_serializer_context())
        serializer.is_valid(raise_exception=True)
        if serializer.validated_data["refund_amount"] > 0 and not user_can(request.user, "can_manage_expenses"):
            raise PermissionDenied("Kassaga pul qabul qilishga ruxsatingiz yo'q.")
        ret = return_to_supplier(supplier=supplier, user=request.user, **serializer.validated_data)
        return Response(SupplierReturnSerializer(ret).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"], url_path="history")
    def history(self, request, pk=None):
        supplier = self.get_object()
        return Response(
            {
                "stock_ins": StockInSerializer(supplier.stock_ins.prefetch_related("items__product", "items__unit")[:50], many=True).data,
                "returns": SupplierReturnSerializer(supplier.returns.prefetch_related("items__product", "items__unit")[:50], many=True).data,
                "payments": SupplierPaymentSerializer(supplier.payments.all()[:50], many=True).data,
            }
        )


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
        unit = serializer.validated_data["from_unit"]
        if unit.shop_id != product.shop_id or unit.id == product.base_unit_id:
            raise BusinessError("Birlik noto'g'ri tanlangan.")
        if serializer.validated_data["multiplier_to_base"] <= 0:
            raise BusinessError("Miqdor 0 dan katta bo'lishi kerak.")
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
        product.save(update_fields=["sync_version"])  # telefonlar yangi birlikni olishi uchun
        return Response(ProductUnitConversionSerializer(conv).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="remove-conversion")
    def remove_conversion(self, request, pk=None):
        product = self.get_object()
        product.unit_conversions.filter(pk=request.data.get("id")).delete()
        product.save(update_fields=["sync_version"])
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=["get"], url_path="import-template")
    def import_template(self, request):
        resp = HttpResponse(
            build_template(), content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
        resp["Content-Disposition"] = 'attachment; filename="mahsulotlar_shablon.xlsx"'
        return resp

    @action(detail=False, methods=["post"], url_path="import-excel")
    def import_excel(self, request):
        upload = request.FILES.get("file")
        if not upload:
            raise BusinessError("Excel fayl tanlanmagan.")
        if not request.user.shop:
            raise BusinessError("Foydalanuvchi do'konga biriktirilmagan.")
        result = import_products(shop=request.user.shop, user=request.user, upload=upload)
        log_audit(
            shop=request.user.shop, user=request.user, action="CREATE", entity_type="Product",
            summary=f"Excel import: {result['created']} yangi, {result['updated']} yangilandi, {len(result['errors'])} xato",
        )
        return Response(result)

    @action(detail=True, methods=["get"], url_path="price-history")
    def price_history(self, request, pk=None):
        product = self.get_object()
        if not user_can(request.user, "can_view_cost_price"):
            raise PermissionDenied("Kelish narxini ko'rishga ruxsatingiz yo'q.")
        qs = PriceHistory.objects.filter(product=product).select_related("changed_by")
        return Response(PriceHistorySerializer(qs, many=True).data)

    @action(detail=True, methods=["post"], url_path="write-off")
    def write_off(self, request, pk=None):
        product = self.get_object()
        unit_id = request.data.get("unit")
        unit = get_object_or_404(Unit, pk=unit_id, shop=product.shop) if unit_id else None
        movement = write_off(
            product=product, user=request.user, quantity=request.data.get("quantity"), unit=unit, note=request.data.get("note", "")
        )
        return Response(StockMovementSerializer(movement).data, status=status.HTTP_201_CREATED)


class StockInViewSet(TenantModelViewSet):
    http_method_names = ["get", "post", "head", "options"]
    queryset = StockIn.objects.select_related("supplier", "received_by").prefetch_related("items__product", "items__unit")
    serializer_class = StockInSerializer
    permission_classes = [make_employee_permission("can_stock_in", restrict_read=True)]


class StockMovementViewSet(TenantModelViewSet):
    queryset = StockMovement.objects.select_related("product", "unit", "created_by")
    serializer_class = StockMovementSerializer
    http_method_names = ["get", "head", "options"]
    filterset_fields = ["product", "movement_type"]


class InventoryCountViewSet(TenantModelViewSet):
    http_method_names = ["get", "post", "head", "options"]
    queryset = InventoryCount.objects.select_related("product", "counted_by")
    serializer_class = InventoryCountSerializer
    permission_classes = [make_employee_permission("can_manage_products")]
