"""
Ovozli yordamchining savdodan boshqa buyruqlari: "jami qancha", "oxirgisini olib tashla", "omborda nechta sement bor".
Hammasi oddiy qoida bilan aniqlanadi, raqamlar faqat bazadan olinadi va bu yerda HECH NARSA o'zgartirilmaydi:
savatni kassa oynasi o'zgartiradi, savdoni esa faqat kassir yakunlaydi.
"""
import re
from datetime import timedelta
from decimal import Decimal

from django.db.models import Count, F, Sum
from django.utils import timezone

from apps.ai_assistant.services import _FILLER_WORDS, _fmt_uzs, _norm, _read_number, _shop_index
from apps.common.permissions import user_can
from apps.inventory.models import Product
from apps.reports.services import day_range, period_totals
from apps.sales.models import Sale

_REMOVE = r"(olib tashla\w*|ochir\w*|chiqarib tashla\w*|kerakmas)"
_STOCK_WORDS = {
    "omborda", "amborda", "ombordagi", "ombor", "skladda", "qoldiq", "qoldigi", "qoldi", "qolgan", "qolibdi", "bormi", "bor", "nechta", "necha",
    "qancha", "qanchadan", "bizda", "dokonda", "hozir", "kilo", "kg", "dona", "litr", "metr", "tugab", "tugadimi", "tugadi", "yoqmi",
    "yana", "ta", "ayt", "aytchi", "tugagan", "ketibdi",
}
_PRICE_WORDS = {"narxi", "narx", "qancha", "necha", "nech", "pul", "som", "turadi", "sotiladi", "ayt", "aytchi", "kilosi", "donasi", "nechi"}
_PAY_WORDS = {"som", "naqd", "naqt", "nalichka", "karta", "kartadan", "kartaga", "plastik", "pul", "mijoz", "dan", "tolov", "olindi"}
_PAY_VERB = r"\b(oldim|berdi|toladi|tolandi|tashladi|olindi)\b"


def _find(index, tokens: list[str]) -> list[Product]:
    """"shakarni", "sementdan" kabi qo'shimchali so'zlar ham topiladi. Bir xil yaqinlikdagilar birga qaytadi."""
    tokens = [t for t in tokens if t not in _FILLER_WORDS]
    if not tokens:
        return []
    stem = re.sub(r"(larni|lardan|ning|dan|lar|ni)$", "", tokens[-1])
    queries = [" ".join(tokens)]
    if len(stem) >= 2 and stem != tokens[-1]:
        queries.append(" ".join([*tokens[:-1], stem]))
    found = max((index.search(q, 8) for q in queries), key=lambda r: r[0][1] if r else 0)
    if not found or found[0][1] < 0.75:
        return []
    return [p for p, score in found if score >= found[0][1] - 0.06]


def _amount(tokens: list[str]) -> tuple[Decimal | None, list[str]]:
    """"yigirma besh ming" -> 25000. Ikkinchi qiymat: songa aloqasi yo'q so'zlar."""
    total, rest, i = Decimal(0), [], 0
    while i < len(tokens):
        number, after = _read_number(tokens, i)
        if number is None:
            rest.append(tokens[i])
            i += 1
            continue
        unit = tokens[after] if after < len(tokens) else ""
        scale = 1000 if unit in ("ming", "mingta", "tis") else 1_000_000 if unit in ("million", "mln", "milyon") else 1
        total += number * scale
        i = after + (scale > 1)
    return (total or None), rest


def _period(text: str):
    today = timezone.localdate()
    if "kecha" in text.split():
        return "Kecha", today - timedelta(days=1), today - timedelta(days=1)
    if re.search(r"\bhafta", text):
        return "Oxirgi 7 kunda", today - timedelta(days=6), today
    if re.search(r"\b(shu|bu|oxirgi)? ?oy(da|lik|dagi|ning)?\b", text):
        return "Shu oyda", today.replace(day=1), today
    return "Bugun", today, today


def _sales_answer(shop, user, text: str, profit: bool) -> str:
    label, start, end = _period(text)
    if user_can(user, "can_view_reports"):
        totals = period_totals(shop, start, end)
        if profit:
            return f"{label} sof foyda: {_fmt_uzs(totals['net_profit'])} (savdo {_fmt_uzs(totals['net_sales'])})."
        return f"{label} {totals['sales_count']} ta chek, savdo: {_fmt_uzs(totals['net_sales'])}."
    if profit:
        return "Foydani ko'rishga sizda ruxsat yo'q."
    first, last = day_range(start, end)
    own = Sale.objects.filter(shop=shop, is_deleted=False, sold_by=user, sold_at__gte=first, sold_at__lt=last).aggregate(
        n=Count("id"), s=Sum(F("total_amount") - F("discount_amount") - F("returned_amount"))
    )
    return f"{label} siz {own['n']} ta chek urdingiz, savdo: {_fmt_uzs(own['s'] or 0)}."


def _low_stock_answer(shop) -> str:
    low = list(
        Product.objects.filter(shop=shop, is_deleted=False, stock_qty__lte=F("min_stock")).select_related("base_unit").order_by("stock_qty")[:9]
    )
    if not low:
        return "Kam qolgan mahsulot yo'q."
    more = " va boshqalar" if len(low) > 8 else ""
    return "Kam qolgan: " + ", ".join(f"{p.name} ({float(p.stock_qty):g} {p.base_unit.short_name})" for p in low[:8]) + more + "."


def parse_command(shop, user, text: str) -> dict | None:
    """Savdo buyrug'i bo'lsa None."""
    t = _norm(text)
    tokens = t.split()
    if not tokens or len(tokens) > 14:
        return None

    if re.search(rf"\b(oxirgi|songgi)\w*\b.*\b({_REMOVE}|bekor)", t):
        return {"action": "REMOVE_LAST"}
    if re.search(r"\bsavat\w*\b.*\b(tozala|boshat)|\bhamma\w* (ochir|olib tashla|bekor)", t):
        return {"action": "CLEAR"}
    one_phrase = "," not in text and not re.search(r"\d", t)
    m = re.fullmatch(rf"(?:savatdan )?(.+?) {_REMOVE}", t)
    if m and one_phrase and "yoq" not in tokens:
        found = _find(_shop_index(shop), m.group(1).split())
        # Topilmasa ham bu savdo emas: kassa "savatda yo'q" deb aytadi
        if found or (len(m.group(1).split()) <= 3 and "qosh" not in tokens):
            return {"action": "REMOVE_ITEM", "query": m.group(1), "product_uuids": [str(p.client_uuid) for p in found]}
        return None

    asks = bool(re.search(r"\b(qancha|qanaqa|necha|nechta|nechi|nech|kors\w*|ayt\w*|boldi|qildik|qildim|summa\w*)\b", t))
    if asks and re.search(r"\bfoyda", t):
        return {"action": "ANSWER", "answer": _sales_answer(shop, user, t, profit=True)}
    if asks and re.search(r"\b(savdo|sotuv|tushum|sotdi)", t):
        return {"action": "ANSWER", "answer": _sales_answer(shop, user, t, profit=False)}
    if re.search(r"\b(nima\w*|qaysi|qanaqa) .*\b(tuga|kam qol)|\bkam qolgan", t):
        return {"action": "ANSWER", "answer": _low_stock_answer(shop)}
    if asks and re.search(r"\b(jami|umumiy|hammasi|savat\w*)\b", t) and len(tokens) <= 5:
        return {"action": "TOTAL"}
    if re.fullmatch(r"(endi )?(tolov\w*( ot| och)?|savdoni (yakunla|tugat|yop)\w*|chek (chiqar|ur)\w*)", t):
        return {"action": "CHECKOUT"}

    if re.search(_PAY_VERB, t):
        amount, rest = _amount([w for w in tokens if not re.fullmatch(_PAY_VERB, w)])
        if amount and amount >= 500 and all(w in _PAY_WORDS or w in _FILLER_WORDS for w in rest):
            return {"action": "PAY", "amount": float(amount), "mode": "CARD" if re.search(r"\b(kart|plastik)", t) else "CASH"}

    if re.search(r"\b(narx\w*|turadi|nech pul|necha pul|necha som|qancha pul)\b", t):
        found = _find(_shop_index(shop), [w for w in tokens if w not in _PRICE_WORDS])
        if found:
            lines = [f"{p.name}: 1 {p.base_unit.short_name} {_fmt_uzs(p.sell_price)}" for p in found[:5]]
            return {"action": "ANSWER", "answer": "; ".join(lines) + "."}
    asks_stock = re.search(r"\b([oa]mbor\w*|sklad\w*|qoldiq|qoldigi|bormi|tugadimi|tugab|qolgan|qolibdi)\b", t) or re.search(
        r"\b(nechta|necha|qancha)\b.*\b(bor|qoldi)\b", t
    )
    if asks_stock:
        name = [w for w in tokens if w not in _STOCK_WORDS]
        found = _find(_shop_index(shop), name)
        if found:
            lines = [f"{p.name}: {float(p.stock_qty):g} {p.base_unit.short_name}" + (" (tugagan)" if p.stock_qty <= 0 else "") for p in found[:5]]
            return {"action": "ANSWER", "answer": "Qoldiq. " + "; ".join(lines) + "."}
        if name and not re.search(r"\d", t):
            return {"action": "ANSWER", "answer": f"\"{' '.join(name)}\" bazada topilmadi."}
    return None


def command_result(command: dict, text: str, engine: str = "local") -> dict:
    return {
        "transcript": text, "engine": engine, "items": [], "unmatched": [], "total_amount": 0.0, "customer": None,
        "customer_query": "", "payment_mode": None, "due_date": None, "command": command,
    }
