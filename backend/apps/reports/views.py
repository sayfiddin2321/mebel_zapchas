import csv
import io
from datetime import timedelta
from decimal import Decimal

from django.db.models import F, Q, Sum
from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date
from openpyxl import Workbook
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.exceptions import BusinessError
from apps.common.permissions import IsActiveShopMember, make_employee_permission, user_can
from apps.inventory.models import Product, StockIn, Supplier
from apps.nasiya.models import Debt, ScheduledSMS
from apps.reports.services import cash_flow, daily_sales, dead_stock, period_totals, sales_by_seller, stock_value, top_products
from apps.sales.models import CashboxTransaction, Expense, Sale

CanViewReports = make_employee_permission("can_view_reports", restrict_read=True)


def get_shop(request):
    if not request.user.shop:
        raise BusinessError("Foydalanuvchi do'konga biriktirilmagan.")
    return request.user.shop


def get_period(request):
    today = timezone.localdate()
    try:
        start = parse_date(request.query_params.get("start_date", "")) or today.replace(day=1)
        end = parse_date(request.query_params.get("end_date", "")) or today
    except ValueError:
        raise BusinessError("Sana noto'g'ri.")
    if start > end or (end - start).days > 366:
        raise BusinessError("Davr noto'g'ri: ko'pi bilan 1 yil tanlang.")
    return start, end


class DashboardSummaryView(APIView):
    permission_classes = [IsActiveShopMember]

    def get(self, request):
        user, shop = request.user, get_shop(request)
        today = timezone.localdate()
        totals = period_totals(shop, today, today)
        debts = Debt.objects.filter(shop=shop, is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"])
        products = Product.objects.filter(shop=shop, is_deleted=False)
        cash = CashboxTransaction.objects.filter(shop=shop, is_deleted=False).aggregate(
            i=Sum("amount", filter=Q(direction="IN")), o=Sum("amount", filter=Q(direction="OUT"))
        )
        can_reports, can_cash = user_can(user, "can_view_reports"), user_can(user, "can_manage_expenses")
        return Response(
            {
                "date": str(today),
                "today_sales_total": float(totals["net_sales"]),
                "today_sales_count": totals["sales_count"],
                "today_returns": float(totals["returns_total"]),
                "today_cash_received": float(totals["cash_from_sales"] + totals["nasiya_collected"] - totals["refunds_total"]),
                "today_nasiya_issued": float(totals["nasiya_issued"]),
                "today_gross_profit": float(totals["gross_profit"]) if can_reports else None,
                "today_expenses": float(totals["expenses_total"]) if can_cash else None,
                "today_stock_in": float(totals["stock_in_total"]) if can_reports else None,
                "total_active_debt": float(debts.aggregate(s=Sum("remaining_amount"))["s"] or 0),
                "overdue_debts_count": debts.filter(due_date__lt=today).count(),
                "due_soon_debts_count": debts.filter(due_date__gte=today, due_date__lte=today + timedelta(days=3)).count(),
                "low_stock_products_count": products.filter(stock_qty__lte=F("min_stock")).count(),
                "total_products_count": products.count(),
                "cashbox_balance": float((cash["i"] or 0) - (cash["o"] or 0)) if can_cash else None,
                "sms_balance": shop.sms_balance,
            }
        )


class PeriodReportView(APIView):
    permission_classes = [CanViewReports]

    def get(self, request):
        shop = get_shop(request)
        start, end = get_period(request)
        totals = period_totals(shop, start, end)
        data = {k: float(v) if isinstance(v, Decimal) else v for k, v in totals.items()}
        supplier_debt = Supplier.objects.filter(shop=shop, is_deleted=False, balance__gt=0).aggregate(s=Sum("balance"))["s"] or 0
        data.update(
            {
                "start_date": str(start),
                "end_date": str(end),
                "cash_flow": cash_flow(shop, start, end),
                "daily": daily_sales(shop, start, end),
                "sellers": sales_by_seller(shop, start, end),
                "top_products": top_products(shop, start, end),
                "dead_stock": dead_stock(shop),
                "stock_value": stock_value(shop),
                "supplier_debt": float(supplier_debt),
                "sms_sent_count": ScheduledSMS.objects.filter(
                    shop=shop, status="SENT", sent_at__date__gte=start, sent_at__date__lte=end
                ).count(),
            }
        )
        return Response(data)


class ExportReportView(APIView):
    permission_classes = [CanViewReports]

    def get(self, request):
        shop = get_shop(request)
        report_type = request.query_params.get("type", "products")
        fmt = request.query_params.get("file_format", "xlsx")

        headers = []
        rows = []

        def local(dt):
            return timezone.localtime(dt).strftime("%Y-%m-%d %H:%M")

        if report_type == "products":
            headers = ["ID", "Nomi", "Shtrix-kod", "Birlik", "Ombordagi joyi", "Kelish narxi", "Sotish narxi", "Ulgurji narx", "Qoldiq", "Min qoldiq"]
            show_cost = user_can(request.user, "can_view_cost_price")
            for p in Product.objects.filter(shop=shop, is_deleted=False).select_related("base_unit"):
                rows.append([
                    p.id, p.name, p.barcode, p.base_unit.short_name, p.warehouse_location, float(p.cost_price) if show_cost else "",
                    float(p.sell_price), float(p.wholesale_price or 0), float(p.stock_qty), float(p.min_stock),
                ])
        elif report_type == "debts":
            headers = ["ID", "Mijoz", "Telefon", "Umumiy qarz", "Qolgan qarz", "Berilgan sana", "Qaytarish muddati", "Holat"]
            for d in Debt.objects.filter(shop=shop, is_deleted=False).select_related("customer"):
                rows.append([
                    d.id, d.customer.full_name, d.customer.phone, float(d.total_amount), float(d.remaining_amount), str(d.issued_date),
                    str(d.due_date), d.get_status_display(),
                ])
        elif report_type == "stock_in":
            headers = ["ID", "Sana", "Ta'minotchi", "Jami", "To'langan", "Qarz", "Izoh"]
            for s in StockIn.objects.filter(shop=shop, is_deleted=False).select_related("supplier"):
                rows.append([
                    s.id, local(s.occurred_at), s.supplier.name if s.supplier else "", float(s.total_cost), float(s.paid_amount),
                    float(s.debt_amount), s.note,
                ])
        elif report_type == "expenses":
            headers = ["ID", "Sana", "Turi", "Summa", "To'lov", "Izoh"]
            for e in Expense.objects.filter(shop=shop, is_deleted=False):
                rows.append([e.id, local(e.occurred_at), e.get_category_display(), float(e.amount), e.get_payment_method_display(), e.note])
        elif report_type == "sales":
            headers = ["ID", "Sana", "Mijoz", "Sotuvchi", "To'lov turi", "Jami", "Chegirma", "To'langan", "Nasiya", "Qaytarilgan", "Holat"]
            for s in Sale.objects.filter(shop=shop, is_deleted=False).select_related("customer", "sold_by"):
                rows.append([
                    s.id, local(s.sold_at), s.customer.full_name if s.customer else "Naqd", s.sold_by.full_name if s.sold_by else "",
                    s.get_payment_type_display(), float(s.total_amount), float(s.discount_amount), float(s.paid_amount), float(s.debt_amount),
                    float(s.returned_amount), "Qaytarilgan" if s.is_returned else "Faol",
                ])
        else:
            raise BusinessError("Hisobot turi noto'g'ri.")

        # Matn "=" bilan boshlansa Excel uni formula deb bajarmasligi uchun
        rows = [["'" + c if isinstance(c, str) and c[:1] in ("=", "@", "-") else c for c in row] for row in rows]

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
        ws.freeze_panes = "A2"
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
