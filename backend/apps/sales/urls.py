from django.urls import include, path
from rest_framework.routers import DefaultRouter
from apps.sales.views import CashboxViewSet, CashShiftViewSet, CustomerViewSet, ExpenseViewSet, SaleViewSet

router = DefaultRouter()
router.register("customers", CustomerViewSet, basename="customers")
router.register("orders", SaleViewSet, basename="sales")
router.register("expenses", ExpenseViewSet, basename="expenses")
router.register("cashbox", CashboxViewSet, basename="cashbox")
router.register("shifts", CashShiftViewSet, basename="shifts")

urlpatterns = [
    path("", include(router.urls)),
]
