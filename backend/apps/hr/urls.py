from django.urls import include, path
from rest_framework.routers import DefaultRouter
from apps.hr.views import (
    AttendanceViewSet,
    EmployeeProfileViewSet,
    PayrollSummaryView,
    PayrollTransactionViewSet,
)

router = DefaultRouter()
router.register("profiles", EmployeeProfileViewSet, basename="employee-profiles")
router.register("attendance", AttendanceViewSet, basename="attendance")
router.register("payroll-transactions", PayrollTransactionViewSet, basename="payroll-transactions")

urlpatterns = [
    path("payroll-summary/", PayrollSummaryView.as_view(), name="payroll-summary"),
    path("", include(router.urls)),
]
