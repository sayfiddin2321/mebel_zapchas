import csv
import io
from datetime import timedelta
from decimal import Decimal

from django.db.models import F, Q, Sum
from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.exceptions import BusinessError
from apps.common.permissions import IsActiveShopMember, make_employee_permission, user_can
from apps.hr.models import PayrollTransaction
from apps.inventory.models import Product, StockIn, Supplier
from apps.nasiya.models import Debt, ScheduledSMS
from apps.reports.services import cash_flow, cashbox_summary, daily_sales, dead_stock, period_totals, sales_by_seller, stock_value, top_products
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
        customer_debt = (
            Debt.objects.filter(shop=shop, is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"]).aggregate(s=Sum("remaining_amount"))["s"]
            or 0
        )
        data.update(
            {
                "start_date": str(start),
                "end_date": str(end),
                "cash_flow": cash_flow(shop, start, end),
                "cashbox_balance": cashbox_summary(shop),
                "daily": daily_sales(shop, start, end),
                "sellers": sales_by_seller(shop, start, end),
                "top_products": top_products(shop, start, end),
                "dead_stock": dead_stock(shop),
                "stock_value": stock_value(shop),
                "customer_debt": float(customer_debt),
                "supplier_debt": float(supplier_debt),
                "net_debt_balance": round(float(customer_debt) - float(supplier_debt), 2),
                "sms_sent_count": ScheduledSMS.objects.filter(
                    shop=shop, status="SENT", sent_at__date__gte=start, sent_at__date__lte=end
                ).count(),
            }
        )
        return Response(data)


def _safe_excel_rows(rows):
    """Matn '=' bilan boshlansa Excel uni formula deb bajarmasligi uchun."""
    return [["'" + c if isinstance(c, str) and c[:1] in ("=", "@", "-") else c for c in row] for row in rows]


def _write_sheet(ws, headers, rows):
    ws.freeze_panes = "A2"
    ws.append(headers)
    fill = PatternFill(start_color="0E5F5B", end_color="0E5F5B", fill_type="solid")
    font = Font(bold=True, color="FFFFFF")
    for idx, _ in enumerate(headers, start=1):
        cell = ws.cell(row=1, column=idx)
        cell.fill = fill
        cell.font = font
        ws.column_dimensions[cell.column_letter].width = 18
    for row in _safe_excel_rows(rows):
        ws.append(row)


class ExportReportView(APIView):
    permission_classes = [CanViewReports]

    def _build_table(self, request, shop, report_type: str, start, end):
        def local(dt):
            return timezone.localtime(dt).strftime("%Y-%m-%d %H:%M")

        if report_type == "products":
            headers = ["ID", "Nomi", "Shtrix-kod", "Kategoriya", "Birlik", "Ombordagi joyi", "Kelish narxi", "Sotish narxi", "Ulgurji narx", "Qoldiq", "Min qoldiq"]
            show_cost = user_can(request.user, "can_view_cost_price")
            rows = [
                [
                    p.id, p.name, p.barcode, p.category.name if p.category else "", p.base_unit.short_name, p.warehouse_location,
                    float(p.cost_price) if show_cost else "", float(p.sell_price), float(p.wholesale_price or 0), float(p.stock_qty), float(p.min_stock),
                ]
                for p in Product.objects.filter(shop=shop, is_deleted=False).select_related("base_unit", "category")
            ]
            return "Ombor", headers, rows

        if report_type == "debts":
            headers = ["ID", "Mijoz", "Telefon", "Umumiy qarz", "Qolgan qarz", "Berilgan sana", "Qaytarish muddati", "Holat"]
            qs = Debt.objects.filter(shop=shop, is_deleted=False).select_related("customer")
            if start and end:
                qs = qs.filter(issued_date__gte=start, issued_date__lte=end)
            rows = [
                [
                    d.id, d.customer.full_name, d.customer.phone, float(d.total_amount), float(d.remaining_amount),
                    str(d.issued_date), str(d.due_date), d.get_status_display(),
                ]
                for d in qs
            ]
            return "Nasiyalar", headers, rows

        if report_type == "stock_in":
            headers = ["ID", "Sana", "Ta'minotchi", "Jami", "To'langan", "Qarz", "Izoh"]
            qs = StockIn.objects.filter(shop=shop, is_deleted=False).select_related("supplier")
            if start and end:
                qs = qs.filter(occurred_at__date__gte=start, occurred_at__date__lte=end)
            rows = [
                [
                    s.id, local(s.occurred_at), s.supplier.name if s.supplier else "", float(s.total_cost),
                    float(s.paid_amount), float(s.debt_amount), s.note,
                ]
                for s in qs
            ]
            return "Kirimlar", headers, rows

        if report_type == "expenses":
            headers = ["ID", "Sana", "Turi", "Summa", "To'lov usuli", "Izoh"]
            qs = Expense.objects.filter(shop=shop, is_deleted=False)
            if start and end:
                qs = qs.filter(occurred_at__date__gte=start, occurred_at__date__lte=end)
            rows = [
                [e.id, local(e.occurred_at), e.get_category_display(), float(e.amount), e.get_payment_method_display(), e.note]
                for e in qs
            ]
            return "Xarajatlar", headers, rows

        if report_type == "sales":
            headers = ["ID", "Sana", "Mijoz", "Sotuvchi", "To'lov turi", "Jami", "Chegirma", "To'langan", "Nasiya", "Qaytarilgan", "Holat"]
            qs = Sale.objects.filter(shop=shop, is_deleted=False).select_related("customer", "sold_by")
            if start and end:
                qs = qs.filter(sold_at__date__gte=start, sold_at__date__lte=end)
            rows = [
                [
                    s.id, local(s.sold_at), s.customer.full_name if s.customer else "Naqd", s.sold_by.full_name if s.sold_by else "",
                    s.get_payment_type_display(), float(s.total_amount), float(s.discount_amount), float(s.paid_amount),
                    float(s.debt_amount), float(s.returned_amount), "Qaytarilgan" if s.is_returned else "Faol",
                ]
                for s in qs
            ]
            return "Savdolar", headers, rows

        if report_type == "cashbox":
            headers = ["ID", "Sana", "Yo'nalish", "Manba", "To'lov usuli", "Summa", "Izoh", "Kim yozdi"]
            qs = CashboxTransaction.objects.filter(shop=shop, is_deleted=False).select_related("created_by")
            if start and end:
                qs = qs.filter(occurred_at__date__gte=start, occurred_at__date__lte=end)
            rows = [
                [
                    c.id, local(c.occurred_at), c.get_direction_display(), c.get_source_display(),
                    c.get_payment_method_display(), float(c.amount) if c.direction == "IN" else -float(c.amount),
                    c.note, c.created_by.full_name if c.created_by else "",
                ]
                for c in qs
            ]
            return "Kassa (Pul)", headers, rows

        if report_type == "payroll":
            headers = ["ID", "Sana", "Xodim", "Turi", "Oy/Yil", "Summa", "Izoh", "Kim yozdi"]
            qs = PayrollTransaction.objects.filter(shop=shop, is_deleted=False).select_related("employee", "created_by")
            if start and end:
                qs = qs.filter(created_at__date__gte=start, created_at__date__lte=end)
            rows = [
                [
                    p.id, local(p.created_at), p.employee.full_name, p.get_tx_type_display(),
                    f"{p.month:02d}.{p.year}", float(p.amount), p.note, p.created_by.full_name if p.created_by else "",
                ]
                for p in qs
            ]
            return "Oyliklar", headers, rows

        raise BusinessError("Hisobot turi noto'g'ri.")

    def get(self, request):
        shop = get_shop(request)
        report_type = request.query_params.get("type", "products")
        fmt = request.query_params.get("file_format", "xlsx")
        start = parse_date(request.query_params.get("start_date", ""))
        end = parse_date(request.query_params.get("end_date", ""))
        if (start and not end) or (end and not start) or (start and end and start > end):
            raise BusinessError("Sana oralig'i noto'g'ri.")

        if report_type == "full":
            p_start, p_end = (start, end) if (start and end) else get_period(request)
            totals = period_totals(shop, p_start, p_end)
            bal = CashboxTransaction.objects.filter(shop=shop, is_deleted=False).aggregate(
                ci=Sum("amount", filter=Q(direction="IN", payment_method="CASH")),
                co=Sum("amount", filter=Q(direction="OUT", payment_method="CASH")),
                ki=Sum("amount", filter=Q(direction="IN", payment_method="CARD")),
                ko=Sum("amount", filter=Q(direction="OUT", payment_method="CARD")),
            )
            cash_bal = float((bal["ci"] or 0) - (bal["co"] or 0))
            card_bal = float((bal["ki"] or 0) - (bal["ko"] or 0))
            sv = stock_value(shop)
            sup_debt = float(Supplier.objects.filter(shop=shop, is_deleted=False, balance__gt=0).aggregate(s=Sum("balance"))["s"] or 0)
            active_debt = float(Debt.objects.filter(shop=shop, is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"]).aggregate(s=Sum("remaining_amount"))["s"] or 0)

            wb = Workbook()
            ws0 = wb.active
            ws0.title = "Umumiy xulosa"
            summary_rows = [
                ["Do'kon", shop.name],
                ["Davr", f"{p_start} — {p_end}"],
                ["Savdolar soni", totals["sales_count"]],
                ["Sof savdo (so'm)", float(totals["net_sales"])],
                ["Chegirmalar (so'm)", float(totals["discounts"])],
                ["Qaytarilgan tovar (so'm)", float(totals["returns_total"])],
                ["Tannarx (so'm)", float(totals["cogs_total"])],
                ["Yalpi foyda (so'm)", float(totals["gross_profit"])],
                ["Xarajatlar (so'm)", float(totals["expenses_total"])],
                ["Oylik va avanslar (so'm)", float(totals["salaries_total"])],
                ["Sof foyda (so'm)", float(totals["net_profit"])],
                ["Nasiyaga berildi (davrda)", float(totals["nasiya_issued"])],
                ["Nasiyadan yig'ildi (davrda)", float(totals["nasiya_collected"])],
                ["Jami faol nasiya qarzi", active_debt],
                ["Kirim qilindi (davrda)", float(totals["stock_in_total"])],
                ["Ta'minotchilarga qarz", sup_debt],
                ["Ombor qiymati (tannarx)", sv["cost"]],
                ["Ombor qiymati (sotish)", sv["sell"]],
                ["Joriy Naqd kassa", cash_bal],
                ["Joriy Karta hisobi", card_bal],
                ["Jami kassa balansi", cash_bal + card_bal],
            ]
            _write_sheet(ws0, ["Ko'rsatkich", "Qiymat"], summary_rows)
            ws0.column_dimensions["A"].width = 30
            ws0.column_dimensions["B"].width = 24

            for sub in ("cashbox", "sales", "stock_in", "debts", "expenses", "payroll", "products"):
                title, hdrs, rws = self._build_table(request, shop, sub, p_start if sub != "products" else None, p_end if sub != "products" else None)
                _write_sheet(wb.create_sheet(title=title), hdrs, rws)

            out = io.BytesIO()
            wb.save(out)
            out.seek(0)
            resp = HttpResponse(
                out.read(),
                content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
            resp["Content-Disposition"] = f'attachment; filename="toliq_hisobot_{p_start}_{p_end}.xlsx"'
            return resp

        title, headers, rows = self._build_table(request, shop, report_type, start, end)

        if fmt == "csv":
            resp = HttpResponse(content_type="text/csv; charset=utf-8-sig")
            resp["Content-Disposition"] = f'attachment; filename="{report_type}_report.csv"'
            resp.write("\ufeff")
            writer = csv.writer(resp)
            writer.writerow(headers)
            writer.writerows(_safe_excel_rows(rows))
            return resp

        wb = Workbook()
        ws = wb.active
        ws.title = title
        _write_sheet(ws, headers, rows)
        out = io.BytesIO()
        wb.save(out)
        out.seek(0)
        resp = HttpResponse(
            out.read(),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        resp["Content-Disposition"] = f'attachment; filename="{report_type}_report.xlsx"'
        return resp
