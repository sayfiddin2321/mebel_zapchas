from django.urls import include, path
from rest_framework.routers import DefaultRouter
from apps.inventory.views import (
    CategoryViewSet,
    InventoryCountViewSet,
    ProductViewSet,
    StockInViewSet,
    StockMovementViewSet,
    SupplierViewSet,
    UnitViewSet,
)

router = DefaultRouter()
router.register("categories", CategoryViewSet, basename="categories")
router.register("units", UnitViewSet, basename="units")
router.register("suppliers", SupplierViewSet, basename="suppliers")
router.register("products", ProductViewSet, basename="products")
router.register("stock-in", StockInViewSet, basename="stock-in")
router.register("movements", StockMovementViewSet, basename="stock-movements")
router.register("inventory-counts", InventoryCountViewSet, basename="inventory-counts")

urlpatterns = [
    path("", include(router.urls)),
]
