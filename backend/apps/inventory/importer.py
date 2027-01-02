"""Mahsulotlarni Exceldan ommaviy yuklash."""
import io
import zipfile

from django.db import transaction
from openpyxl import Workbook, load_workbook
from openpyxl.utils.exceptions import InvalidFileException

from apps.common.exceptions import BusinessError
from apps.common.utils import MONEY, QTY, to_decimal
from apps.inventory.catalog import contribute_to_global_catalog, find_shop_product
from apps.inventory.models import Category, Product, Unit
from apps.inventory.services import create_product, log_price_change, refresh_usd_prices

COLUMNS = ["Nomi", "Shtrix-kod", "Kategoriya", "Birlik", "Kelish narxi", "Sotish narxi", "Ulgurji narx", "Qoldiq", "Min qoldiq", "Joyi"]
COLUMN_ALIASES = {
    "Nomi": ["nomi", "номи", "наименование", "название", "товар", "mahsulot", "махсулот", "name", "product"],
    "Shtrix-kod": ["shtrix-kod", "shtrixkod", "штрих-код", "штрихкод", "баркод", "barcode", "код", "kod"],
    "Kategoriya": ["kategoriya", "категория", "гуруҳ", "гурух", "группа", "category"],
    "Birlik": ["birlik", "бирлик", "ед. изм.", "ед.изм.", "ед. изм", "ед", "единица", "ўлчов", "unit"],
    "Kelish narxi": ["kelish narxi", "келиш нархи", "цена закупки", "закуп", "закупочная", "таннарх", "tannarx", "cost"],
    "Sotish narxi": ["sotish narxi", "сотиш нархи", "цена продажи", "цена", "нарх", "narx", "price"],
    "Ulgurji narx": ["ulgurji narx", "улгуржи нарх", "оптовая цена", "опт", "опт цена", "wholesale"],
    "Qoldiq": ["qoldiq", "қолдиқ", "колдик", "остаток", "количество", "кол-во", "миқдор", "miqdor", "qty", "stock"],
    "Min qoldiq": ["min qoldiq", "мин қолдиқ", "мин колдик", "мин. остаток", "мин остаток", "min stock"],
    "Joyi": ["joyi", "жойи", "место", "ячейка", "полка", "омбор жойи", "location"],
}
MAX_ROWS = 5000
MAX_BYTES = 5 * 1024 * 1024

UNIT_ALIASES = {
    "metr": "m",
    "м": "m",
    "метр": "m",
    "litr": "l",
    "л": "l",
    "литр": "l",
    "kilogramm": "kg",
    "кг": "kg",
    "килограмм": "kg",
    "sht": "dona",
    "sht.": "dona",
    "шт": "dona",
    "шт.": "dona",
    "дона": "dona",
    "pach": "pachka",
    "пачка": "pachka",
    "упак": "pachka",
    "упак.": "pachka",
    "упаковка": "pachka",
    "коробка": "quti",
    "кор": "quti",
    "қути": "quti",
    "кути": "quti",
    "қутти": "quti",
    "пара": "juft",
    "пар": "juft",
    "жуфт": "juft",
    "компл": "komplekt",
    "компл.": "komplekt",
    "комплект": "komplekt",
    "рулон": "rulon",
    "лист": "list",
}


def build_template() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Mahsulotlar"
    ws.append(COLUMNS)
    ws.append(["Kran sharovoy 1/2", "478001000001", "Asosiy", "dona", 8500, 12000, 11000, 450, 50, "A-01"])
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


def _num(value):
    """Excel matn sifatida bergan '12 000', '12,000' yoki '1,5' raqamlarni tozalaydi."""
    if not isinstance(value, str):
        return value
    s = value.strip().replace("\u00a0", "").replace(" ", "")
    if not s:
        return None
    if "," in s and "." not in s:
        parts = s.split(",")
        if len(parts) > 1 and all(len(p) == 3 and p.isdigit() for p in parts[1:]):
            s = "".join(parts)
        else:
            s = s.replace(",", ".")
    elif "," in s and "." in s:
        s = s.replace(",", "")
    return s


def _resolve_unit(shop, raw_unit: str, units: dict[str, Unit]) -> Unit:
    raw = (raw_unit or "dona").strip()
    key = raw.lower()
    canonical = UNIT_ALIASES.get(key, key)
    unit = units.get(key) or units.get(canonical)
    if unit:
        if unit.is_deleted:
            unit.is_deleted = False
            unit.save(update_fields=["is_deleted", "sync_version", "updated_at"])
        return unit
    if len(canonical) > 20 or not any(ch.isalpha() for ch in canonical):
        raise BusinessError(f"'{raw}' noto'g'ri o'lchov birligi")
    display = canonical.capitalize()[:60]
    return Unit.objects.create(shop=shop, name=display, short_name=canonical[:20])


def import_products(*, shop, user, upload) -> dict:
    if upload.size > MAX_BYTES:
        raise BusinessError("Fayl hajmi 5 MB dan oshmasligi kerak.")
    try:
        wb = load_workbook(upload, read_only=True, data_only=True)
        ws = wb.active
        rows = ws.iter_rows(values_only=True)
        header = [_text(c).lower() for c in next(rows, [])]
    except (InvalidFileException, zipfile.BadZipFile, KeyError, OSError):
        raise BusinessError("Fayl .xlsx formatida emas yoki buzilgan.")

    try:
        index = {}
        for col_name in COLUMNS:
            for alias in COLUMN_ALIASES.get(col_name, [col_name.lower()]):
                if alias in header:
                    index[col_name] = header.index(alias)
                    break
        if "Nomi" not in index or "Sotish narxi" not in index:
            raise BusinessError("Jadvalda 'Nomi' (Наименование) va 'Sotish narxi' (Цена) ustunlari bo'lishi shart. Shablondan foydalaning.")

        units: dict[str, Unit] = {}
        for u in Unit.objects.filter(shop=shop):
            units[u.short_name.lower()] = u
            units.setdefault(u.name.lower(), u)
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
                    unit = _resolve_unit(shop, _text(cell("Birlik")), units)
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
                        "sell_price": to_decimal(_num(cell("Sotish narxi")), "Sotish narxi", minimum=0, quant=MONEY),
                    }
                    if cell("Kelish narxi") is not None and _text(cell("Kelish narxi")) != "":
                        fields["cost_price"] = to_decimal(_num(cell("Kelish narxi")), "Kelish narxi", minimum=0, quant=MONEY)
                    if cell("Ulgurji narx") is not None and _text(cell("Ulgurji narx")) != "":
                        fields["wholesale_price"] = to_decimal(_num(cell("Ulgurji narx")), "Ulgurji narx", minimum=0, quant=MONEY)
                    if cell("Min qoldiq") is not None and _text(cell("Min qoldiq")) != "":
                        fields["min_stock"] = to_decimal(_num(cell("Min qoldiq")), "Min qoldiq", minimum=0, quant=QTY)
                    if category:
                        fields["category"] = category
                    if _text(cell("Joyi")):
                        fields["warehouse_location"] = _text(cell("Joyi"))[:64]

                    barcode = _text(cell("Shtrix-kod"))[:64]
                    active = Product.objects.filter(shop=shop, is_deleted=False)
                    product = find_shop_product(shop, barcode) if barcode else active.filter(name__iexact=name).first()
                    if product:
                        # Mavjud mahsulotning qoldig'iga tegilmaydi: u kirim yoki inventarizatsiya bilan o'zgaradi
                        old_cost, old_sell = product.cost_price, product.sell_price
                        changed = [k for k in ("cost_price", "sell_price", "wholesale_price") if k in fields and fields[k] != getattr(product, k)]
                        for key, value in fields.items():
                            setattr(product, key, value)
                        refresh_usd_prices(product, *changed)
                        product.save()
                        contribute_to_global_catalog(product)
                        log_price_change(product, old_cost, old_sell, user)
                        outcome = "updated"
                    else:
                        create_product(shop=shop, user=user, initial_stock=_num(cell("Qoldiq")), barcode=barcode, base_unit=unit, **fields)
                        outcome = "created"
                result[outcome] += 1
                units[unit.short_name.lower()] = unit
                units.setdefault(unit.name.lower(), unit)
                if category:
                    categories[category.name.lower()] = category
            except BusinessError as exc:
                result["errors"].append(f"{number}-qator ({name}): {exc}")
        return result
    finally:
        wb.close()
