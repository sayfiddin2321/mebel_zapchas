"""Eski yozuvlarni yangi maydonlarga o'tkazadi: sanalar, to'lov usuli va to'liq qaytarishlar."""
from django.db import migrations
from django.db.models import F


def forwards(apps, schema_editor):
    get = lambda name: apps.get_model("sales", name)  # noqa: E731
    Sale, SaleItem = get("Sale"), get("SaleItem")
    get("CashboxTransaction").objects.update(occurred_at=F("created_at"))
    get("Expense").objects.update(occurred_at=F("created_at"))
    apps.get_model("inventory", "StockIn").objects.update(occurred_at=F("created_at"))
    Sale.objects.filter(payment_type="CARD").update(paid_card=F("paid_amount"))
    Sale.objects.exclude(payment_type="CARD").update(paid_cash=F("paid_amount"))

    for sale in Sale.objects.filter(is_returned=True).iterator():
        net = max(sale.total_amount - sale.discount_amount, 0)
        get("SaleReturn").objects.create(
            shop_id=sale.shop_id,
            sale=sale,
            amount=net,
            cost_amount=sale.total_cost,
            debt_reduced=net - sale.paid_amount if net > sale.paid_amount else 0,
            refund_amount=sale.paid_amount,
            refund_method="CARD" if sale.payment_type == "CARD" else "CASH",
            reason=sale.return_reason,
            occurred_at=sale.returned_at or sale.updated_at,
        )
        Sale.objects.filter(pk=sale.pk).update(returned_amount=net)
        SaleItem.objects.filter(sale=sale).update(returned_quantity=F("quantity"))


class Migration(migrations.Migration):
    dependencies = [
        ("sales", "0003_returns_shifts_and_payments"),
        ("inventory", "0002_product_wholesale_price_stockin_debt_amount_and_more"),
    ]
    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
