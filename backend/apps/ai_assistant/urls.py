from django.urls import include, path
from rest_framework.routers import DefaultRouter
from apps.ai_assistant.views import (
    AIAskReportView,
    AIFindBarcodeView,
    AIInsightsView,
    AIIdentifyProductView,
    AIParseSaleView,
    AIProviderKeyViewSet,
    AIScanInvoiceView,
    AIStatusView,
)

router = DefaultRouter()
router.register("keys", AIProviderKeyViewSet, basename="ai-keys")

urlpatterns = [
    path("status/", AIStatusView.as_view(), name="ai-status"),
    path("parse-sale/", AIParseSaleView.as_view(), name="ai-parse-sale"),
    path("scan-invoice/", AIScanInvoiceView.as_view(), name="ai-scan-invoice"),
    path("identify-product/", AIIdentifyProductView.as_view(), name="ai-identify-product"),
    path("find-barcode/", AIFindBarcodeView.as_view(), name="ai-find-barcode"),
    path("insights/", AIInsightsView.as_view(), name="ai-insights"),
    path("ask-report/", AIAskReportView.as_view(), name="ai-ask-report"),
    path("", include(router.urls)),
]
