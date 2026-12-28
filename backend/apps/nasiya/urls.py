from django.urls import include, path
from rest_framework.routers import DefaultRouter
from apps.nasiya.views import DebtViewSet, DispatchDueSMSView, ScheduledSMSViewSet

router = DefaultRouter()
router.register("debts", DebtViewSet, basename="debts")
router.register("sms", ScheduledSMSViewSet, basename="sms-logs")

urlpatterns = [
    path("sms/dispatch-due/", DispatchDueSMSView.as_view(), name="dispatch-due-sms"),
    path("", include(router.urls)),
]
