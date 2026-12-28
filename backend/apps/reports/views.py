import csv
import io
from decimal import Decimal
from django.db.models import Count, F, Sum
from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date
from openpyxl import Workbook
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.permissions import IsActiveShopMember
from apps.inventory.models import Product, StockIn
from apps.nasiya.models import Debt, DebtPayment, ScheduledSMS
from apps.sales.models import CashboxTransaction, Expense, Sale


class DashboardSummaryView(APIView):
    permission_classes = [IsActiveShopMember]

    def get(self, request):
        shop = request.user.shop
        today = timezone.localdate()

        today_sales_qs = Sale.objects.filter(
            shop=shop, is_deleted=False, is_returned=False, created_at__date=today
        )
        today_agg = today_sales_qs.aggregate(
            total=Sum("total_amount"),
            paid=Sum("paid_amount"),
            debt=Sum("debt_amount"),
            cost=Sum("total_cost"),
            discount=Sum("discount_amount"),
            count=Count("id"),
        )
        today_expenses = (
            Expense.objects.filter(shop=shop, is_deleted=False, created_at__date=today).aggregate(s=Sum("amount"))["s"]
            or Decimal("0")
        )
        today_stock_in = (
            StockIn.objects.filter(shop=shop, is_deleted=False, created_at__date=today).aggregate(s=Sum("total_cost"))["s"]
            or Decimal("0")
        )
        today_debt_collected = (
            DebtPayment.objects.filter(shop=shop, is_deleted=False, paid_at__date=today).aggregate(s=Sum("amount"))["s"]
            or Decimal("0")
        )

        active_debts_qs = Debt.objects.filter(shop=shop, is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"])
        total_active_debt = active_debts_qs.aggregate(s=Sum("remaining_amount"))["s"] or Decimal("0")
        overdue_debts_count = active_debts_qs.filter(due_date__lt=today).count()
        due_soon_count = active_debts_qs.filter(due_date__gte=today, due_date__lte=today + timezone.timedelta(days=3)).count()

        low_stock_count = Product.objects.filter(shop=shop, is_deleted=False, stock_qty__lte=F("min_stock")).count()
        total_products = Product.objects.filter(shop=shop, is_deleted=False).count()

        cash_in = CashboxTransaction.objects.filter(shop=shop, is_deleted=False, direction="IN").aggregate(s=Sum("amount"))["s"] or Decimal("0")
        cash_out = CashboxTransaction.objects.filter(shop=shop, is_deleted=False, direction="OUT").aggregate(s=Sum("amount"))["s"] or Decimal("0")

        total_rev = (today_agg["total"] or Decimal("0")) - (today_agg["discount"] or Decimal("0"))
        gross_profit = total_rev - (today_agg["cost"] or Decimal("0"))

        return Response(
            {
                "date": str(today),
                "today_sales_total": float(total_rev),
                "today_sales_count": today_agg["count"] or 0,
                "today_cash_received": float((today_agg["paid"] or Decimal("0")) + today_debt_collected),
                "today_nasiya_issued": float(today_agg["debt"] or 0),
                "today_gross_profit": float(gross_profit) if request.user.role != "EMPLOYEE" or request.user.can_view_reports else None,
                "today_expenses": float(today_expenses),
                "today_stock_in": float(today_stock_in),
                "total_active_debt": float(total_active_debt),
                "overdue_debts_count": overdue_debts_count,
                "due_soon_debts_count": due_soon_count,
                "low_stock_products_count": low_stock_count,
                "total_products_count": total_products,
                "cashbox_balance": float(cash_in - cash_out),
                "sms_balance": shop.sms_balance,
            }
        )


class PeriodReportView(APIView):
    permission_classes = [IsActiveShopMember]

    def get(self, request):
        if request.user.role == "EMPLOYEE" and not request.user.can_view_reports:
            return Response({"detail": "Hisobotlarni ko'rish uchun ruxsat yo'q."}, status=403)

        shop = request.user.shop
        today = timezone.localdate()
        start_date = parse_date(request.query_params.get("start_date", "")) or today.replace(day=1)
        end_date = parse_date(request.query_params.get("end_date", "")) or today

        sales_qs = Sale.objects.filter(
            shop=shop,
            is_deleted=False,
            is_returned=False,
            created_at__date__gte=start_date,
            created_at__date__lte=end_date,
        )
        sales_agg = sales_qs.aggregate(
            total=Sum("total_amount"),
            discount=Sum("discount_amount"),
            paid=Sum("paid_amount"),
            debt=Sum("debt_amount"),
            cost=Sum("total_cost"),
            count=Count("id"),
        )
        expenses_total = (
            Expense.objects.filter(
                shop=shop, is_deleted=False, created_at__date__gte=start_date, created_at__date__lte=end_date
            ).aggregate(s=Sum("amount"))["s"]
            or Decimal("0")
        )
        stock_in_total = (
            StockIn.objects.filter(
                shop=shop, is_deleted=False, created_at__date__gte=start_date, created_at__date__lte=end_date
            ).aggregate(s=Sum("total_cost"))["s"]
            or Decimal("0")
        )
        debt_payments_total = (
            DebtPayment.objects.filter(
                shop=shop, is_deleted=False, paid_at__date__gte=start_date, paid_at__date__lte=end_date
            ).aggregate(s=Sum("amount"))["s"]
            or Decimal("0")
        )
        sms_sent = ScheduledSMS.objects.filter(
            shop=shop, status="SENT", sent_at__date__gte=start_date, sent_at__date__lte=end_date
        ).count()

        net_sales = (sales_agg["total"] or Decimal("0")) - (sales_agg["discount"] or Decimal("0"))
        gross_profit = net_sales - (sales_agg["cost"] or Decimal("0"))
        net_profit = gross_profit - expenses_total

        return Response(
            {
                "start_date": str(start_date),
                "end_date": str(end_date),
                "sales_count": sales_agg["count"] or 0,
                "gross_sales": float(sales_agg["total"] or 0),
                "discounts": float(sales_agg["discount"] or 0),
                "net_sales": float(net_sales),
                "cash_from_sales": float(sales_agg["paid"] or 0),
                "nasiya_issued": float(sales_agg["debt"] or 0),
                "nasiya_collected": float(debt_payments_total),
                "cogs_total": float(sales_agg["cost"] or 0),
                "gross_profit": float(gross_profit),
                "expenses_total": float(expenses_total),
                "net_profit": float(net_profit),
                "stock_in_total": float(stock_in_total),
                "sms_sent_count": sms_sent,
            }
        )


class ExportReportView(APIView):
    permission_classes = [IsActiveShopMember]

    def get(self, request):
        if request.user.role == "EMPLOYEE" and not request.user.can_view_reports:
            return Response({"detail": "Eksport uchun ruxsat yo'q."}, status=403)

        shop = request.user.shop
        report_type = request.query_params.get("type", "products")
        fmt = request.query_params.get("file_format", "xlsx")

        headers = []
        rows = []

        if report_type == "products":
            headers = ["ID", "Nomi", "Shtrix-kod", "Birlik", "Ombordagi joyi", "Kelish narxi", "Sotish narxi", "Qoldiq", "Min qoldiq"]
            for p in Product.objects.filter(shop=shop, is_deleted=False).select_related("base_unit"):
                rows.append([p.id, p.name, p.barcode, p.base_unit.short_name, p.warehouse_location, float(p.cost_price), float(p.sell_price), float(p.stock_qty), float(p.min_stock)])
        elif report_type == "debts":
            headers = ["ID", "Mijoz", "Telefon", "Umumiy qarz", "Qolgan qarz", "Berilgan sana", "Qaytarish muddati", "Holat"]
            for d in Debt.objects.filter(shop=shop, is_deleted=False).select_related("customer"):
                rows.append([d.id, d.customer.full_name, d.customer.phone, float(d.total_amount), float(d.remaining_amount), str(d.issued_date), str(d.due_date), d.get_status_display()])
        else:  # sales
            headers = ["ID", "Sana", "Mijoz", "To'lov turi", "Jami summa", "To'langan", "Nasiya", "Holat"]
            for s in Sale.objects.filter(shop=shop, is_deleted=False).select_related("customer"):
                rows.append([s.id, s.created_at.strftime("%Y-%m-%d %H:%M"), s.customer.full_name if s.customer else "Naqd", s.get_payment_type_display(), float(s.total_amount), float(s.paid_amount), float(s.debt_amount), "Qaytarilgan" if s.is_returned else "Faol"])

        if fmt == "csv":
            resp = HttpResponse(content_type="text/csv; charset=utf-8")
            resp["Content-Disposition"] = f'attachment; filename="{report_type}_report.csv"'
            writer = csv.writer(resp)
            writer.writerow(headers)
            writer.writerows(rows)
            return resp

        wb = Workbook()
        ws = wb.active
        ws.title = report_type.capitalize()
        ws.append(headers)
        for row in rows:
            ws.append(row)
        out = io.BytesIO()
        wb.save(out)
        out.seek(0)
        resp = HttpResponse(
            out.read(),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        resp["Content-Disposition"] = f'attachment; filename="{report_type}_report.xlsx"'
        return resp
