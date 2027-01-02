from django.urls import include, path
from rest_framework.routers import DefaultRouter
from apps.inventory.views import (
    BarcodeLookupView,
    CatalogSyncView,
    CategoryViewSet,
    GlobalCatalogAdminViewSet,
    InventoryCountViewSet,
    ProductViewSet,
    ScalePluExportView,
    StockInViewSet,
    StockMovementViewSet,
    SupplierViewSet,
    UnitViewSet,
    UploadProductImageView,
)

router = DefaultRouter()
router.register("categories", CategoryViewSet, basename="categories")
router.register("units", UnitViewSet, basename="units")
router.register("suppliers", SupplierViewSet, basename="suppliers")
router.register("products", ProductViewSet, basename="products")
router.register("stock-in", StockInViewSet, basename="stock-in")
router.register("movements", StockMovementViewSet, basename="stock-movements")
router.register("inventory-counts", InventoryCountViewSet, basename="inventory-counts")
router.register("global-catalog", GlobalCatalogAdminViewSet, basename="global-catalog")

urlpatterns = [
    path("barcode-lookup/", BarcodeLookupView.as_view(), name="barcode-lookup"),
    path("catalog-sync/", CatalogSyncView.as_view(), name="catalog-sync"),
    path("upload-image/", UploadProductImageView.as_view(), name="upload-product-image"),
    path("scale-plu-export/", ScalePluExportView.as_view(), name="scale-plu-export"),
    path("", include(router.urls)),
]
