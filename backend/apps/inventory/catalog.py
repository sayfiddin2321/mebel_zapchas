"""
Shtrix-kod katalogi, qidirish tartibi:
1) Do'konning o'z mahsuloti
2) Umumiy baza (GlobalCatalogProduct): barcha do'konlar birga to'ldiradi
3) Soliq tasnifi (tasnif.soliq.uz)
4) Xalqaro ochiq bazalar: Open Food / Products / Beauty Facts
Tashqi manbadan topilgan tovar umumiy bazaga saqlanadi, keyingi safar internetga chiqilmaydi.
"""
from __future__ import annotations

import csv
import gzip
import io
import json
import logging
import re
import uuid
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests
from django.conf import settings
from django.core.cache import cache
from django.db import transaction
from django.db.models import Q
from django.utils.dateparse import parse_datetime

from apps.common.models import lock_shop
from apps.inventory import soliq
from apps.inventory.barcodes import (
    barcode_variants, ean13_with_check, is_public_barcode, join_extra, normalize_barcode, split_extra,
)
from apps.inventory.models import CatalogContribution, Category, GlobalCatalogProduct, Product, Unit

logger = logging.getLogger(__name__)

_OFF_HOSTS = (
    "world.openfoodfacts.org",
    "world.openproductsfacts.org",
    "world.openbeautyfacts.org",
    "world.openpetfoodfacts.org",
)
_OFF_FIELDS = "product_name,product_name_uz,product_name_ru,brands,quantity,categories_tags,image_front_small_url,image_front_url,image_url"
MISS_TTL = 24 * 3600
SYNC_PAGE = 2000
# Telefonga (internetsiz ishlash uchun) faqat do'kon sohasidagi tovarlar yuklanadi.
# Internet bor paytda skaner qilingan kod hamma sohadan topiladi.
SHOP_SECTORS = {
    "MARKET": ("FOOD", "HOUSE", ""),
    "BAZA": ("BUILD", "TECH", ""),
    "DOKON": ("WEAR", "TECH", "HOUSE", ""),
}
_MAIN_SECTOR = {"MARKET": "FOOD", "BAZA": "BUILD", "DOKON": ""}


def _name_key(name: str) -> str:
    return re.sub(r"\W+", "", name.lower())


def contribute_to_global_catalog(product: Product) -> None:
    """Do'kon saqlagan zavod shtrix-kodini umumiy bazaga qo'shadi. Xatosi do'konning o'z ishini to'xtatmaydi."""
    if product.is_deleted or not (product.name or "").strip():
        return
    for code in dict.fromkeys([normalize_barcode(product.barcode), *split_extra(product.extra_barcodes)]):
        if not is_public_barcode(code):
            continue
        try:
            with transaction.atomic():
                _contribute(product, code)
        except Exception:
            logger.warning("Umumiy bazaga qo'shilmadi: %s", code, exc_info=True)


def _contribute(product: Product, code: str) -> None:
    cat_name = (product.category.name if product.category_id else "")[:120]
    unit_short = product.base_unit.short_name[:20]
    name = product.name.strip()[:200]
    obj, _ = GlobalCatalogProduct.objects.get_or_create(
        barcode=code,
        defaults={"name": name, "category_name": cat_name, "unit_short": unit_short, "image_url": product.image_url, "source": "SHOP",
                  "sector": _MAIN_SECTOR.get(product.shop.shop_type, "")},
    )
    cache.delete(f"bc-miss:{code}")
    CatalogContribution.objects.update_or_create(
        catalog_product=obj, shop_id=product.shop_id, defaults={"name": name, "category_name": cat_name, "unit_short": unit_short}
    )
    votes = list(obj.contributions.all())
    GlobalCatalogProduct.objects.filter(pk=obj.pk).update(usage_count=max(1, len(votes)))

    changes = {}
    if product.image_url and not obj.image_url:
        changes["image_url"] = product.image_url
    if cat_name and not obj.category_name:
        changes["category_name"] = cat_name
    if obj.source not in GlobalCatalogProduct.TRUSTED_SOURCES:
        counts = Counter(_name_key(v.name) for v in votes)
        best = max(counts.values())
        # Teng bo'lsa birinchi kiritilgani qoladi. Xorijiy baza nomi kamida 2 ta do'kon bir xil yozsa almashadi
        winner = next(v for v in votes if counts[_name_key(v.name)] == best)
        if (obj.source == "SHOP" or best >= 2) and (obj.name != winner.name or obj.source != "SHOP"):
            changes.update(name=winner.name, unit_short=winner.unit_short, source="SHOP")
            if winner.category_name:
                changes["category_name"] = winner.category_name
    if changes:
        for key, value in changes.items():
            setattr(obj, key, value)
        obj.save(update_fields=[*changes, "updated_at"])


def _fetch_open_facts(host: str, code: str) -> dict | None:
    res = requests.get(
        f"https://{host}/api/v2/product/{code}.json", params={"fields": _OFF_FIELDS}, headers=soliq.HEADERS, timeout=4
    )
    if res.status_code == 404:
        return None
    res.raise_for_status()
    data = res.json()
    p = data.get("product") or {}
    raw_name = (p.get("product_name_uz") or p.get("product_name_ru") or p.get("product_name") or "").strip()
    if data.get("status") != 1 or not raw_name:
        return None
    brand = (p.get("brands") or "").split(",")[0].strip()
    qty = (p.get("quantity") or "").strip()
    name = raw_name
    if brand and len(brand) <= 30 and brand.lower() not in name.lower():
        name = f"{brand} {name}"
    if qty and qty.lower() not in name.lower():
        name = f"{name} {qty}"
    return {
        "barcode": code,
        "name": name[:200],
        # Xalqaro kategoriyalar inglizcha: do'kon o'zi tanlagani ma'qul
        "category_name": "",
        "unit_short": "dona",
        "image_url": (p.get("image_front_small_url") or p.get("image_front_url") or p.get("image_url") or "")[:500],
        "mxik_code": "",
    }


def _fetch_brocade(code: str) -> dict | None:
    """Brocade.io ochiq GTIN / EAN-13 katalogi (bepul, kalitsiz)."""
    res = requests.get(f"https://www.brocade.io/api/items/{code}", headers=soliq.HEADERS, timeout=3.5)
    if res.status_code == 404:
        return None
    res.raise_for_status()
    data = res.json() if res.content else {}
    raw_name = str(data.get("name") or "").strip()
    if not raw_name:
        return None
    brand = str(data.get("brand_name") or "").strip()
    size = str(data.get("size") or "").strip()
    name = raw_name
    if brand and len(brand) <= 30 and brand.lower() not in name.lower():
        name = f"{brand} {name}"
    if size and size.lower() not in name.lower():
        name = f"{name} {size}"
    return {
        "barcode": code,
        "name": name[:200],
        "category_name": "",
        "unit_short": "dona",
        "image_url": "",
        "mxik_code": "",
    }


def _fetch_upcitemdb(code: str) -> dict | None:
    """UPCitemdb — elektronika, kiyim, texnika, maishiy tovarlar (kuniga 100 bepul, topilgani abadiy saqlanadi)."""
    res = requests.get(
        "https://api.upcitemdb.com/prod/trial/lookup",
        params={"upc": code},
        headers=soliq.HEADERS,
        timeout=3.5,
    )
    if res.status_code == 404:
        return None
    res.raise_for_status()
    items = (res.json() or {}).get("items") or []
    if not items:
        return None
    it = items[0]
    raw_name = str(it.get("title") or "").strip()
    if not raw_name:
        return None
    brand = str(it.get("brand") or "").strip()
    name = raw_name
    if brand and len(brand) <= 30 and brand.lower() not in name.lower():
        name = f"{brand} {name}"
    images = it.get("images") or []
    img = str(images[0])[:500] if images and isinstance(images[0], str) else ""
    return {
        "barcode": code,
        "name": name[:200],
        "category_name": "",
        "unit_short": "dona",
        "image_url": img,
        "mxik_code": "",
    }


def fetch_external(code: str) -> GlobalCatalogProduct | None:
    """
    Bir-biri bilan urishmasdan qat'iy tartibda qidiradi:
    1) Soliq MXIK (O'zbekiston rasmiy)
    2) 4 ta OpenFacts (Food / Products / Beauty / PetFood) — parallel
    3) Brocade.io + UPCitemdb (elektronika / kiyim / xalqaro) — parallel (faqat oldingilarda topilmasa)
    Hamma manba aniq "yo'q" desagina 1 kunga eslab qolinadi; aloqa xatosi/429 da keshlanmaydi.
    """
    if cache.get(f"bc-miss:{code}"):
        return None

    def attempt(fn):
        try:
            return fn(), True
        except (requests.RequestException, ValueError) as exc:
            logger.info("Tashqi katalog javob bermadi: %s", type(exc).__name__)
            return None, False

    hit, answered = attempt(lambda: soliq.find_by_barcode(code))
    source = "SOLIQ"

    if not hit:
        off_jobs = [lambda host=host: _fetch_open_facts(host, code) for host in _OFF_HOSTS]
        with ThreadPoolExecutor(len(off_jobs)) as pool:
            rest = list(pool.map(attempt, off_jobs))
        source = "OPENFOODFACTS"
        hit = next((item for item, _ in rest if item), None)
        answered = answered and all(ok for _, ok in rest)

    if not hit:
        extra_jobs = [lambda: _fetch_brocade(code), lambda: _fetch_upcitemdb(code)]
        with ThreadPoolExecutor(len(extra_jobs)) as pool:
            extra = list(pool.map(attempt, extra_jobs))
        source = "OPENFOODFACTS"
        hit = next((item for item, _ in extra if item), None)
        answered = answered and all(ok for _, ok in extra)

    if not hit:
        if answered:
            cache.set(f"bc-miss:{code}", 1, MISS_TTL)
        return None
    values = {k: v for k, v in hit.items() if k != "barcode"}
    return GlobalCatalogProduct.objects.get_or_create(barcode=code, defaults={**values, "source": source})[0]


def find_shop_product(shop, raw_code):
    """Asosiy yoki qo'shimcha shtrix-kod bo'yicha do'konning o'z mahsuloti."""
    codes = barcode_variants(raw_code)
    if not codes:
        return None
    match = Q(barcode__in=codes)
    for code in codes:
        match |= Q(extra_barcodes__contains=f",{code},")
    return Product.objects.filter(match, shop=shop, is_deleted=False).select_related("base_unit", "category").first()


def lookup_barcode(shop, raw_code: str, allow_external: bool = True) -> dict:
    code = normalize_barcode(raw_code)
    if not code:
        return {"found": False, "source": "NONE"}

    own = find_shop_product(shop, raw_code)
    if own:
        return {
            "found": True,
            "in_shop": True,
            "source": "OWN_SHOP",
            "product_id": own.id,
            "product_uuid": str(own.client_uuid),
            "barcode": code,
            "name": own.name,
            "category_name": own.category.name if own.category else "",
            "category_id": own.category_id,
            "unit_short": own.base_unit.short_name,
            "image_url": own.image_url,
            "sell_price": float(own.sell_price),
            "stock_qty": float(own.stock_qty),
        }

    g = GlobalCatalogProduct.objects.filter(barcode=code).first()
    if not g and allow_external and is_public_barcode(code):
        g = fetch_external(code)
    if not g:
        return {"found": False, "in_shop": False, "source": "NONE", "barcode": code}

    # Do'kondagi mos kategoriya va birlikni ham topib beramiz
    matched_cat = None
    if g.category_name:
        cn_low = g.category_name.lower()
        matched_cat = next((c for c in Category.objects.filter(shop=shop, is_deleted=False) if c.name.lower() == cn_low), None)
    matched_unit = Unit.objects.filter(shop=shop, is_deleted=False, short_name__iexact=g.unit_short).first()
    return {
        "found": True,
        "in_shop": False,
        "source": g.source,
        "barcode": code,
        "name": g.name,
        "category_name": g.category_name,
        "category_id": matched_cat.id if matched_cat else None,
        "unit_short": matched_unit.short_name if matched_unit else g.unit_short,
        "image_url": g.image_url,
        "mxik_code": g.mxik_code,
        "shops_count": g.contributions.count(),
    }


def catalog_changes(cursor: str, shop_type: str = "") -> dict:
    """
    Telefonlar umumiy bazani bo'lib-bo'lib yuklab oladi, shunda internetsiz ham nom chiqadi.
    Do'kon turi almashgan bo'lsa (yoki birinchi yuklash) reset=True: telefon eski ro'yxatni tozalaydi.
    """
    qs = GlobalCatalogProduct.objects.order_by("updated_at", "id")
    if shop_type in SHOP_SECTORS:
        qs = qs.filter(sector__in=SHOP_SECTORS[shop_type])
    scope, _, position = (cursor or "").partition("~")
    reset = not position or scope != shop_type
    stamp, _, last_id = ("" if reset else position).partition("|")
    since = parse_datetime(stamp) if stamp else None
    if since and last_id.isdigit():
        qs = qs.filter(Q(updated_at__gt=since) | Q(updated_at=since, id__gt=int(last_id)))
    rows = list(qs[: SYNC_PAGE + 1])
    page = rows[:SYNC_PAGE]
    return {
        "items": [[g.barcode, g.name, g.category_name, g.unit_short, g.image_url, g.source] for g in page],
        "cursor": f"{shop_type}~{page[-1].updated_at.isoformat()}|{page[-1].id}" if page else ("" if reset else cursor),
        "reset": reset,
        "has_more": len(rows) > SYNC_PAGE,
    }


def save_uploaded_product_image(uploaded_file, request) -> str:
    ext = Path(getattr(uploaded_file, "name", "img.jpg")).suffix.lower()
    if ext not in (".jpg", ".jpeg", ".png", ".webp"):
        ext = ".jpg"
    rel_dir = Path("product_images")
    abs_dir = Path(settings.MEDIA_ROOT) / rel_dir
    abs_dir.mkdir(parents=True, exist_ok=True)
    fname = f"{uuid.uuid4().hex}{ext}"
    with open(abs_dir / fname, "wb") as out:
        for chunk in uploaded_file.chunks():
            out.write(chunk)
    rel_url = f"{settings.MEDIA_URL.rstrip('/')}/product_images/{fname}"
    return request.build_absolute_uri(rel_url)


def _plu_of(product: Product) -> str:
    return next((c for c in [product.barcode, *split_extra(product.extra_barcodes)] if c.isdigit() and len(c) <= 5), "")


@transaction.atomic
def assign_scale_plus(shop) -> list[tuple[str, Product]]:
    """Kilogrammli tovarlarga doimiy tarozi raqami (PLU) beradi va saqlaydi: kassa yorliqni shu raqamdan taniydi."""
    lock_shop(shop.pk)
    products = list(
        Product.objects.select_for_update(of=("self",))
        .filter(shop=shop, is_deleted=False, base_unit__short_name__iregex=r"^(kg|кг)$")
        .select_related("base_unit")
        .order_by("name", "id")
    )
    every = Product.objects.filter(shop=shop, is_deleted=False).values_list("barcode", "extra_barcodes")
    used = {int(c) for bc, extra in every for c in [bc, *split_extra(extra)] if c.isdigit() and len(c) <= 5}
    out, free = [], 1
    for p in products:
        plu = _plu_of(p)
        if not plu:
            while free in used:
                free += 1
            used.add(free)
            plu = str(free).zfill(5)
            if p.barcode:
                p.extra_barcodes = join_extra([*split_extra(p.extra_barcodes), plu])
            else:
                p.barcode = plu
            p.save(update_fields=["barcode", "extra_barcodes", "sync_version", "updated_at"])
        out.append((plu.zfill(5), p))
    return out


def build_scale_plu_csv(shop) -> bytes:
    """Rongta / Shtrix-M / Massa-K elektron tarozilari uchun PLU CSV fayli."""
    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";")
    writer.writerow(["PLU", "Mahsulot nomi", "Narxi (so'm/kg)", "Qoldiq (kg)", "Yaroqlilik muddati", "EAN-13 namuna (1 kg)"])
    for plu, p in assign_scale_plus(shop):
        writer.writerow([
            plu,
            p.name,
            int(round(p.sell_price)),
            float(p.stock_qty),
            p.expiry_date.isoformat() if p.expiry_date else "",
            ean13_with_check(f"22{plu}01000"),
        ])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def bulk_add(items: list[dict], source: str) -> int:
    """Faqat yangi kodlarni qo'shadi, bor tovarning nomiga tegmaydi."""
    before = GlobalCatalogProduct.objects.count()
    # Server har yonganda ham chaqiriladi: bor kodlar bazaga qayta yuborilmaydi
    known = set(GlobalCatalogProduct.objects.values_list("barcode", flat=True))
    GlobalCatalogProduct.objects.bulk_create(
        [GlobalCatalogProduct(**item, source=source) for item in items if item["barcode"] not in known],
        ignore_conflicts=True, batch_size=1000,
    )
    return GlobalCatalogProduct.objects.count() - before


def seed_uzbekistan_catalog() -> dict:
    """Soliq tasnifidan olingan boshlang'ich baza, so'ng do'konlarda oldin kiritilgan shtrix-kodlar."""
    with gzip.open(Path(__file__).parent / "data" / "starter_catalog.json.gz", "rt", encoding="utf-8") as f:
        rows = json.load(f)
    items = [
        {"barcode": b, "name": n, "category_name": c, "mxik_code": m, "sector": soliq.sector_of(m)} for b, n, c, m in rows
    ]
    created = bulk_add(items, "SOLIQ")
    done = set(CatalogContribution.objects.values_list("shop_id", "catalog_product__barcode"))
    for product in (
        Product.objects.filter(is_deleted=False).exclude(barcode="", extra_barcodes="").select_related("category", "base_unit").iterator()
    ):
        if (product.shop_id, normalize_barcode(product.barcode)) not in done:
            contribute_to_global_catalog(product)
    return {"created": created, "existing": len(items) - created, "total": GlobalCatalogProduct.objects.count()}


def build_global_catalog_template_xlsx() -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill

    wb = Workbook()
    ws = wb.active
    ws.title = "Shtrix-kodlar"
    headers = ["Shtrix-kod", "Nomi", "Kategoriya", "Birlik", "Rasm URL"]
    ws.append(headers)
    fill = PatternFill(start_color="0F766E", end_color="0F766E", fill_type="solid")
    font = Font(bold=True, color="FFFFFF")
    for col in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col)
        cell.fill = fill
        cell.font = font
    ws.append(["5449000000996", "Coca-Cola 330 ml", "Ichimliklar", "dona", ""])
    ws.append(["4780012960092", "Hydrolife Gazsiz 1.5 L", "Ichimliklar", "dona", ""])
    ws.append(["4607065001445", "Snickers 50.5 g", "Shirinliklar", "dona", ""])
    for col_letter, width in [("A", 18), ("B", 34), ("C", 20), ("D", 12), ("E", 42)]:
        ws.column_dimensions[col_letter].width = width
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def _normalize_header(h: str) -> str:
    s = str(h or "").strip().lower()
    s = re.sub(r"[^a-zа-яё0-9]+", "", s)
    return s


def import_global_catalog_excel(uploaded_file) -> dict:
    """Super Admin tomonidan .xlsx yoki .csv dan ommaviy shtrix-kod bazasini yuklash."""
    fname = (getattr(uploaded_file, "name", "") or "").lower()
    rows: list[list[str]] = []

    if fname.endswith(".csv"):
        raw = uploaded_file.read()
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("cp1251", "replace")
        delim = ";" if text.count(";") > text.count(",") else ","
        for r in csv.reader(io.StringIO(text), delimiter=delim):
            rows.append([str(c or "").strip() for c in r])
    else:
        from openpyxl import load_workbook

        wb = load_workbook(uploaded_file, read_only=True, data_only=True)
        ws = wb.active
        for r in ws.iter_rows(values_only=True):
            vals = []
            for v in r:
                if v is None:
                    vals.append("")
                elif isinstance(v, float) and v.is_integer():
                    vals.append(str(int(v)))
                else:
                    vals.append(str(v).strip())
            rows.append(vals)
        wb.close()

    if not rows:
        return {"created": 0, "updated": 0, "skipped": 0, "errors": ["Fayl bo'sh."]}

    header_row = [_normalize_header(c) for c in rows[0]]
    col_map: dict[str, int] = {}
    aliases = {
        "barcode": ("barcode", "shtrixkod", "shtrix", "штрихкод", "штрих", "код", "code", "ean", "ean13"),
        "name": ("name", "nomi", "mahsulot", "mahsulotnomi", "название", "наименование", "товар", "product"),
        "category": ("category", "categoryname", "kategoriya", "категория", "группа", "bolim"),
        "unit": ("unit", "unitshort", "birlik", "единица", "едизм"),
        "image_url": ("imageurl", "image", "rasm", "rasmurl", "фото", "картинка", "url"),
    }
    for idx, h in enumerate(header_row):
        for key, keys in aliases.items():
            if key not in col_map and any(k == h or k in h for k in keys):
                col_map[key] = idx

    # Agar header topilmasa, standart tartib: 0=barcode, 1=name, 2=category, 3=unit, 4=image_url
    start_row = 1
    if "barcode" not in col_map or "name" not in col_map:
        col_map = {"barcode": 0, "name": 1, "category": 2, "unit": 3, "image_url": 4}
        if re.fullmatch(r"\d{6,}", rows[0][0] if rows[0] else ""):
            start_row = 0

    created = 0
    updated = 0
    skipped = 0
    errors: list[str] = []

    def cell(r: list[str], key: str) -> str:
        idx = col_map.get(key)
        if idx is None or idx >= len(r):
            return ""
        return (r[idx] or "").strip()

    for line_no, r in enumerate(rows[start_row:], start=start_row + 1):
        if not any(r):
            continue
        barcode = normalize_barcode(cell(r, "barcode"))
        name = cell(r, "name")
        if not barcode or not name:
            skipped += 1
            if len(errors) < 10:
                errors.append(f"{line_no}-qator: shtrix-kod yoki nom bo'sh.")
            continue
        if not is_public_barcode(barcode):
            skipped += 1
            if len(errors) < 10:
                errors.append(f"{line_no}-qator: {barcode} haqiqiy zavod shtrix-kodi emas (raqami xato).")
            continue
        category_name = cell(r, "category")[:120]
        unit_short = (cell(r, "unit") or "dona")[:20]
        image_url = cell(r, "image_url")[:500]

        obj, was_created = GlobalCatalogProduct.objects.get_or_create(
            barcode=barcode[:64],
            defaults={
                "name": name[:200],
                "category_name": category_name,
                "unit_short": unit_short,
                "image_url": image_url,
                "source": "ADMIN",
            },
        )
        if was_created:
            created += 1
        else:
            changed = False
            if obj.name != name[:200]:
                obj.name = name[:200]
                changed = True
            if category_name and obj.category_name != category_name:
                obj.category_name = category_name
                changed = True
            if unit_short and obj.unit_short != unit_short:
                obj.unit_short = unit_short
                changed = True
            if image_url and obj.image_url != image_url:
                obj.image_url = image_url
                changed = True
            if changed:
                obj.source = "ADMIN"
                obj.save(update_fields=["name", "category_name", "unit_short", "image_url", "source", "updated_at"])
                updated += 1
            else:
                skipped += 1

    return {
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "total": GlobalCatalogProduct.objects.count(),
        "errors": errors,
    }
