"""Hisobot hisob-kitoblari. Savdo sotilgan sanasi, qaytarish esa qaytarilgan sanasi bo'yicha olinadi."""
from datetime import datetime, time, timedelta
from decimal import Decimal

from django.db.models import Count, F, Max, Q, Sum
from django.db.models.functions import TruncDate
from django.utils import timezone

from apps.hr.models import PayrollTransaction
from apps.inventory.models import Product, StockIn, StockMovement, SupplierPayment
from apps.nasiya.models import DebtPayment
from apps.sales.models import CashboxTransaction, Expense, Sale, SaleItem, SaleReturn, SaleReturnItem

ZERO = Decimal("0")


def day_range(start, end):
    tz = timezone.get_current_timezone()
    return (
        timezone.make_aware(datetime.combine(start, time.min), tz),
        timezone.make_aware(datetime.combine(end + timedelta(days=1), time.min), tz),
    )


def _between(field, bounds):
    return {f"{field}__gte": bounds[0], f"{field}__lt": bounds[1]}


def _sum(qs, field):
    return qs.aggregate(s=Sum(field))["s"] or ZERO


def period_totals(shop, start, end) -> dict:
    bounds = day_range(start, end)
    base = {"shop": shop, "is_deleted": False}
    sales = Sale.objects.filter(**base, **_between("sold_at", bounds)).aggregate(
        total=Sum("total_amount"), discount=Sum("discount_amount"), paid=Sum("paid_amount"), debt=Sum("debt_amount"),
        cost=Sum("total_cost"), count=Count("id"),
    )
    sales = {k: v or ZERO for k, v in sales.items()}
    returns = SaleReturn.objects.filter(**base, **_between("occurred_at", bounds)).aggregate(
        amount=Sum("amount"), cost=Sum("cost_amount"), refund=Sum("refund_amount"), count=Count("id")
    )
    returns = {k: v or ZERO for k, v in returns.items()}
    moves = StockMovement.objects.filter(**base, **_between("created_at", bounds)).aggregate(
        lost=Sum("cost_amount", filter=Q(movement_type="WRITE_OFF") | Q(movement_type="ADJUSTMENT", delta_qty_base__lt=0)),
        found=Sum("cost_amount", filter=Q(movement_type="ADJUSTMENT", delta_qty_base__gt=0)),
    )
    expenses = _sum(Expense.objects.filter(**base, **_between("occurred_at", bounds)), "amount")
    salaries = _sum(
        PayrollTransaction.objects.filter(**base, tx_type__in=["ADVANCE", "SALARY_PAYMENT"], **_between("created_at", bounds)), "amount"
    )
    stock_in_agg = StockIn.objects.filter(**base, **_between("occurred_at", bounds)).aggregate(
        total=Sum("total_cost"), paid=Sum("paid_amount"), debt=Sum("debt_amount"), count=Count("id")
    )
    stock_in_agg = {k: v or ZERO for k, v in stock_in_agg.items()}
    supplier_payments = _sum(SupplierPayment.objects.filter(**base, **_between("paid_at", bounds)), "amount")

    sales_paid_cash = _sum(
        CashboxTransaction.objects.filter(**base, direction="IN", source="SALE", payment_method="CASH", **_between("occurred_at", bounds)),
        "amount",
    )
    sales_paid_card = _sum(
        CashboxTransaction.objects.filter(**base, direction="IN", source="SALE", payment_method="CARD", **_between("occurred_at", bounds)),
        "amount",
    )
    cash_in_total = _sum(CashboxTransaction.objects.filter(**base, direction="IN", **_between("occurred_at", bounds)), "amount")
    cash_out_total = _sum(CashboxTransaction.objects.filter(**base, direction="OUT", **_between("occurred_at", bounds)), "amount")

    net_sales = sales["total"] - sales["discount"] - returns["amount"]
    cogs = sales["cost"] - returns["cost"]
    losses = (moves["lost"] or ZERO) - (moves["found"] or ZERO)
    gross_profit = net_sales - cogs
    return {
        "sales_count": int(sales["count"]),
        "gross_sales": sales["total"],
        "discounts": sales["discount"],
        "returns_total": returns["amount"],
        "returns_count": int(returns["count"]),
        "refunds_total": returns["refund"],
        "net_sales": net_sales,
        "cash_from_sales": sales["paid"],
        "sales_cash": sales_paid_cash,
        "sales_card": sales_paid_card,
        "nasiya_issued": sales["debt"],
        "nasiya_collected": _sum(DebtPayment.objects.filter(**base, **_between("paid_at", bounds)), "amount"),
        "cash_in_total": cash_in_total,
        "cash_out_total": cash_out_total,
        "cogs_total": cogs,
        "gross_profit": gross_profit,
        "expenses_total": expenses,
        "salaries_total": salaries,
        "stock_losses": losses,
        "net_profit": gross_profit - expenses - salaries - losses,
        "stock_in_count": int(stock_in_agg["count"]),
        "stock_in_total": stock_in_agg["total"],
        "stock_in_paid": stock_in_agg["paid"],
        "stock_in_debt": stock_in_agg["debt"],
        "supplier_payments_total": supplier_payments,
    }


def cash_flow(shop, start, end) -> list[dict]:
    """Davr ichidagi haqiqiy pul harakati: qayerdan kirdi, nimaga chiqdi (naqd va karta alohida)."""
    from apps.sales.models import CashboxTransaction

    rows = (
        CashboxTransaction.objects.filter(shop=shop, is_deleted=False, **_between("occurred_at", day_range(start, end)))
        .order_by()
        .values("direction", "source", "payment_method")
        .annotate(total=Sum("amount"))
    )
    labels = dict(CashboxTransaction.SOURCE_CHOICES)
    refund_label = "Ta'minotchidan qaytgan pul"
    result = {}
    for r in rows:
        item = result.setdefault(
            (r["direction"], r["source"]),
            {"direction": r["direction"], "source": r["source"], "label": refund_label if (r["direction"], r["source"]) == ("IN", "SUPPLIER") else labels[r["source"]], "cash": 0.0, "card": 0.0, "total": 0.0},
        )
        item["card" if r["payment_method"] == "CARD" else "cash"] += float(r["total"])
        item["total"] += float(r["total"])
    return sorted(result.values(), key=lambda i: -i["total"])


def daily_sales(shop, start, end) -> list[dict]:
    rows = (
        Sale.objects.filter(shop=shop, is_deleted=False, **_between("sold_at", day_range(start, end)))
        .annotate(day=TruncDate("sold_at"))
        .values("day")
        .annotate(total=Sum(F("total_amount") - F("discount_amount")), count=Count("id"))
        .order_by("day")
    )
    return [{"date": str(r["day"]), "total": float(r["total"]), "count": r["count"]} for r in rows]


def sales_by_seller(shop, start, end) -> list[dict]:
    rows = (
        Sale.objects.filter(shop=shop, is_deleted=False, **_between("sold_at", day_range(start, end)))
        .values("sold_by__full_name")
        .annotate(total=Sum(F("total_amount") - F("discount_amount")), count=Count("id"), discount=Sum("discount_amount"))
        .order_by("-total")
    )
    return [
        {"name": r["sold_by__full_name"] or "-", "total": float(r["total"]), "count": r["count"], "discount": float(r["discount"])}
        for r in rows
    ]


def top_products(shop, start, end, limit=20) -> list[dict]:
    """Chegirma va qaytarish hisobga olingan tushum/foyda bo'yicha mahsulotlar."""
    bounds = day_range(start, end)
    result = {}
    items = SaleItem.objects.filter(sale__shop=shop, sale__is_deleted=False, **_between("sale__sold_at", bounds)).select_related(
        "sale", "product__base_unit"
    )
    for item in items.iterator(chunk_size=1000):
        row = result.setdefault(
            item.product_id,
            {"name": item.product.name, "unit": item.product.base_unit.short_name, "qty": ZERO, "revenue": ZERO, "profit": ZERO},
        )
        total = item.sale.total_amount
        revenue = item.subtotal * (total - item.sale.discount_amount) / total if total else ZERO
        row["qty"] += item.base_quantity
        row["revenue"] += revenue
        row["profit"] += revenue - item.base_quantity * item.cost_price_snapshot
    returned = SaleReturnItem.objects.filter(
        sale_return__shop=shop, sale_return__is_deleted=False, **_between("sale_return__occurred_at", bounds)
    ).select_related("sale_item__product__base_unit")
    for ret in returned.iterator(chunk_size=1000):
        item = ret.sale_item
        row = result.setdefault(
            item.product_id,
            {"name": item.product.name, "unit": item.product.base_unit.short_name, "qty": ZERO, "revenue": ZERO, "profit": ZERO},
        )
        base_qty = item.base_quantity * ret.quantity / item.quantity
        row["qty"] -= base_qty
        row["revenue"] -= ret.amount
        row["profit"] -= ret.amount - base_qty * item.cost_price_snapshot
    ordered = sorted(result.values(), key=lambda r: r["revenue"], reverse=True)[:limit]
    return [{**r, "qty": round(float(r["qty"]), 3), "revenue": round(float(r["revenue"]), 2), "profit": round(float(r["profit"]), 2)} for r in ordered]


def dead_stock(shop, days=60, limit=50) -> list[dict]:
    """Omborda bor, lekin `days` kundan beri sotilmagan tovarlar (muzlab qolgan pul)."""
    since = timezone.now() - timedelta(days=days)
    products = (
        Product.objects.filter(shop=shop, is_deleted=False, stock_qty__gt=0, created_at__lt=since)
        .annotate(last_sold=Max("sale_items__sale__sold_at"))
        .filter(Q(last_sold__isnull=True) | Q(last_sold__lt=since))
        .annotate(frozen=F("stock_qty") * F("cost_price"))
        .select_related("base_unit")
        .order_by("-frozen")[:limit]
    )
    return [
        {
            "name": p.name,
            "stock_qty": float(p.stock_qty),
            "unit": p.base_unit.short_name,
            "value": round(float(p.stock_qty * p.cost_price), 2),
            "last_sold": str(timezone.localdate(p.last_sold)) if p.last_sold else None,
        }
        for p in products
    ]


def stock_value(shop) -> dict:
    qs = Product.objects.filter(shop=shop, is_deleted=False, stock_qty__gt=0)
    agg = qs.aggregate(
        cost=Sum(F("stock_qty") * F("cost_price")),
        sell=Sum(F("stock_qty") * F("sell_price")),
        count=Count("id"),
        total_qty=Sum("stock_qty"),
    )
    cost = round(float(agg["cost"] or 0), 2)
    sell = round(float(agg["sell"] or 0), 2)
    return {
        "cost": cost,
        "sell": sell,
        "expected_profit": round(sell - cost, 2),
        "products_count": int(agg["count"] or 0),
        "total_qty": round(float(agg["total_qty"] or 0), 3),
    }


def cashbox_summary(shop) -> dict:
    agg = CashboxTransaction.objects.filter(shop=shop, is_deleted=False).aggregate(
        cash_in=Sum("amount", filter=Q(direction="IN", payment_method="CASH")),
        cash_out=Sum("amount", filter=Q(direction="OUT", payment_method="CASH")),
        card_in=Sum("amount", filter=Q(direction="IN", payment_method="CARD")),
        card_out=Sum("amount", filter=Q(direction="OUT", payment_method="CARD")),
    )
    cash_bal = round(float((agg["cash_in"] or ZERO) - (agg["cash_out"] or ZERO)), 2)
    card_bal = round(float((agg["card_in"] or ZERO) - (agg["card_out"] or ZERO)), 2)
    return {"cash": cash_bal, "card": card_bal, "total": round(cash_bal + card_bal, 2)}
