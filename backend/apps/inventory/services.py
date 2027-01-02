from decimal import Decimal

from django.db import transaction
from django.db.models import F

from apps.common.models import lock_shop
from apps.audit.models import log_audit
from apps.common.exceptions import BusinessError
from apps.common.utils import MONEY, QTY, parse_client_datetime, to_decimal
from apps.inventory.barcodes import join_extra, normalize_barcode
from apps.inventory.models import (
    InventoryCount, PriceHistory, Product, StockIn, StockInItem, StockMovement, Supplier, SupplierPayment, SupplierReturn, SupplierReturnItem,
)


def log_price_change(product, old_cost, old_sell, user):
    if product.cost_price != old_cost or product.sell_price != old_sell:
        PriceHistory.objects.create(
            shop=product.shop,
            product=product,
            old_cost_price=old_cost,
            new_cost_price=product.cost_price,
            old_sell_price=old_sell,
            new_sell_price=product.sell_price,
            changed_by=user,
        )


def apply_usd_pricing(shop, fields: dict) -> dict:
    """Agar mahsulot USD da belgilangan bo'lsa, do'konning kunlik kursi bo'yicha UZS narxini hisoblaydi."""
    if fields.get("price_currency") != "USD":
        return fields
    rate = Decimal(str(shop.usd_rate or 0))
    if rate <= 0:
        raise BusinessError("Do'kon uchun dollar kursi 0 dan katta bo'lishi kerak.")
    if fields.get("cost_price_usd") is not None:
        fields["cost_price"] = (Decimal(str(fields["cost_price_usd"])) * rate).quantize(MONEY)
    if fields.get("sell_price_usd") is not None:
        fields["sell_price"] = (Decimal(str(fields["sell_price_usd"])) * rate).quantize(MONEY)
    if fields.get("wholesale_price_usd") is not None:
        fields["wholesale_price"] = (Decimal(str(fields["wholesale_price_usd"])) * rate).quantize(MONEY)
    return fields


def refresh_usd_prices(product, *keys) -> list[str]:
    """So'mda o'zgargan narxni dollar narxiga ham o'tkazadi, aks holda kurs yangilanganda eski narx qaytib keladi."""
    rate = Decimal(str(product.shop.usd_rate or 0))
    if product.price_currency != "USD" or rate <= 0:
        return []
    for key in keys:
        value = getattr(product, key)
        setattr(product, f"{key}_usd", None if value is None else (Decimal(value) / rate).quantize(Decimal("0.0001")))
    return [f"{key}_usd" for key in keys]


@transaction.atomic
def reprice_usd_products(*, shop, user) -> int:
    """Do'kon dollar kursi o'zgarganda barcha USD mahsulotlarning UZS narxlarini avtomatik yangilaydi."""
    lock_shop(shop.pk)
    rate = Decimal(str(shop.usd_rate or 0))
    if rate <= 0:
        raise BusinessError("Dollar kursi 0 dan katta bo'lishi kerak.")
    updated_count = 0
    usd_products = Product.objects.select_for_update().filter(shop=shop, price_currency="USD", is_deleted=False)
    for prod in usd_products:
        old_cost, old_sell = prod.cost_price, prod.sell_price
        changed = False
        if prod.cost_price_usd is not None:
            new_cost = (prod.cost_price_usd * rate).quantize(MONEY)
            if new_cost != prod.cost_price:
                prod.cost_price = new_cost
                changed = True
        if prod.sell_price_usd is not None:
            new_sell = (prod.sell_price_usd * rate).quantize(MONEY)
            if new_sell != prod.sell_price:
                prod.sell_price = new_sell
                changed = True
        if prod.wholesale_price_usd is not None:
            new_wh = (prod.wholesale_price_usd * rate).quantize(MONEY)
            if new_wh != prod.wholesale_price:
                prod.wholesale_price = new_wh
                changed = True
        if changed:
            prod.save(update_fields=["cost_price", "sell_price", "wholesale_price"])
            log_price_change(prod, old_cost, old_sell, user)
            updated_count += 1
    log_audit(
        shop=shop,
        user=user,
        action="UPDATE",
        entity_type="Shop",
        entity_id=shop.id,
        summary=f"Dollar kursi {rate:g} so'mga yangilandi ({updated_count} ta mahsulot qayta hisoblandi)",
    )
    return updated_count


@transaction.atomic
def create_product(*, shop, user, initial_stock=0, **fields) -> Product:
    """Boshlang'ich qoldiq ham ombor jurnali (StockMovement) orqali yoziladi."""
    initial = to_decimal(initial_stock, "Boshlang'ich qoldiq", minimum=0, quant=QTY)
    apply_usd_pricing(shop, fields)
    fields["barcode"] = normalize_barcode(fields.get("barcode"))
    fields["extra_barcodes"] = join_extra(fields.get("extra_barcodes"))
    product = Product.objects.create(shop=shop, stock_qty=0, **fields)
    if initial > 0:
        StockMovement.record(
            shop=shop, product=product, movement_type="INITIAL", delta_qty_base=initial, note="Boshlang'ich qoldiq", created_by=user
        )
    from apps.inventory.catalog import contribute_to_global_catalog

    contribute_to_global_catalog(product)
    return product


@transaction.atomic
def create_stock_in(
    *, shop, user, items, supplier=None, paid_amount=None, payment_method="CASH", note="", occurred_at=None, client_uuid=None
) -> StockIn:
    """
    paid_amount=None: to'lov yuritilmaydi (kassa va ta'minotchi qarziga tegmaydi).
    Aks holda to'langani kassadan chiqadi, qolgani ta'minotchiga qarz bo'ladi.
    """
    lock_shop(shop.pk)
    from apps.sales.services import record_cash

    if not items:
        raise BusinessError("Kamida bitta mahsulot kiriting.")
    if supplier and supplier.shop_id != shop.id:
        raise BusinessError("Ta'minotchi topilmadi.")
    extra = {"client_uuid": client_uuid} if client_uuid else {}
    stock_in = StockIn.objects.create(
        shop=shop, supplier=supplier, note=(note or "")[:255], received_by=user,
        occurred_at=parse_client_datetime(occurred_at), **extra,
    )
    total = Decimal("0")
    for row in items:
        product = Product.objects.select_for_update().filter(pk=row["product"].pk, shop=shop).first()
        if not product:
            raise BusinessError("Kirim mahsuloti topilmadi.")
        unit = row.get("unit") or product.base_unit
        qty = to_decimal(row.get("quantity"), "Miqdor", positive=True, quant=QTY)
        unit_cost = to_decimal(row.get("unit_cost"), "Kelish narxi", minimum=0, quant=MONEY)
        base_qty = product.convert_to_base_qty(qty, unit).quantize(QTY)
        subtotal = (qty * unit_cost).quantize(MONEY)
        total += subtotal
        StockInItem.objects.create(
            shop=shop, stock_in=stock_in, product=product, unit=unit, quantity=qty, base_quantity=base_qty,
            unit_cost=unit_cost, subtotal=subtotal,
        )
        # Oxirgi kelish narxi asosiy birlikka o'tkazib saqlanadi
        old_cost = product.cost_price
        if base_qty > 0 and subtotal > 0:
            product.cost_price = (subtotal / base_qty).quantize(MONEY)
            usd_fields = refresh_usd_prices(product, "cost_price") if product.cost_price != old_cost else []
            product.save(update_fields=["cost_price", *usd_fields])
            log_price_change(product, old_cost, product.sell_price, user)
        StockMovement.record(
            shop=shop, product=product, movement_type="STOCK_IN", delta_qty_base=base_qty, unit=unit, input_qty=qty,
            reference_id=f"STOCKIN-{stock_in.id}", note=note or "Kirim", created_by=user,
        )

    stock_in.total_cost = total
    if paid_amount is not None:
        paid = to_decimal(paid_amount, "To'langan summa", minimum=0, quant=MONEY)
        if paid > total:
            raise BusinessError("To'langan summa kirim summasidan katta.")
        if paid < total and not supplier:
            raise BusinessError("Qarzga kirim uchun ta'minotchini tanlang.")
        stock_in.paid_amount, stock_in.debt_amount = paid, total - paid
        record_cash(
            shop=shop, user=user, direction="OUT", source="SUPPLIER", method=payment_method, amount=paid,
            reference_id=f"STOCKIN-{stock_in.id}", note=f"Kirim #{stock_in.id}: {supplier.name if supplier else ''}",
            occurred_at=stock_in.occurred_at,
        )
        if stock_in.debt_amount > 0:
            _change_supplier_balance(supplier, stock_in.debt_amount)
    stock_in.save()
    return stock_in


def _change_supplier_balance(supplier, delta):
    Supplier.objects.filter(pk=supplier.pk).update(balance=F("balance") + delta)
    supplier.refresh_from_db(fields=["balance"])
    supplier.save(update_fields=["balance"])


@transaction.atomic
def pay_supplier(*, supplier, user, amount, payment_method="CASH", note="") -> SupplierPayment:
    lock_shop(supplier.shop_id)
    from apps.sales.services import check_method, record_cash

    supplier = Supplier.objects.select_for_update().get(pk=supplier.pk)
    amount = to_decimal(amount, "To'lov summasi", positive=True, quant=MONEY)
    if amount > supplier.balance:
        raise BusinessError(f"To'lov qarzdan katta. Hozirgi qarz: {supplier.balance:g}")
    payment = SupplierPayment.objects.create(
        shop=supplier.shop, supplier=supplier, amount=amount, payment_method=check_method(payment_method),
        note=(note or "")[:255], created_by=user,
    )
    _change_supplier_balance(supplier, -amount)
    record_cash(
        shop=supplier.shop, user=user, direction="OUT", source="SUPPLIER", method=payment_method, amount=amount,
        reference_id=f"SUP-{payment.id}", note=f"Ta'minotchiga to'lov: {supplier.name}",
    )
    return payment


@transaction.atomic
def return_to_supplier(*, supplier, user, items, refund_amount=0, refund_method="CASH", note="", client_uuid=None) -> SupplierReturn:
    """
    Tovar ombordan chiqadi. refund_amount pul bo'lib kassaga qaytadi, qolgani ta'minotchiga qarzimizdan ayriladi.
    Qarz yetmasa balans manfiy bo'ladi: ta'minotchi bizdan qarzdor, keyingi kirimda hisobga olinadi.
    """
    lock_shop(supplier.shop_id)
    from apps.sales.services import check_method, record_cash

    supplier = Supplier.objects.select_for_update().get(pk=supplier.pk)
    shop = supplier.shop
    if client_uuid:
        # Javob yo'lda yo'qolib so'rov takrorlansa ikki marta qaytarilmaydi
        existing = SupplierReturn.objects.filter(shop=shop, client_uuid=client_uuid).first()
        if existing:
            return existing
    if not items:
        raise BusinessError("Kamida bitta mahsulot kiriting.")
    extra = {"client_uuid": client_uuid} if client_uuid else {}
    ret = SupplierReturn.objects.create(
        shop=shop, supplier=supplier, refund_method=check_method(refund_method), note=(note or "")[:255], created_by=user, **extra
    )
    total = Decimal("0")
    for row in items:
        product = Product.objects.select_for_update().filter(pk=row["product"].pk, shop=shop, is_deleted=False).first()
        if not product:
            raise BusinessError("Mahsulot topilmadi.")
        unit = row.get("unit") or product.base_unit
        qty = to_decimal(row.get("quantity"), "Miqdor", positive=True, quant=QTY)
        unit_cost = to_decimal(row.get("unit_cost"), "Kelish narxi", minimum=0, quant=MONEY)
        base_qty = product.convert_to_base_qty(qty, unit).quantize(QTY)
        if base_qty > product.stock_qty:
            raise BusinessError(f"{product.name}: omborda faqat {product.stock_qty:g} {product.base_unit.short_name} bor.")
        subtotal = (qty * unit_cost).quantize(MONEY)
        total += subtotal
        SupplierReturnItem.objects.create(
            shop=shop, supplier_return=ret, product=product, unit=unit, quantity=qty, base_quantity=base_qty,
            unit_cost=unit_cost, subtotal=subtotal,
        )
        StockMovement.record(
            shop=shop, product=product, movement_type="SUPPLIER_RETURN", delta_qty_base=-base_qty, unit=unit, input_qty=qty,
            reference_id=f"SUPRET-{ret.id}", note=(note or f"Ta'minotchiga qaytarildi: {supplier.name}")[:255], created_by=user,
        )
    refund = to_decimal(refund_amount or 0, "Qaytgan pul", minimum=0, quant=MONEY)
    if refund > total:
        raise BusinessError("Qaytgan pul qaytarilgan tovar summasidan katta.")
    ret.amount, ret.refund_amount = total, refund
    ret.save()
    if total > refund:
        _change_supplier_balance(supplier, refund - total)
    record_cash(
        shop=shop, user=user, direction="IN", source="SUPPLIER", method=refund_method, amount=refund,
        reference_id=f"SUPRET-{ret.id}", note=f"Ta'minotchidan qaytgan pul: {supplier.name}",
    )
    log_audit(
        shop=shop, user=user, action="CREATE", entity_type="SupplierReturn", entity_id=ret.id,
        summary=f"Ta'minotchiga qaytarish: {supplier.name}, {total:g} so'm",
    )
    return ret


@transaction.atomic
def count_product(*, product, user, actual_qty, note="") -> InventoryCount:
    lock_shop(product.shop_id)
    product = Product.objects.select_for_update().get(pk=product.pk)
    actual = to_decimal(actual_qty, "Haqiqiy qoldiq", minimum=0, quant=QTY)
    diff = actual - product.stock_qty
    count = InventoryCount.objects.create(
        shop=product.shop, product=product, system_qty=product.stock_qty, actual_qty=actual, difference_qty=diff,
        note=(note or "")[:255], counted_by=user,
    )
    if diff:
        StockMovement.record(
            shop=product.shop, product=product, movement_type="ADJUSTMENT", delta_qty_base=diff, input_qty=abs(diff),
            reference_id=f"INV-{count.id}", note=note or "Inventarizatsiya", created_by=user,
        )
        log_audit(
            shop=product.shop, user=user, action="UPDATE", entity_type="Product", entity_id=product.id,
            summary=f"Inventarizatsiya: {product.name} {count.system_qty:g} -> {actual:g}",
        )
    return count


@transaction.atomic
def write_off(*, product, user, quantity, unit=None, note="") -> StockMovement:
    lock_shop(product.shop_id)
    product = Product.objects.select_for_update().get(pk=product.pk)
    unit = unit or product.base_unit
    qty = to_decimal(quantity, "Miqdor", positive=True, quant=QTY)
    base_qty = product.convert_to_base_qty(qty, unit).quantize(QTY)
    if base_qty > product.stock_qty:
        raise BusinessError(f"Omborda faqat {product.stock_qty:g} bor.")
    movement = StockMovement.record(
        shop=product.shop, product=product, movement_type="WRITE_OFF", delta_qty_base=-base_qty, unit=unit, input_qty=qty,
        note=note or "Ombordan chiqim", created_by=user,
    )
    log_audit(
        shop=product.shop, user=user, action="UPDATE", entity_type="Product", entity_id=product.id,
        summary=f"Ombordan chiqim: {product.name} (-{qty:g} {unit.short_name}) {note}",
    )
    from apps.telegram_bot.alerts import notify_write_off_alert

    transaction.on_commit(lambda m=movement: notify_write_off_alert(m))
    return movement
