"""Mahsulotlarni Exceldan ommaviy yuklash."""
import io
import zipfile

from django.db import transaction
from openpyxl import Workbook, load_workbook
from openpyxl.utils.exceptions import InvalidFileException

from apps.common.exceptions import BusinessError
from apps.common.utils import MONEY, QTY, to_decimal
from apps.inventory.models import Category, Product, Unit
from apps.inventory.services import create_product, log_price_change, refresh_usd_prices

COLUMNS = ["Nomi", "Shtrix-kod", "Kategoriya", "Birlik", "Kelish narxi", "Sotish narxi", "Ulgurji narx", "Qoldiq", "Min qoldiq", "Joyi"]
MAX_ROWS = 5000
MAX_BYTES = 5 * 1024 * 1024


def build_template() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Mahsulotlar"
    ws.append(COLUMNS)
    ws.append(["Petlya GTV", "478001000001", "Petlyalar", "dona", 8500, 12000, 11000, 450, 50, "A-01"])
    for i, _ in enumerate(COLUMNS, start=1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = 18
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def _text(value) -> str:
    # Excel shtrix-kodni 478001000001.0 ko'rinishida berishi mumkin
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return "" if value is None else str(value).strip()


def import_products(*, shop, user, upload) -> dict:
    if upload.size > MAX_BYTES:
        raise BusinessError("Fayl hajmi 5 MB dan oshmasligi kerak.")
    try:
        ws = load_workbook(upload, read_only=True, data_only=True).active
        rows = ws.iter_rows(values_only=True)
        header = [_text(c).lower() for c in next(rows, [])]
    except (InvalidFileException, zipfile.BadZipFile, KeyError, OSError):
        raise BusinessError("Fayl .xlsx formatida emas yoki buzilgan.")
    index = {name: header.index(name.lower()) for name in COLUMNS if name.lower() in header}
    if "Nomi" not in index or "Sotish narxi" not in index:
        raise BusinessError("Jadvalda 'Nomi' va 'Sotish narxi' ustunlari bo'lishi shart. Shablondan foydalaning.")

    units = {u.short_name.lower(): u for u in Unit.objects.filter(shop=shop, is_deleted=False)}
    categories = {c.name.lower(): c for c in Category.objects.filter(shop=shop)}
    result = {"created": 0, "updated": 0, "errors": []}

    for number, row in enumerate(rows, start=2):
        if number > MAX_ROWS + 1:
            result["errors"].append(f"{MAX_ROWS} qatordan keyingilari o'qilmadi.")
            break

        def cell(name):
            i = index.get(name)
            return row[i] if i is not None and i < len(row) else None

        name = _text(cell("Nomi"))
        if not name:
            continue
        try:
            with transaction.atomic():
                unit = units.get((_text(cell("Birlik")) or "dona").lower())
                if not unit:
                    raise BusinessError(f"'{_text(cell('Birlik'))}' birligi topilmadi")
                category = None
                if cat_name := _text(cell("Kategoriya")):
                    category = categories.get(cat_name.lower())
                    if not category:
                        category = Category.objects.create(shop=shop, name=cat_name[:120])
                    elif category.is_deleted:
                        category.is_deleted = False
                        category.save()
                fields = {
                    "name": name[:200],
                    "sell_price": to_decimal(cell("Sotish narxi"), "Sotish narxi", minimum=0, quant=MONEY),
                }
                if cell("Kelish narxi") is not None:
                    fields["cost_price"] = to_decimal(cell("Kelish narxi"), "Kelish narxi", minimum=0, quant=MONEY)
                if cell("Ulgurji narx") is not None:
                    fields["wholesale_price"] = to_decimal(cell("Ulgurji narx"), "Ulgurji narx", minimum=0, quant=MONEY)
                if cell("Min qoldiq") is not None:
                    fields["min_stock"] = to_decimal(cell("Min qoldiq"), "Min qoldiq", minimum=0, quant=QTY)
                if category:
                    fields["category"] = category
                if _text(cell("Joyi")):
                    fields["warehouse_location"] = _text(cell("Joyi"))[:64]

                barcode = _text(cell("Shtrix-kod"))[:64]
                active = Product.objects.filter(shop=shop, is_deleted=False)
                product = active.filter(barcode=barcode).first() if barcode else active.filter(name__iexact=name).first()
                if product:
                    # Mavjud mahsulotning qoldig'iga tegilmaydi: u kirim yoki inventarizatsiya bilan o'zgaradi
                    old_cost, old_sell = product.cost_price, product.sell_price
                    changed = [k for k in ("cost_price", "sell_price", "wholesale_price") if k in fields and fields[k] != getattr(product, k)]
                    for key, value in fields.items():
                        setattr(product, key, value)
                    refresh_usd_prices(product, *changed)
                    product.save()
                    log_price_change(product, old_cost, old_sell, user)
                    outcome = "updated"
                else:
                    create_product(shop=shop, user=user, initial_stock=cell("Qoldiq"), barcode=barcode, base_unit=unit, **fields)
                    outcome = "created"
            result[outcome] += 1
            if category:
                categories[category.name.lower()] = category
        except BusinessError as exc:
            result["errors"].append(f"{number}-qator ({name}): {exc}")
    return result
