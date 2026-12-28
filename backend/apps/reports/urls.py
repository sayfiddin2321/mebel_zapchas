from django.urls import path
from apps.reports.views import DashboardSummaryView, ExportReportView, PeriodReportView

urlpatterns = [
    path("dashboard/", DashboardSummaryView.as_view(), name="dashboard-summary"),
    path("period/", PeriodReportView.as_view(), name="period-report"),
    path("export/", ExportReportView.as_view(), name="export-report"),
]
