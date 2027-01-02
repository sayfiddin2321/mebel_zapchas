"""
Savdo, qaytarish, kassa va smena qoidalari.
REST API ham, offline sinxron ham faqat shu funksiyalar orqali ishlaydi.
"""
from datetime import timedelta
from decimal import Decimal

from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone

from apps.common.models import lock_shop
from apps.audit.models import log_audit
from apps.common.exceptions import BusinessError
from apps.common.permissions import user_can
from apps.common.utils import MONEY, QTY, normalize_phone, parse_client_datetime, to_decimal
from apps.inventory.models import PriceHistory, Product, StockMovement
from apps.sales.models import (
    CashboxTransaction,
    CashShift,
    Customer,
    Expense,
    Quote,
    QuoteItem,
    Sale,
    SaleItem,
    SaleReturn,
    SaleReturnItem,
)

ZERO = Decimal("0")


def check_method(method) -> str:
    method = method or "CASH"
    if method not in ("CASH", "CARD"):
        raise BusinessError("To'lov usuli noto'g'ri.")
    return method


def record_cash(*, shop, user, direction, source, method, amount, reference_id="", note="", occurred_at=None):
    if amount <= 0:
        return None
    return CashboxTransaction.objects.create(
        shop=shop,
        direction=direction,
        source=source,
        payment_method=check_method(method),
        amount=amount,
        reference_id=reference_id,
        note=note[:255],
        occurred_at=occurred_at or timezone.now(),
        created_by=user,
    )


def get_or_create_customer(shop, phone, name="", address="") -> Customer | None:
    phone = normalize_phone(phone)
    if not phone:
        return None
    customer = Customer.objects.filter(shop=shop, phone=phone, is_deleted=False).first()
    if customer:
        return customer
    return Customer.objects.create(
        shop=shop, phone=phone, full_name=(name or "").strip() or phone, address=(address or "").strip()[:255]
    )


def _list_prices(product, unit, wholesale: bool) -> list[Decimal]:
    """Mahsulotning tanlangan birlikdagi rasmiy narxlari (birinchisi asosiy)."""
    multiplier, override = Decimal("1"), None
    if unit.id != product.base_unit_id:
        conv = product.unit_conversions.filter(from_unit=unit, is_deleted=False).first()
        if not conv:
            raise BusinessError(f"'{product.name}' uchun '{unit.short_name}' birligi sozlanmagan.")
        multiplier, override = conv.multiplier_to_base, conv.sell_price_override
    retail = override if override is not None else product.sell_price * multiplier
    prices = [retail.quantize(MONEY)]
    if wholesale and product.wholesale_price is not None:
        prices.insert(0, (product.wholesale_price * multiplier).quantize(MONEY))
    return prices


def _price_is_allowed(product, unit, price, prices, offline) -> bool:
    if price >= min(prices):
        return True
    if not offline or unit.id != product.base_unit_id:
        return False
    # Telefon offline bo'lganda eski narxda sotgan bo'lishi mumkin
    since = timezone.now() - timedelta(days=30)
    return PriceHistory.objects.filter(product=product, created_at__gte=since, old_sell_price__lte=price).exists()


def _resolve_payments(payment_type, net, paid_amount, payments) -> tuple[Decimal, Decimal]:
    if payments:
        cash = card = ZERO
        for row in payments:
            amount = to_decimal(row.get("amount"), "To'lov summasi", minimum=0, quant=MONEY)
            if check_method(row.get("method")) == "CARD":
                card += amount
            else:
                cash += amount
    elif payment_type == "CASH":
        cash, card = net, ZERO
    elif payment_type == "CARD":
        cash, card = ZERO, net
    else:
        cash, card = to_decimal(paid_amount, "To'langan summa", minimum=0, quant=MONEY), ZERO
    if cash + card > net:
        raise BusinessError("To'langan summa savdo summasidan katta.")
    if payment_type in ("CASH", "CARD", "SPLIT") and cash + card != net:
        raise BusinessError("To'lovlar yig'indisi savdo summasiga teng emas.")
    return cash, card


@transaction.atomic
def create_sale(
    *,
    shop,
    user,
    items,
    payment_type="CASH",
    discount_amount=0,
    paid_amount=0,
    payments=None,
    customer=None,
    customer_name="",
    customer_phone="",
    customer_address="",
    due_date=None,
    note="",
    sold_at=None,
    client_uuid=None,
    debt_client_uuid=None,
    offline=False,
) -> Sale:
    """
    items: [{"product": Product, "unit": Unit|None, "quantity": ..., "unit_price": ...|None}]
    offline=True: savdo allaqachon do'konda bo'lib o'tgan, shuning uchun qoldiq yetmasa ham
    qabul qilinadi va audit jurnaliga ogohlantirish yoziladi.
    """
    lock_shop(shop.pk)
    if not items:
        raise BusinessError("Kamida bitta mahsulot qo'shing.")
    if payment_type not in dict(Sale.PAYMENT_TYPE_CHOICES):
        raise BusinessError("To'lov turi noto'g'ri.")
    if customer and customer.shop_id != shop.id:
        raise BusinessError("Mijoz topilmadi.")
    customer = customer or get_or_create_customer(shop, customer_phone, customer_name, customer_address)
    address = (customer_address or "").strip()[:255]
    if customer and address and not customer.address:
        customer.address = address
        customer.save(update_fields=["address"])
    can_discount = user_can(user, "can_give_discount")
    sold_at = parse_client_datetime(sold_at)

    ids = {item["product"].id for item in items}
    locked = {p.id: p for p in Product.objects.select_for_update().filter(shop=shop, id__in=ids).order_by("id")}
    if len(locked) != len(ids):
        raise BusinessError("Savdo mahsuloti topilmadi.")

    lines, needed = [], {}
    total = cost = ZERO
    for item in items:
        product = locked[item["product"].id]
        if product.is_deleted and not offline:
            raise BusinessError(f"'{product.name}' o'chirilgan mahsulot.")
        unit = item.get("unit") or product.base_unit
        qty = to_decimal(item.get("quantity"), "Miqdor", positive=True, quant=QTY)
        base_qty = product.convert_to_base_qty(qty, unit).quantize(QTY)
        prices = _list_prices(product, unit, bool(customer and customer.price_type == "WHOLESALE"))
        raw_price = item.get("unit_price")
        price = prices[0] if raw_price in (None, "") else to_decimal(raw_price, "Narx", minimum=0, quant=MONEY)
        if not can_discount and not _price_is_allowed(product, unit, price, prices, offline):
            raise BusinessError(f"'{product.name}' narxini tushirishga ruxsatingiz yo'q.")
        subtotal = (qty * price).quantize(MONEY)
        total += subtotal
        cost += (base_qty * product.cost_price).quantize(MONEY)
        needed[product.id] = needed.get(product.id, ZERO) + base_qty
        lines.append((product, unit, qty, base_qty, price, subtotal))

    shortages = [
        f"{locked[pid].name} (qoldiq: {locked[pid].stock_qty:g}, kerak: {qty:g})"
        for pid, qty in needed.items()
        if locked[pid].stock_qty < qty
    ]
    if shortages and not offline and not shop.allow_negative_stock:
        raise BusinessError("Omborda yetarli emas: " + ", ".join(shortages))

    discount = to_decimal(discount_amount, "Chegirma", minimum=0, quant=MONEY)
    if discount > total:
        raise BusinessError("Chegirma savdo summasidan katta.")
    if discount > 0 and not can_discount:
        raise BusinessError("Chegirma berishga ruxsatingiz yo'q.")
    net = total - discount
    cash, card = _resolve_payments(payment_type, net, paid_amount, payments)
    paid = cash + card
    debt = net - paid

    if debt > 0:
        if not customer:
            raise BusinessError("Nasiya savdo uchun mijoz ismi va to'g'ri telefon raqami shart.")
        if not user_can(user, "can_manage_nasiya"):
            raise BusinessError("Nasiyaga sotishga ruxsatingiz yo'q.")
        payment_type = "MIXED" if paid > 0 else "NASIYA"
    else:
        payment_type = "SPLIT" if cash > 0 and card > 0 else ("CARD" if card > 0 else "CASH")

    over_limit = False
    if debt > 0 and customer.credit_limit > 0:
        current = customer.debts.filter(is_deleted=False).exclude(status__in=["PAID", "CANCELLED"]).aggregate(
            s=Sum("remaining_amount")
        )["s"] or ZERO
        over_limit = current + debt > customer.credit_limit
        if over_limit and not offline:
            raise BusinessError(
                f"{customer.full_name} uchun nasiya limiti oshib ketadi (limit: {customer.credit_limit:g}, hozirgi qarz: {current:g})."
            )

    extra = {"client_uuid": client_uuid} if client_uuid else {}
    sale = Sale.objects.create(
        shop=shop,
        customer=customer,
        payment_type=payment_type,
        total_amount=total,
        discount_amount=discount,
        paid_amount=paid,
        paid_cash=cash,
        paid_card=card,
        debt_amount=debt,
        total_cost=cost,
        note=(note or "")[:255],
        sold_by=user,
        sold_at=sold_at,
        **extra,
    )
    summaries = []
    for product, unit, qty, base_qty, price, subtotal in lines:
        SaleItem.objects.create(
            shop=shop,
            sale=sale,
            product=product,
            unit=unit,
            quantity=qty,
            base_quantity=base_qty,
            unit_price=price,
            cost_price_snapshot=product.cost_price,
            subtotal=subtotal,
        )
        StockMovement.record(
            shop=shop,
            product=product,
            movement_type="SALE",
            delta_qty_base=-base_qty,
            unit=unit,
            input_qty=qty,
            reference_id=f"SALE-{sale.id}",
            note=f"Savdo #{sale.id}",
            created_by=user,
        )
        summaries.append(f"{product.name} ({qty.normalize():f} {unit.short_name})")

    for method, amount in (("CASH", cash), ("CARD", card)):
        record_cash(
            shop=shop, user=user, direction="IN", source="SALE", method=method, amount=amount,
            reference_id=f"SALE-{sale.id}", note=f"Savdo #{sale.id}", occurred_at=sold_at,
        )

    if debt > 0:
        from apps.nasiya.services import create_debt_with_sms_schedule

        create_debt_with_sms_schedule(
            shop=shop,
            customer=customer,
            sale=sale,
            total_amount=net,
            initial_payment=paid,
            due_date=due_date or (timezone.localdate(sold_at) + timedelta(days=30)),
            issued_date=timezone.localdate(sold_at),
            items_summary=", ".join(summaries),
            note=note or "",
            created_by=user,
            client_uuid=debt_client_uuid,
        )

    if shortages or over_limit:
        problem = "qoldiq yetmagan: " + ", ".join(shortages) if shortages else "nasiya limiti oshgan"
        log_audit(
            shop=shop, user=user, action="UPDATE", entity_type="Sale", entity_id=sale.id,
            summary=f"DIQQAT! Savdo #{sale.id}: {problem}",
        )
    from apps.telegram_bot.alerts import notify_sale_alerts

    transaction.on_commit(lambda s=sale: notify_sale_alerts(s))
    return sale


@transaction.atomic
def create_return(*, sale, user, items=None, reason="", refund_method=None, client_uuid=None) -> SaleReturn:
    """
    items: [{"sale_item": id, "quantity": ...}] yoki None (qolgan hammasi).
    Qaytarilgan summa avval nasiya qarzini kamaytiradi, ortgani mijozga qaytariladi.
    """
    lock_shop(sale.shop_id)
    sale = Sale.objects.select_for_update().get(pk=sale.pk)
    if sale.is_returned:
        raise BusinessError("Bu savdo allaqachon to'liq qaytarilgan.")
    sale_items = {i.id: i for i in sale.items.select_for_update().select_related("product", "unit")}

    wanted = {}
    if items is None:
        wanted = {i.id: i.quantity - i.returned_quantity for i in sale_items.values() if i.quantity > i.returned_quantity}
    else:
        for row in items:
            item = sale_items.get(int(row.get("sale_item") or 0))
            if not item:
                raise BusinessError("Savdo qatori topilmadi.")
            wanted[item.id] = wanted.get(item.id, ZERO) + to_decimal(
                row.get("quantity"), "Qaytarish miqdori", positive=True, quant=QTY
            )
    if not wanted:
        raise BusinessError("Qaytariladigan mahsulot tanlanmagan.")

    net = sale.total_amount - sale.discount_amount
    ratio = net / sale.total_amount if sale.total_amount else ZERO
    extra = {"client_uuid": client_uuid} if client_uuid else {}
    ret = SaleReturn.objects.create(
        shop=sale.shop, sale=sale, amount=ZERO, reason=(reason or "Mijoz tomonidan qaytarildi")[:255], created_by=user, **extra
    )

    amount = cost = ZERO
    for item_id, qty in wanted.items():
        item = sale_items[item_id]
        if qty > item.quantity - item.returned_quantity:
            raise BusinessError(f"'{item.product.name}' uchun ko'pi bilan {item.quantity - item.returned_quantity:g} qaytarish mumkin.")
        before = (item.base_quantity * item.returned_quantity / item.quantity).quantize(QTY)
        item.returned_quantity += qty
        base_qty = (item.base_quantity * item.returned_quantity / item.quantity).quantize(QTY) - before
        line = (item.subtotal * qty / item.quantity * ratio).quantize(MONEY)
        amount += line
        cost += (base_qty * item.cost_price_snapshot).quantize(MONEY)
        item.save(update_fields=["returned_quantity"])
        SaleReturnItem.objects.create(shop=sale.shop, sale_return=ret, sale_item=item, quantity=qty, amount=line)
        StockMovement.record(
            shop=sale.shop, product=item.product, movement_type="RETURN", delta_qty_base=base_qty, unit=item.unit,
            input_qty=qty, reference_id=f"RET-SALE-{sale.id}", note=ret.reason, created_by=user,
        )

    fully = all(i.returned_quantity >= i.quantity for i in sale_items.values())
    outstanding = net - sale.returned_amount
    amount = outstanding if fully else min(amount, outstanding)

    debt_reduced = ZERO
    if hasattr(sale, "debt"):
        from apps.nasiya.services import reduce_debt_for_return

        debt_reduced = reduce_debt_for_return(sale.debt, amount, cancelled=fully)
    refund = amount - debt_reduced
    method = check_method(refund_method or ("CARD" if sale.paid_card > sale.paid_cash else "CASH"))

    ret.amount, ret.cost_amount, ret.debt_reduced = amount, cost, debt_reduced
    ret.refund_amount, ret.refund_method = refund, method
    ret.save()
    sale.returned_amount += amount
    sale.is_returned = fully
    sale.returned_at = ret.occurred_at
    sale.return_reason = ret.reason
    sale.save(update_fields=["returned_amount", "is_returned", "returned_at", "return_reason"])
    record_cash(
        shop=sale.shop, user=user, direction="OUT", source="RETURN", method=method, amount=refund,
        reference_id=f"RET-SALE-{sale.id}", note=f"Savdo #{sale.id} qaytarildi: {ret.reason}",
    )
    kind = "to'liq" if fully else "qisman"
    log_audit(
        shop=sale.shop, user=user, action="UPDATE", entity_type="Sale", entity_id=sale.id,
        summary=f"Savdo #{sale.id} {kind} qaytarildi: {amount:g} ({ret.reason})",
    )
    from apps.telegram_bot.alerts import notify_return_alert

    transaction.on_commit(lambda r=ret: notify_return_alert(r))
    return ret


@transaction.atomic
def create_expense(*, shop, user, category, amount, payment_method="CASH", note="", occurred_at=None, client_uuid=None):
    lock_shop(shop.pk)
    if category not in dict(Expense.CATEGORY_CHOICES):
        raise BusinessError("Xarajat turi noto'g'ri.")
    extra = {"client_uuid": client_uuid} if client_uuid else {}
    expense = Expense.objects.create(
        shop=shop,
        category=category,
        amount=to_decimal(amount, "Xarajat summasi", positive=True, quant=MONEY),
        payment_method=check_method(payment_method),
        note=(note or "")[:255],
        occurred_at=parse_client_datetime(occurred_at),
        created_by=user,
        **extra,
    )
    record_cash(
        shop=shop, user=user, direction="OUT", source="EXPENSE", method=expense.payment_method, amount=expense.amount,
        reference_id=f"EXP-{expense.id}", note=f"{expense.get_category_display()}: {expense.note}",
        occurred_at=expense.occurred_at,
    )
    from apps.telegram_bot.alerts import notify_cash_out_alert

    transaction.on_commit(
        lambda e=expense: notify_cash_out_alert(
            e.shop, e.created_by, e.amount, e.payment_method, f"{e.get_category_display()}: {e.note}", kind="Xarajat"
        )
    )
    return expense


@transaction.atomic
def create_manual_cash(*, shop, user, direction, amount, payment_method="CASH", note="", occurred_at=None):
    lock_shop(shop.pk)
    if direction not in ("IN", "OUT"):
        raise BusinessError("Yo'nalish noto'g'ri.")
    tx = record_cash(
        shop=shop, user=user, direction=direction, source="MANUAL", method=payment_method,
        amount=to_decimal(amount, "Summa", positive=True, quant=MONEY),
        note=note or "Qo'lda kiritilgan", occurred_at=parse_client_datetime(occurred_at),
    )
    if direction == "OUT":
        from apps.telegram_bot.alerts import notify_cash_out_alert

        transaction.on_commit(
            lambda t=tx: notify_cash_out_alert(t.shop, user, t.amount, t.payment_method, t.note, kind="Kassadan pul olish")
        )
    return tx


def reverse_cash(*, shop, user, reference_id, note):
    """Bekor qilingan hujjatning kassadagi izini o'chirmasdan, teskari yozuv bilan qoplaydi."""
    for tx in CashboxTransaction.objects.filter(shop=shop, reference_id=reference_id, is_deleted=False):
        record_cash(
            shop=shop, user=user, direction="IN" if tx.direction == "OUT" else "OUT", source=tx.source,
            method=tx.payment_method, amount=tx.amount, reference_id=f"VOID-{reference_id}", note=note,
        )


def shift_cash_totals(shift: CashShift, until=None) -> dict:
    qs = CashboxTransaction.objects.filter(
        shop=shift.shop, created_by=shift.user, is_deleted=False, occurred_at__gte=shift.opened_at,
        occurred_at__lte=until or shift.closed_at or timezone.now(),
    )
    agg = qs.aggregate(
        cash_in=Sum("amount", filter=Q(direction="IN", payment_method="CASH")),
        cash_out=Sum("amount", filter=Q(direction="OUT", payment_method="CASH")),
        card_in=Sum("amount", filter=Q(direction="IN", payment_method="CARD")),
    )
    result = {key: value or ZERO for key, value in agg.items()}
    result["expected_cash"] = shift.opening_cash + result["cash_in"] - result["cash_out"]
    return result


@transaction.atomic
def open_shift(*, shop, user, opening_cash=0, opened_at=None, client_uuid=None) -> CashShift:
    lock_shop(shop.pk)
    if CashShift.objects.filter(shop=shop, user=user, closed_at__isnull=True, is_deleted=False).exists():
        raise BusinessError("Sizda ochiq smena bor. Avval uni yoping.")
    extra = {"client_uuid": client_uuid} if client_uuid else {}
    return CashShift.objects.create(
        shop=shop, user=user, opened_at=parse_client_datetime(opened_at),
        opening_cash=to_decimal(opening_cash, "Boshlang'ich naqd pul", minimum=0, quant=MONEY), **extra,
    )


@transaction.atomic
def close_shift(*, shift: CashShift, user, counted_cash, note="", closed_at=None) -> CashShift:
    lock_shop(shift.shop_id)
    shift = CashShift.objects.select_for_update().get(pk=shift.pk)
    if shift.closed_at:
        raise BusinessError("Smena allaqachon yopilgan.")
    shift.closed_at = max(parse_client_datetime(closed_at), shift.opened_at)
    shift.counted_cash = to_decimal(counted_cash, "Sanalgan pul", minimum=0, quant=MONEY)
    shift.expected_cash = shift_cash_totals(shift)["expected_cash"]
    shift.difference = shift.counted_cash - shift.expected_cash
    shift.note = (note or "")[:255]
    shift.save()
    if shift.difference:
        log_audit(
            shop=shift.shop, user=user, action="UPDATE", entity_type="CashShift", entity_id=shift.id,
            summary=f"Smena farqi: {shift.user.full_name} {shift.difference:+g}",
        )
    return shift


@transaction.atomic
def create_quote(
    *,
    shop,
    user,
    items,
    is_reserved: bool = False,
    discount_amount=0,
    customer=None,
    customer_name="",
    customer_phone="",
    valid_until=None,
    note="",
    client_uuid=None,
) -> Quote:
    """Smeta yoki ombor bronli Zakaz yaratadi."""
    lock_shop(shop.pk)
    if not items:
        raise BusinessError("Kamida bitta mahsulot kiriting.")
    if customer and customer.shop_id != shop.id:
        raise BusinessError("Mijoz topilmadi.")
    if not customer and customer_phone:
        customer = get_or_create_customer(shop, customer_phone, customer_name)

    discount = to_decimal(discount_amount or 0, "Chegirma", minimum=0, quant=MONEY)
    if discount > 0 and not user_can(user, "can_give_discount"):
        raise BusinessError("Chegirma berishga ruxsatingiz yo'q.")

    eff_valid = valid_until or (timezone.localdate() + timedelta(days=3))
    extra = {"client_uuid": client_uuid} if client_uuid else {}
    quote = Quote.objects.create(
        shop=shop,
        customer=customer,
        customer_name=(customer_name or (customer.full_name if customer else "")).strip()[:150],
        customer_phone=(normalize_phone(customer_phone) if customer_phone else (customer.phone if customer else "")),
        is_reserved=bool(is_reserved),
        status="RESERVED" if is_reserved else "OPEN",
        valid_until=eff_valid,
        discount_amount=discount,
        note=(note or "")[:255],
        created_by=user,
        **extra,
    )

    wholesale = bool(customer and customer.price_type == "WHOLESALE")
    total = ZERO
    for row in items:
        product = Product.objects.select_for_update().filter(pk=row["product"].pk, shop=shop, is_deleted=False).first()
        if not product:
            raise BusinessError("Smeta mahsuloti topilmadi.")
        unit = row.get("unit") or product.base_unit
        qty = to_decimal(row.get("quantity"), "Miqdor", positive=True, quant=QTY)
        base_qty = product.convert_to_base_qty(qty, unit).quantize(QTY)
        prices = _list_prices(product, unit, wholesale)
        raw_price = row.get("unit_price")
        unit_price = prices[0] if raw_price is None else to_decimal(raw_price, "Narx", minimum=0, quant=MONEY)
        if not user_can(user, "can_give_discount") and unit_price < min(prices):
            raise BusinessError(f"'{product.name}' narxini pasaytirishga ruxsatingiz yo'q.")

        if is_reserved and not shop.allow_negative_stock and product.stock_qty < base_qty:
            raise BusinessError(
                f"Bron uchun '{product.name}' qoldig'i yetarli emas ({product.stock_qty:g} {product.base_unit.short_name})."
            )

        subtotal = (qty * unit_price).quantize(MONEY)
        total += subtotal
        QuoteItem.objects.create(
            shop=shop,
            quote=quote,
            product=product,
            unit=unit,
            quantity=qty,
            base_quantity=base_qty,
            unit_price=unit_price,
            subtotal=subtotal,
        )
        if is_reserved:
            StockMovement.record(
                shop=shop,
                product=product,
                movement_type="RESERVE",
                delta_qty_base=-base_qty,
                unit=unit,
                input_qty=qty,
                reference_id=f"QUOTE-{quote.id}",
                note=f"Bron: {quote.customer_name or 'Mijoz'}",
                created_by=user,
            )

    if discount > total:
        raise BusinessError("Chegirma smeta summasidan katta.")
    quote.total_amount = total
    quote.save(update_fields=["total_amount"])
    log_audit(
        shop=shop,
        user=user,
        action="CREATE",
        entity_type="Quote",
        entity_id=quote.id,
        summary=f"{'Bron' if is_reserved else 'Smeta'} #{quote.id}: {quote.customer_name or 'Mijoz'} ({total:g})",
    )
    return quote


@transaction.atomic
def cancel_quote(*, quote: Quote, user) -> Quote:
    lock_shop(quote.shop_id)
    quote = Quote.objects.select_for_update().get(pk=quote.pk)
    if quote.status in ("CONVERTED", "CANCELLED"):
        raise BusinessError("Bu smeta allaqachon yopilgan yoki bekor qilingan.")
    if quote.is_reserved:
        for item in quote.items.select_related("product", "unit"):
            StockMovement.record(
                shop=quote.shop,
                product=item.product,
                movement_type="RESERVE_RELEASE",
                delta_qty_base=item.base_quantity,
                unit=item.unit,
                input_qty=item.quantity,
                reference_id=f"QUOTE-{quote.id}",
                note=f"Bron bekor qilindi (#{quote.id})",
                created_by=user,
            )
    quote.status = "CANCELLED"
    quote.save(update_fields=["status"])
    log_audit(
        shop=quote.shop,
        user=user,
        action="UPDATE",
        entity_type="Quote",
        entity_id=quote.id,
        summary=f"Smeta #{quote.id} bekor qilindi",
    )
    return quote


@transaction.atomic
def convert_quote_to_sale(
    *,
    quote: Quote,
    user,
    payment_type="CASH",
    paid_amount=0,
    payments=None,
    due_date=None,
    note="",
    customer_address="",
) -> Sale:
    """Smeta yoki Bronni 1 bosishda haqiqiy Savdoga aylantiradi (bron bo'lsa qoldiqni qayta hisoblab yechadi)."""
    lock_shop(quote.shop_id)
    quote = Quote.objects.select_for_update().get(pk=quote.pk)
    if quote.status in ("CONVERTED", "CANCELLED"):
        raise BusinessError("Bu smetani savdoga aylantirib bo'lmaydi.")

    q_items = list(quote.items.select_related("product", "unit"))
    if not q_items:
        raise BusinessError("Smetada mahsulot yo'q.")

    # Agar avval bron qilingan bo'lsa, avval bronni bo'shatamiz, so'ng create_sale uni SALE sifatida yechadi
    if quote.is_reserved:
        for item in q_items:
            StockMovement.record(
                shop=quote.shop,
                product=item.product,
                movement_type="RESERVE_RELEASE",
                delta_qty_base=item.base_quantity,
                unit=item.unit,
                input_qty=item.quantity,
                reference_id=f"QUOTE-{quote.id}",
                note=f"Smeta #{quote.id} savdoga o'tkazildi",
                created_by=user,
            )

    sale = create_sale(
        shop=quote.shop,
        user=user,
        items=[
            {"product": it.product, "unit": it.unit, "quantity": it.quantity, "unit_price": it.unit_price}
            for it in q_items
        ],
        payment_type=payment_type,
        discount_amount=quote.discount_amount,
        paid_amount=paid_amount,
        payments=payments,
        customer=quote.customer,
        customer_name=quote.customer_name,
        customer_phone=quote.customer_phone,
        customer_address=customer_address,
        due_date=due_date,
        note=note or quote.note or f"Smeta #{quote.id} asosida",
    )
    quote.status = "CONVERTED"
    quote.converted_sale = sale
    quote.save(update_fields=["status", "converted_sale"])
    return sale
