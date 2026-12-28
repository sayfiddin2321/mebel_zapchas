from django.urls import include, path
from rest_framework.routers import DefaultRouter
from apps.shops.views import (
    AppReleaseViewSet,
    CurrentShopSettingsView,
    DownloadLatestApkView,
    LatestAppVersionView,
    PlanViewSet,
    ShopViewSet,
    SubscriptionPaymentViewSet,
    SuperAdminOverviewView,
    TriggerBackupView,
)

router = DefaultRouter()
router.register("plans", PlanViewSet, basename="plans")
router.register("list", ShopViewSet, basename="shops")
router.register("payments", SubscriptionPaymentViewSet, basename="subscription-payments")
router.register("releases", AppReleaseViewSet, basename="app-releases")

urlpatterns = [
    path("overview/", SuperAdminOverviewView.as_view(), name="superadmin-overview"),
    path("my-shop/", CurrentShopSettingsView.as_view(), name="my-shop"),
    path("app/version/", LatestAppVersionView.as_view(), name="latest-app-version"),
    path("app/download/", DownloadLatestApkView.as_view(), name="download-latest-apk"),
    path("backup/", TriggerBackupView.as_view(), name="trigger-backup"),
    path("", include(router.urls)),
]
