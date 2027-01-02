"""Shtrix-kodlarni yagona ko'rinishga keltirish va tekshirish. mobile-app/src/lib/barcode.ts bilan bir xil qoida."""
import re


def gtin_valid(code: str) -> bool:
    """EAN-8 / UPC-A / EAN-13 / GTIN-14 nazorat raqami to'g'rimi?"""
    if not re.fullmatch(r"[0-9]+", code or "") or len(code) not in (8, 12, 13, 14):
        return False
    digits = [int(c) for c in code.zfill(14)]
    total = sum(d * (3 if i % 2 == 0 else 1) for i, d in enumerate(digits[:13]))
    return (10 - total % 10) % 10 == digits[13]


def normalize_barcode(raw) -> str:
    """
    Bir tovar har xil skanerda har xil o'qilishi mumkin:
    UPC-A 12 xona yoki oldida 0 bilan 13 xona, GTIN-14, Asl Belgisi DataMatrix (01 + GTIN + 21 + seriya).
    Hammasi 13 xonali EAN ko'rinishiga keltiriladi.
    """
    text = re.sub(r"[\s\x00-\x1f\x7f]", "", str(raw or ""))
    text = re.sub(r"^\][A-Za-z][0-9]", "", text)
    gs1 = re.match(r"^\(?01\)?([0-9]{14})(?=\(?21|\(?17|\(?10|$)", text)
    if gs1 and gtin_valid(gs1.group(1)):
        text = gs1.group(1)
    if gtin_valid(text):
        if len(text) == 12:
            return "0" + text
        if len(text) == 14 and text[0] == "0":
            return text[6:] if text.startswith("000000") else text[1:]
    return text[:64]


def barcode_variants(raw) -> list[str]:
    """Bazada eski ko'rinishda saqlangan kodlar ham topilishi uchun."""
    code = normalize_barcode(raw)
    if not code:
        return []
    out = {code, str(raw or "").strip()[:64]}
    if len(code) == 13 and code[0] == "0" and gtin_valid(code):
        out.update({code[1:], "0" + code})
    return [c for c in out if c]


def is_public_barcode(code: str) -> bool:
    """Umumiy bazaga kirishi mumkin bo'lgan zavod kodi. 2 bilan boshlangan kodlar do'konning ichki (tarozi) kodi."""
    if len(code or "") not in (8, 13) or not gtin_valid(code):
        return False
    if len(code) == 13:
        return code[0] != "2" and not code.startswith(("02", "04"))
    return code[0] not in "02"


def split_extra(raw) -> list[str]:
    parts = raw if isinstance(raw, (list, tuple)) else re.split(r"[,;\s]+", str(raw or ""))
    return list(dict.fromkeys(c for c in (normalize_barcode(p) for p in parts) if c))


def join_extra(codes) -> str:
    """Bazada ',kod1,kod2,' ko'rinishida: aniq qidirish oson bo'ladi."""
    codes = split_extra(codes)
    return f",{','.join(codes)}," if codes else ""


def ean13_with_check(first12: str) -> str:
    total = sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(first12))
    return first12 + str((10 - total % 10) % 10)
