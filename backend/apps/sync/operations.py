"""Telefondan kelgan offline amallar. Har bir amal o'z ruxsatini tekshiradi."""
import uuid

from django.utils import timezone
from django.utils.dateparse import parse_date

from apps.audit.models import log_audit
from apps.common.exceptions import BusinessError
from apps.common.permissions import user_can
from apps.common.utils import MONEY, QTY, normalize_phone, parse_client_datetime, to_decimal
from apps.hr.models import Attendance
from apps.hr.views import calc_late_minutes, calc_worked_hours, is_late
from apps.inventory.barcodes import join_extra, normalize_barcode, split_extra
from apps.inventory.catalog import contribute_to_global_catalog, find_shop_product
from apps.inventory.models import Category, Product, Supplier, Unit
from apps.inventory.services import apply_usd_pricing, create_product, create_stock_in, log_price_change
from apps.nasiya.models import Debt
from apps.nasiya.services import apply_debt_payment
from apps.sales.models import CashShift, Customer
from apps.sales.services import close_shift, create_expense, create_manual_cash, create_quote, create_sale, open_shift


def parse_uuid(value) -> uuid.UUID | None:
    if not value:
        return None
    try:
        return uuid.UUID(str(value))
    except ValueError:
        raise BusinessError("Noto'g'ri UUID")


def resolve(model, shop, raw_id=None, raw_uuid=None):
    if raw_uuid:
        obj = model.objects.filter(shop=shop, client_uuid=parse_uuid(raw_uuid)).first()
        if obj:
            return obj
    return model.objects.filter(shop=shop, pk=raw_id).first() if raw_id else None


def required(payload, key, label) -> str:
    value = str(payload.get(key) or "").strip()
    if not value:
        raise BusinessError(f"{label} kiritilishi shart.")
    return value


def _resolve_items(shop, rows, extra_key):
    items = []
    for row in rows or []:
        product = resolve(Product, shop, row.get("product_id"), row.get("product_uuid"))
        if not product:
            raise BusinessError("Mahsulot serverda topilmadi.")
        unit = resolve(Unit, shop, row.get("unit_id"), row.get("unit_uuid"))
        items.append({"product": product, "unit": unit, "quantity": row.get("quantity"), extra_key: row.get(extra_key)})
    return items


def category_upsert(shop, user, op_uuid, p):
    obj, _ = Category.objects.update_or_create(
        shop=shop, client_uuid=op_uuid, defaults={"name": required(p, "name", "Kategoriya nomi"), "is_deleted": bool(p.get("is_deleted"))}
    )
    return obj.id


def supplier_upsert(shop, user, op_uuid, p):
    obj, _ = Supplier.objects.update_or_create(
        shop=shop,
        client_uuid=op_uuid,
        defaults={
            "name": required(p, "name", "Ta'minotchi nomi"),
            "phone": p.get("phone", ""),
            "company": p.get("company", ""),
            "note": p.get("note", ""),
        },
    )
    return obj.id


def customer_upsert(shop, user, op_uuid, p):
    phone = normalize_phone(p.get("phone"))
    if not phone:
        raise BusinessError("Mijoz telefon raqami noto'g'ri.")
    # Ikki telefonda offline yaratilgan bitta mijoz takrorlanmasin
    existing = Customer.objects.filter(shop=shop, client_uuid=op_uuid).first() or Customer.objects.filter(
        shop=shop, phone=phone, is_deleted=False
    ).first()
    customer = existing or Customer(shop=shop, client_uuid=op_uuid)
    customer.full_name = required(p, "full_name", "Mijoz ismi")
    customer.phone = phone
    customer.address = p.get("address", customer.address)
    customer.note = p.get("note", customer.note)
    if user_can(user, "can_give_discount"):
        if p.get("price_type") in ("RETAIL", "WHOLESALE"):
            customer.price_type = p["price_type"]
        if p.get("credit_limit") is not None:
            customer.credit_limit = to_decimal(p["credit_limit"], "Nasiya limiti", minimum=0, quant=MONEY)
    customer.save()
    return customer.id


def product_upsert(shop, user, op_uuid, p):
    product = Product.objects.filter(shop=shop, client_uuid=op_uuid).first()
    fields = {}
    for key, label in (("cost_price", "Kelish narxi"), ("sell_price", "Sotish narxi")):
        if p.get(key) is not None:
            fields[key] = to_decimal(p[key], label, minimum=0, quant=MONEY)
    if product and not user_can(user, "can_view_cost_price"):
        fields.pop("cost_price", None)
    if "wholesale_price" in p:
        raw = p["wholesale_price"]
        fields["wholesale_price"] = None if raw in (None, "") else to_decimal(raw, "Ulgurji narx", minimum=0, quant=MONEY)
    if p.get("price_currency") in ("UZS", "USD"):
        fields["price_currency"] = p["price_currency"]
    for key, label in (("cost_price_usd", "Kelish narxi ($)"), ("sell_price_usd", "Sotish narxi ($)"), ("wholesale_price_usd", "Ulgurji narx ($)")):
        if key in p:
            raw = p[key]
            fields[key] = None if raw in (None, "") else to_decimal(raw, label, minimum=0)
    if product and not user_can(user, "can_view_cost_price"):
        fields.pop("cost_price_usd", None)
    eff_curr = fields.get("price_currency", product.price_currency if product else "UZS")
    if eff_curr == "USD":
        merged_usd = {
            "price_currency": "USD",
            "cost_price_usd": fields.get("cost_price_usd", product.cost_price_usd if product else None),
            "sell_price_usd": fields.get("sell_price_usd", product.sell_price_usd if product else None),
            "wholesale_price_usd": fields.get("wholesale_price_usd", product.wholesale_price_usd if product else None),
        }
        apply_usd_pricing(shop, merged_usd)
        for k in ("cost_price", "sell_price", "wholesale_price"):
            if k in merged_usd:
                fields[k] = merged_usd[k]
    if p.get("min_stock") is not None:
        fields["min_stock"] = to_decimal(p["min_stock"], "Minimal qoldiq", minimum=0, quant=QTY)
    if "warehouse_location" in p:
        fields["warehouse_location"] = str(p["warehouse_location"] or "")[:64]
    if "expiry_date" in p:
        raw_exp = str(p["expiry_date"] or "").strip()
        fields["expiry_date"] = parse_date(raw_exp) if raw_exp else None
    if "is_quick_item" in p:
        fields["is_quick_item"] = bool(p["is_quick_item"])
    if "attributes_note" in p:
        fields["attributes_note"] = str(p["attributes_note"] or "")[:120]
    if "image_url" in p:
        fields["image_url"] = str(p["image_url"] or "").strip()[:500]
    if "category_id" in p or "category_uuid" in p:
        fields["category"] = resolve(Category, shop, p.get("category_id"), p.get("category_uuid"))
    if "name" in p or not product:
        fields["name"] = required(p, "name", "Mahsulot nomi")[:200]
    if "barcode" in p:
        barcode = normalize_barcode(p["barcode"])
        clash = find_shop_product(shop, barcode)
        if clash and clash.client_uuid != op_uuid:
            log_audit(
                shop=shop, user=user, action="UPDATE", entity_type="Product", entity_id=clash.id,
                summary=f"DIQQAT! {barcode} shtrix-kodi '{clash.name}'da bor, yangi mahsulotga yozilmadi",
            )
            barcode = ""
        fields["barcode"] = barcode
    if "extra_barcodes" in p:
        owners = {code: find_shop_product(shop, code) for code in split_extra(p["extra_barcodes"])}
        fields["extra_barcodes"] = join_extra([c for c, owner in owners.items() if not owner or owner.client_uuid == op_uuid])[:500]

    if product:
        # Qoldiq hech qachon to'g'ridan-to'g'ri yozilmaydi: uni StockMovement jurnali boshqaradi
        old_cost, old_sell = product.cost_price, product.sell_price
        for key, value in fields.items():
            setattr(product, key, value)
        if "is_deleted" in p:
            product.is_deleted = bool(p["is_deleted"])
        product.save()
        log_price_change(product, old_cost, old_sell, user)
        contribute_to_global_catalog(product)
        return product.id

    unit = resolve(Unit, shop, p.get("base_unit_id"), p.get("base_unit_uuid")) or Unit.objects.filter(
        shop=shop, short_name="dona"
    ).first()
    if not unit:
        raise BusinessError("O'lchov birligi topilmadi.")
    return create_product(
        shop=shop, user=user, client_uuid=op_uuid, base_unit=unit, initial_stock=p.get("initial_stock_qty", p.get("stock_qty", 0)), **fields
    ).id


def stock_in_create(shop, user, op_uuid, p):
    return create_stock_in(
        shop=shop,
        user=user,
        client_uuid=op_uuid,
        supplier=resolve(Supplier, shop, p.get("supplier_id"), p.get("supplier_uuid")),
        items=_resolve_items(shop, p.get("items"), "unit_cost"),
        paid_amount=p.get("paid_amount"),
        payment_method=p.get("payment_method", "CASH"),
        note=p.get("note", ""),
        occurred_at=p.get("occurred_at"),
    ).id


def sale_create(shop, user, op_uuid, p):
    return create_sale(
        shop=shop,
        user=user,
        client_uuid=op_uuid,
        items=_resolve_items(shop, p.get("items"), "unit_price"),
        payment_type=p.get("payment_type", "CASH"),
        discount_amount=p.get("discount_amount", 0),
        paid_amount=p.get("paid_amount", 0),
        payments=p.get("payments"),
        customer=resolve(Customer, shop, p.get("customer_id"), p.get("customer_uuid")),
        customer_name=p.get("customer_name", ""),
        customer_phone=p.get("customer_phone", ""),
        customer_address=p.get("customer_address", ""),
        due_date=parse_date(p["due_date"]) if p.get("due_date") else None,
        note=p.get("note", ""),
        sold_at=p.get("sold_at"),
        debt_client_uuid=parse_uuid(p.get("debt_client_uuid")),
        offline=True,
    ).id


def debt_payment_create(shop, user, op_uuid, p):
    debt = resolve(Debt, shop, p.get("debt_id"), p.get("debt_uuid"))
    if not debt:
        raise BusinessError("Nasiya topilmadi.")
    return apply_debt_payment(
        debt=debt, amount=p.get("amount"), payment_method=p.get("payment_method", "CASH"), note=p.get("note", ""),
        received_by=user, client_uuid=op_uuid, paid_at=p.get("paid_at"),
    ).id


def expense_create(shop, user, op_uuid, p):
    return create_expense(
        shop=shop, user=user, client_uuid=op_uuid, category=p.get("category", "OTHER"), amount=p.get("amount"),
        payment_method=p.get("payment_method", "CASH"), note=p.get("note", ""), occurred_at=p.get("occurred_at"),
    ).id


def cashbox_manual_create(shop, user, op_uuid, p):
    return create_manual_cash(
        shop=shop, user=user, direction=p.get("direction"), amount=p.get("amount"),
        payment_method=p.get("payment_method", "CASH"), note=p.get("note", ""), occurred_at=p.get("occurred_at"),
    ).id


def attendance_upsert(shop, user, op_uuid, p):
    date = parse_date(p["date"]) if p.get("date") else timezone.localdate()
    if not date or date > timezone.localdate():
        raise BusinessError("Davomat sanasi noto'g'ri.")
    check_in = parse_client_datetime(p["check_in"]) if p.get("check_in") else None
    check_out = parse_client_datetime(p["check_out"]) if p.get("check_out") else None
    att = Attendance.objects.filter(shop=shop, employee=user, date=date).first() or Attendance(shop=shop, employee=user, date=date)
    if att.is_approved:
        raise BusinessError("Tasdiqlangan davomatni o'zgartirib bo'lmaydi.")
    # Birinchi "keldi" vaqti saqlanadi: tugmani qayta bosish kechikishni o'chirmaydi
    att.check_in = min(filter(None, [att.check_in, check_in]), default=None)
    att.check_out = check_out or att.check_out
    # Kechikish va ishlangan soatni telefon emas, server hisoblaydi
    att.late_minutes = calc_late_minutes(user, shop, att.check_in) if att.check_in else 0
    att.status = "LATE" if is_late(att.late_minutes) else "PRESENT"
    att.worked_hours = calc_worked_hours(att.check_in, att.check_out)
    att.save()
    return att.id


def shift_open(shop, user, op_uuid, p):
    return open_shift(shop=shop, user=user, client_uuid=op_uuid, opening_cash=p.get("opening_cash", 0), opened_at=p.get("opened_at")).id


def shift_close(shop, user, op_uuid, p):
    shift = resolve(CashShift, shop, p.get("shift_id"), p.get("shift_uuid"))
    if not shift or shift.user_id != user.id:
        raise BusinessError("Smena topilmadi.")
    return close_shift(shift=shift, user=user, counted_cash=p.get("counted_cash"), note=p.get("note", ""), closed_at=p.get("closed_at")).id


def quote_create(shop, user, op_uuid, p):
    return create_quote(
        shop=shop,
        user=user,
        client_uuid=op_uuid,
        items=_resolve_items(shop, p.get("items"), "unit_price"),
        is_reserved=bool(p.get("is_reserved", False)),
        discount_amount=p.get("discount_amount", 0),
        customer=resolve(Customer, shop, p.get("customer_id"), p.get("customer_uuid")),
        customer_name=p.get("customer_name", ""),
        customer_phone=p.get("customer_phone", ""),
        valid_until=parse_date(p["valid_until"]) if p.get("valid_until") else None,
        note=p.get("note", ""),
    ).id


# amal turi -> (kerakli ruxsat, bajaruvchi). None - do'konning har bir faol a'zosi.
OPERATIONS = {
    "category_upsert": ("can_manage_products", category_upsert),
    "supplier_upsert": ("can_stock_in", supplier_upsert),
    "customer_upsert": ("can_sell", customer_upsert),
    "product_upsert": ("can_manage_products", product_upsert),
    "stock_in_create": ("can_stock_in", stock_in_create),
    "sale_create": ("can_sell", sale_create),
    "quote_create": ("can_sell", quote_create),
    "debt_payment_create": ("can_manage_nasiya", debt_payment_create),
    "expense_create": ("can_manage_expenses", expense_create),
    "cashbox_manual_create": ("can_manage_expenses", cashbox_manual_create),
    "attendance_upsert": (None, attendance_upsert),
    "shift_open": ("can_sell", shift_open),
    "shift_close": ("can_sell", shift_close),
}


def apply_operation(shop, user, op_type, op_uuid, payload):
    if op_type not in OPERATIONS:
        raise BusinessError(f"Noma'lum sync operatsiya turi: {op_type}")
    perm, handler = OPERATIONS[op_type]
    if perm and not user_can(user, perm):
        raise BusinessError("Bu amal uchun ruxsatingiz yo'q.")
    return handler(shop, user, op_uuid, payload)
