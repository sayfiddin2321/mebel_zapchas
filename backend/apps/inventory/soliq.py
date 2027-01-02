"""
Soliq qo'mitasining ochiq MXIK tasnifi (tasnif.soliq.uz): O'zbekistonda sotiladigan tovarlarning
haqiqiy shtrix-kodi, o'zbekcha nomi va MXIK kodi. Kalit talab qilmaydi.
"""
import re

import requests

from apps.inventory.barcodes import is_public_barcode, normalize_barcode

API_URL = "https://tasnif.soliq.uz/api/cls-api/mxik/search/by-params"
HEADERS = {"User-Agent": "BarcodeCatalog/1.0", "Accept": "application/json"}
PAGE_SIZE = 100

# MXIK kodining birinchi 3 raqami tovar guruhi: undan tovar qaysi sohaga tegishli ekani bilinadi
_SECTOR_GROUPS = {
    "FOOD": "002 003 004 005 007 008 009 010 011 012 013 015 016 017 018 019 020 021 022 023 024",
    "HOUSE": "029 033 034 048 056 096",
    "MEDICINE": "030",
    "BUILD": "025 028 032 035 038 039 040 044 068 069 070 072 073 074 075 076 078 079 080 081 082 083 084 094",
    "WEAR": "014 042 043 050 051 052 053 054 055 057 058 059 060 061 062 063 064 065 066 067 071 095",
    "TECH": "027 031 037 049 085 086 087 088 089 090 091 092",
}
_SECTOR_BY_GROUP = {group: sector for sector, groups in _SECTOR_GROUPS.items() for group in groups.split()}


def sector_of(mxik_code: str) -> str:
    return _SECTOR_BY_GROUP.get((mxik_code or "")[:3], "")


def _clean(value) -> str:
    return " ".join(str(value or "").replace("\u2019", "'").replace("\u2018", "'").replace("`", "'").split())


def _pretty_brand(brand: str) -> str:
    return brand.title() if brand.isupper() and len(brand) > 4 else brand


def row_to_item(row: dict) -> dict | None:
    """'Tish pastasi Colgate TripleAction, 50 ml' ko'rinishidagi qisqa nom yasaydi."""
    barcode = normalize_barcode(row.get("internationalCode"))
    if not is_public_barcode(barcode):
        return None
    kind = re.sub(r"\s*\([^)]*\)", "", _clean(row.get("subPositionName"))).strip()
    brand = _pretty_brand(_clean(row.get("brandName")))
    detail = _clean(row.get("attributeName")).rstrip(".,; ")
    short_kind = kind if len(kind) <= 26 and not kind.startswith(("Boshqa", "Barcha", "Alkogolsiz")) else ""
    if not brand and not detail:
        return None
    head = " ".join(x for x in (short_kind or ("" if brand else kind), brand) if x)
    name = f"{head} {detail}".strip() if short_kind and not brand else ", ".join(x for x in (head, detail) if x)
    return {
        "barcode": barcode,
        "name": name[:200],
        "category_name": kind[:120],
        "unit_short": "dona",
        "image_url": "",
        "mxik_code": _clean(row.get("mxikCode"))[:20],
        "sector": sector_of(_clean(row.get("mxikCode"))),
    }


def _request(timeout=5, **params) -> dict:
    res = requests.get(API_URL, params={"lang": "uz_latn", "page": 0, "size": 5, **params}, headers=HEADERS, timeout=timeout)
    res.raise_for_status()
    return res.json().get("data") or {}


def find_by_barcode(code: str) -> dict | None:
    """Topilmasa None. Aloqa xatosi requests.RequestException / ValueError bo'lib chiqadi."""
    for row in _request(gtin=code).get("content") or []:
        item = row_to_item(row)
        if item and item["barcode"] == code:
            return item
    return None


def search_by_text(text: str, max_pages: int = 3) -> list[dict]:
    found: dict[str, dict] = {}
    for page in range(max_pages):
        data = _request(timeout=15, text=text, size=PAGE_SIZE, page=page)
        for row in data.get("content") or []:
            item = row_to_item(row)
            if item:
                found.setdefault(item["barcode"], item)
        if data.get("last", True):
            break
    return list(found.values())
