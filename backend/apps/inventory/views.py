import requests
from django.db.models import Count, F, Q
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.utils.decorators import method_decorator
from django.views.decorators.gzip import gzip_page
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.pagination import PageNumberPagination
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView
from apps.audit.models import log_audit
from apps.common.exceptions import BusinessError
from apps.common.mixins import TenantModelViewSet
from apps.common.permissions import IsActiveShopMember, IsSuperAdmin, make_employee_permission, user_can
from apps.inventory import soliq
from apps.inventory.catalog import bulk_add, catalog_changes, find_shop_product
from apps.inventory.importer import build_template, import_products
from apps.inventory.models import (
    Category,
    GlobalCatalogProduct,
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
    GlobalCatalogProductSerializer,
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

    def create(self, request, *args, **kwargs):
        # Agar bu short_name oldin o'chirilgan (is_deleted=True) bo'lsa, yangi xato bermasdan tiklab beramiz!
        shop = request.user.shop
        short_name = str(request.data.get("short_name") or "").strip()
        if shop and short_name:
            deleted_unit = Unit.objects.filter(shop=shop, short_name__iexact=short_name, is_deleted=True).first()
            if deleted_unit:
                new_name = str(request.data.get("name") or "").strip()
                if new_name:
                    deleted_unit.name = new_name[:50]
                deleted_unit.is_deleted = False
                deleted_unit.save(update_fields=["name", "is_deleted", "sync_version", "updated_at"])
                return Response(self.get_serializer(deleted_unit).data, status=status.HTTP_201_CREATED)
        return super().create(request, *args, **kwargs)

    def perform_destroy(self, instance):
        # Xavfsiz o'chirish (soft-delete): eski mahsulotlar, savdolar va cheklardagi nomlar 100% saqlanib qoladi!
        if Unit.objects.filter(shop=instance.shop, is_deleted=False).count() <= 1:
            raise BusinessError("Do'konda kamida bitta o'lchov birligi qolishi shart.")
        instance.is_deleted = True
        instance.is_default = False
        instance.save(update_fields=["is_deleted", "is_default", "sync_version", "updated_at"])

    @action(detail=False, methods=["get"], url_path="deleted")
    def deleted_units(self, request):
        qs = Unit.objects.filter(shop=request.user.shop, is_deleted=True).order_by("-updated_at")
        return Response(UnitSerializer(qs, many=True).data)

    @action(detail=True, methods=["post"], url_path="restore")
    def restore(self, request, pk=None):
        unit = get_object_or_404(Unit, pk=pk, shop=request.user.shop, is_deleted=True)
        unit.is_deleted = False
        unit.save(update_fields=["is_deleted", "sync_version", "updated_at"])
        return Response(UnitSerializer(unit).data)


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
        product = find_shop_product(request.user.shop, code)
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


class BarcodeLookupView(APIView):
    """3-qavatli shtrix-kod qidiruvi: Do'kon -> Umumiy SavdoPOS katalogi -> OpenFoodFacts."""

    permission_classes = [IsActiveShopMember]

    def get(self, request):
        if not request.user.shop:
            return Response({"detail": "Do'kon topilmadi."}, status=400)
        code = request.query_params.get("code", "")
        from apps.inventory.catalog import lookup_barcode

        return Response(lookup_barcode(request.user.shop, code))


class CatalogSyncView(APIView):
    """Umumiy bazaning oxirgi so'rovdan keyingi o'zgarishlari (internetsiz ishlash uchun telefonga)."""

    permission_classes = [IsActiveShopMember]

    @method_decorator(gzip_page)  # 2000 ta tovar: 300 KB o'rniga 60 KB atrofida
    def dispatch(self, request, *args, **kwargs):
        return super().dispatch(request, *args, **kwargs)

    def get(self, request):
        shop = request.user.shop
        return Response(catalog_changes(request.query_params.get("cursor", ""), shop.shop_type if shop else ""))


class UploadProductImageView(APIView):
    """Mahsulot rasmini yuklash (kamera / galereya)."""

    permission_classes = [make_employee_permission("can_manage_products")]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        img = request.FILES.get("image")
        if not img:
            return Response({"detail": "Rasm faylini yuklang."}, status=400)
        if img.size > 6 * 1024 * 1024:
            return Response({"detail": "Rasm hajmi 6 MB dan oshmasligi kerak."}, status=400)
        from apps.inventory.catalog import save_uploaded_product_image

        return Response({"image_url": save_uploaded_product_image(img, request)})


class ScalePluExportView(APIView):
    """Elektron tarozilar (Rongta / Shtrix-M / Massa-K) uchun PLU CSV faylini yuklab olish."""

    permission_classes = [IsActiveShopMember]

    def get(self, request):
        if not request.user.shop:
            return Response({"detail": "Do'kon topilmadi."}, status=400)
        from apps.inventory.catalog import build_scale_plu_csv

        data = build_scale_plu_csv(request.user.shop)
        resp = HttpResponse(data, content_type="text/csv; charset=utf-8")
        resp["Content-Disposition"] = 'attachment; filename="savdopos_tarozi_plu.csv"'
        return resp


class CatalogPagination(PageNumberPagination):
    page_size = 50
    page_size_query_param = "page_size"
    max_page_size = 200


class GlobalCatalogAdminViewSet(viewsets.ModelViewSet):
    """Super Admin uchun umumiy shtrix-kod va mahsulot rasmlari katalogini boshqarish."""

    queryset = GlobalCatalogProduct.objects.all()
    serializer_class = GlobalCatalogProductSerializer
    permission_classes = [IsSuperAdmin]
    pagination_class = CatalogPagination

    def get_queryset(self):
        qs = GlobalCatalogProduct.objects.all()
        q = (self.request.query_params.get("search") or "").strip()
        if q:
            qs = qs.filter(Q(barcode__icontains=q) | Q(name__icontains=q) | Q(category_name__icontains=q))
        src = (self.request.query_params.get("source") or "").strip()
        if src:
            qs = qs.filter(source=src)
        sector = (self.request.query_params.get("sector") or "").strip()
        if sector:
            qs = qs.filter(sector=sector)
        return qs

    def perform_create(self, serializer):
        serializer.save(source="ADMIN")

    def perform_update(self, serializer):
        # Admin tuzatgan nomni endi do'konlar o'zgartira olmaydi
        serializer.save(source="ADMIN")

    @action(detail=False, methods=["post"], url_path="import-soliq")
    def import_soliq(self, request):
        """Soliq tasnifidan nom bo'yicha (masalan "pepsi") haqiqiy shtrix-kodlarni qo'shadi."""
        text = str(request.data.get("text") or "").strip()
        if len(text) < 2:
            raise BusinessError("Brend yoki tovar nomini yozing. Masalan: pepsi")
        try:
            items = soliq.search_by_text(text[:80])
        except (requests.RequestException, ValueError):
            raise BusinessError("Soliq tasnifi hozir javob bermadi. Birozdan keyin qayta urining.")
        created = bulk_add(items, "SOLIQ")
        return Response({"found": len(items), "created": created, "total": GlobalCatalogProduct.objects.count()})

    @action(detail=False, methods=["get"])
    def stats(self, request):
        counts = dict(GlobalCatalogProduct.objects.values_list("source").annotate(c=Count("id")))
        return Response({
            "total": GlobalCatalogProduct.objects.count(),
            "by_source": {
                "SOLIQ": counts.get("SOLIQ", 0),
                "SHOP": counts.get("SHOP", 0),
                "OPENFOODFACTS": counts.get("OPENFOODFACTS", 0),
                "AI": counts.get("AI", 0),
                "ADMIN": counts.get("ADMIN", 0),
            },
        })

    @action(detail=False, methods=["post"], url_path="import-excel", parser_classes=[MultiPartParser, FormParser])
    def import_excel(self, request):
        f = request.FILES.get("file")
        if not f:
            return Response({"detail": "Excel (.xlsx) yoki CSV faylini yuklang."}, status=400)
        from apps.inventory.catalog import import_global_catalog_excel

        return Response(import_global_catalog_excel(f))

    @action(detail=False, methods=["get"], url_path="template-excel")
    def template_excel(self, request):
        from apps.inventory.catalog import build_global_catalog_template_xlsx

        data = build_global_catalog_template_xlsx()
        resp = HttpResponse(
            data,
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        resp["Content-Disposition"] = 'attachment; filename="savdopos_shtrix_kod_shablon.xlsx"'
        return resp

    @action(detail=False, methods=["post"], url_path="seed-uzbekistan")
    def seed_uzbekistan(self, request):
        from apps.inventory.catalog import seed_uzbekistan_catalog

        return Response(seed_uzbekistan_catalog())
