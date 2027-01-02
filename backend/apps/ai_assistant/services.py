"""
SavdoPOS AI Yordamchi — aniq, xatosiz hisob-kitob arxitekturasi.

MUHIM QOIDA:
AI (Gemini) faqat tabiiy nutq/matn/rasmdan mahsulot nomi, miqdor, birlik va niyatni
strukturali JSON qilib ajratadi. BARCHA narxlar, jami summalar, qoldiq tekshiruvi,
chegirma va foyda hisob-kitoblari 100% Python Decimal bilan bazadan aniq hisoblanadi!
"""
from __future__ import annotations

import base64
import difflib
import json
import logging
import re
import time
from collections import Counter
from datetime import timedelta
from decimal import Decimal, InvalidOperation

from django.conf import settings
from django.core.cache import cache
from django.db.models import F, Sum
from django.utils import timezone

from apps.common.exceptions import BusinessError
from apps.common.permissions import user_can
from apps.inventory.barcodes import barcode_variants, gtin_valid, is_public_barcode, normalize_barcode, split_extra
from apps.inventory.models import Category, Product, Unit
from apps.nasiya.models import Debt
from apps.sales.models import CashboxTransaction, Customer, Sale, SaleItem

logger = logging.getLogger(__name__)

# Lotin <-> Kirill birxillashtirish (qidiruv va moslashtirish uchun)
_CYR_MAP = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo", "ж": "j",
    "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o",
    "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "x", "ц": "ts",
    "ч": "ch", "ш": "sh", "щ": "sh", "ъ": "", "ы": "i", "ь": "", "э": "e", "ю": "yu",
    "я": "ya", "ў": "o", "қ": "q", "ғ": "g", "ҳ": "h",
    # Ba'zi AI o'zbekcha gapni turkcha harflar bilan yozadi: "üç yüz gram şeker"
    "ü": "u", "ö": "o", "ş": "sh", "ç": "ch", "ğ": "g", "ı": "i",
}

_UNIT_ALIASES = {
    "ta": "dona", "dona": "dona", "sht": "dona", "shtuk": "dona", "don": "dona", "d": "dona", "tane": "dona",
    "kg": "kg", "kilo": "kg", "kilogram": "kg", "kilogramm": "kg", "gr": "gr", "gram": "gr", "gramm": "gr",
    "l": "litr", "litr": "litr", "lt": "litr",
    "m": "m", "metr": "m", "mtr": "m",
    "pachka": "pachka", "pach": "pachka", "upakovka": "pachka", "upak": "pachka", "blok": "blok",
    "quti": "quti", "karobka": "quti", "korobka": "quti", "yashik": "quti",
    "qop": "qop", "meshok": "qop", "rulon": "rulon", "juft": "juft", "para": "juft", "komplekt": "komplekt",
}

_WORD_NUMBERS = {
    "yarim": "0.5", "pol": "0.5", "chorak": "0.25",
    "bir": 1, "bitta": 1, "odin": 1, "odna": 1, "ikki": 2, "ikkita": 2, "dva": 2, "dve": 2,
    "uch": 3, "uchta": 3, "tri": 3, "tort": 4, "tortta": 4, "chetyre": 4, "besh": 5, "beshta": 5, "pyat": 5,
    "olti": 6, "oltita": 6, "shest": 6, "yetti": 7, "yettita": 7, "sem": 7, "sakkiz": 8, "sakkizta": 8, "vosem": 8,
    "toqqiz": 9, "toqqizta": 9, "devyat": 9, "on": 10, "onta": 10, "desyat": 10,
    "yigirma": 20, "yigirmata": 20, "dvadsat": 20, "ottiz": 30, "ottizta": 30, "tridsat": 30, "qirq": 40, "qirqta": 40,
    "ellik": 50, "ellikta": 50, "pyatdesyat": 50, "oltmish": 60, "yetmish": 70, "sakson": 80, "toqson": 90,
    "yuz": 100, "yuzta": 100, "sto": 100,
    "iki": 2, "ikita": 2, "egirme": 20, "dort": 4, "alti": 6, "yedi": 7, "sekiz": 8, "dokuz": 9, "yirmi": 20, "otuz": 30, "elli": 50,
}
_WORD_NUMBERS = {k: Decimal(v) for k, v in _WORD_NUMBERS.items()}


def _read_number(tokens: list[str], i: int) -> tuple[Decimal | None, int]:
    """'25', 'yigirma beshta', 'ikki yuz ellik', 'bir yarim' -> (son, keyingi o'rin)."""
    if i < len(tokens) and re.fullmatch(r"\d+(?:[.,]\d+)?", tokens[i]):
        return _to_dec(tokens[i]), i + 1
    total, last = None, None
    while i < len(tokens) and tokens[i] in _WORD_NUMBERS:
        val = _WORD_NUMBERS[tokens[i]]
        if total is None:
            total = val
        elif val == 100 and total < 10:
            total *= 100
        elif val == Decimal("0.5") or 1 <= val < last:
            total += val
        else:
            break
        last = val
        i += 1
    return total, i


_KG_WORDS = {t for t, u in _UNIT_ALIASES.items() if u == "kg"}
_GRAM_WORDS = {t for t, u in _UNIT_ALIASES.items() if u == "gr"} | {"grammi", "gramli", "grammli"}
_MONEY_WORDS = {"ming", "minglik", "mingga", "mingli", "tis", "tisyach", "som", "somlik", "somga"}


def _read_weight(tokens: list[str], i: int) -> tuple[Decimal | None, int]:
    """
    Oddiy tarozidan o'qilgan og'irlik, kg da: "bir kilo uch yuz gramm", "1 kg 350", "ikki kilo sakkiz yuz",
    "bir butun uch yuz ellik", "uch yuz ellik gramm". Og'irlik bo'lmasa (None, i).
    """
    kg, after = _read_number(tokens, i)
    if kg is None or after >= len(tokens):
        return None, i
    word = tokens[after]
    if word in _GRAM_WORDS:
        return kg / 1000, after + 1
    if word == "butun":
        part, end = _read_number(tokens, after + 1)
        if part is None or part != part.to_integral_value() or not 0 < part < 1000:
            return None, i
        kg += part / (1000 if part >= 100 else 100 if part >= 10 else 10)
        return kg, end + (end < len(tokens) and tokens[end] in _KG_WORDS)
    if word not in _KG_WORDS:
        return None, i
    grams, end = _read_number(tokens, after + 1)
    unit = tokens[end] if end < len(tokens) else ""
    if grams is not None and grams < 1000:
        if unit in _GRAM_WORDS:
            return kg + grams / 1000, end + 1
        # "ikki kilo sakkiz yuz": gramm so'zi aytilmaydi. Pul yoki boshqa birlik bo'lsa bu og'irlik emas
        if grams >= 50 and grams % 50 == 0 and kg == kg.to_integral_value() and unit not in _UNIT_ALIASES and unit not in _MONEY_WORDS:
            return kg + grams / 1000, end
    return kg, after + 1


def _norm(text: str) -> str:
    # Turkcha "İ" kichik harfga o'girilganda ustida alohida nuqta belgisi qoladi
    s = (text or "").lower().replace("\u0307", "").strip()
    s = re.sub(r"(?<=\w)[-\u2013](?=\w)", " ", s)
    s = s.replace("o'", "o").replace("o‘", "o").replace("g'", "g").replace("g‘", "g")
    # Raqamlar ichidagi o'nlik nuqta/vergulni (2.5 yoki 2,5) saqlab qolamiz!
    s = re.sub(r"(?<!\d)[.,]|[.,](?!\d)|[ʻʼ‘’'`\";:!?()\[\]]+", " ", s)
    out = "".join(_CYR_MAP.get(ch, ch) for ch in s)
    return re.sub(r"\s+", " ", out).strip()


def _to_dec(val, default=Decimal("0")) -> Decimal:
    if val is None or val == "":
        return default
    try:
        s = str(val).replace(" ", "").replace(",", ".")
        return Decimal(s)
    except (InvalidOperation, ValueError):
        return default


def _round2(d: Decimal) -> Decimal:
    return d.quantize(Decimal("0.01"))


def _round3(d: Decimal) -> Decimal:
    return d.quantize(Decimal("0.001"))


def _fmt_uzs(val: Decimal | float | int) -> str:
    return f"{round(float(val)):,}".replace(",", " ") + " so'm"


_FILLER_WORDS = {
    "m", "mm", "mmm", "mmmm", "hm", "hmm", "hmmm", "xm", "xmm", "xmmm",
    "a", "aa", "aaa", "aaaa", "e", "ee", "eee", "o", "oo", "ooo", "u", "uu", "uh",
    "haligi", "xaligi", "anaqa", "anavi", "xosh", "xo", "demak", "mana", "keyin", "yana",
    "aka", "uka", "opa", "singlim", "doim", "iltimos", "beringchi", "bervor", "bervoring",
    "davay", "davayte", "nu", "koroche", "vot", "tipa", "tak", "ladno", "da", "aga",
    "qilib", "qiling", "boladi", "bo", "shunaqa", "shunday", "yaxshi", "raxmat", "rahmat",
    "menga", "bizga", "bering", "berib", "yuboring", "qil", "ber", "qoy", "qosh", "sot", "kerak", "oldim", "olaman", "olsin", "salom", "assalomu", "alaykum", "hello", "privet", "zdravstvuyte",
}


def _get_gemini_keys() -> list[str]:
    from apps.ai_assistant.key_pool import get_candidate_keys

    return [e.api_key for e in get_candidate_keys("web_search")]


def has_gemini_key() -> bool:
    from apps.ai_assistant.key_pool import has_any_ai_key

    return has_any_ai_key("json")


def _call_gemini_json(
    input_payload,
    schema: dict,
    system_instruction: str = "",
    thinking_level: str = "minimal",
    model: str | None = None,
    timeout_ms: int = 14_000,
    total_ms: int = 30_000,
    capability: str = "json",
    fast_first: bool = False,
) -> dict:
    """
    Ko'p kalitli va ko'p provayderli (Gemini / OpenAI / Groq / OpenRouter) yuklama taqsimlagichi orqali chaqiruv.
    """
    from apps.ai_assistant.key_pool import execute_json_with_pool

    return execute_json_with_pool(
        input_payload,
        schema,
        capability=capability,
        system_instruction=system_instruction,
        thinking_level=thinking_level,
        model=model,
        timeout_ms=timeout_ms,
        total_ms=total_ms,
        fast_first=fast_first,
    )


# Og'zaki nomlar qadoqdagi yozuvdan farq qiladi
_SPOKEN = {"sheker": "shakar", "seker": "shakar", "kola": "cola", "koka": "coca", "fanda": "fanta", "pepsikola": "pepsi", "litr": "l", "litrli": "l", "l": "l"}
MATCH_MIN = 0.62


def _tokens(text: str) -> list[str]:
    text = re.sub(r"(\d)([a-z])", r"\1 \2", _norm(text))
    return [_SPOKEN.get(t, t) for t in text.split()]


class ProductIndex:
    """Katta do'konda ham tez: har bir mahsulot nomi bir marta tayyorlanadi."""

    def __init__(self, products):
        self.products = products
        self.rows = [(p, _tokens(p.name)) for p in products]
        self.by_code = {}
        for p in products:
            for code in [p.barcode, *split_extra(p.extra_barcodes)]:
                for v in barcode_variants(code):
                    self.by_code.setdefault(v, p)
        self._sim: dict[tuple[str, str], float] = {}

    def _similar(self, a: str, b: str) -> float:
        if a == b:
            return 1.0
        if any(ch.isdigit() for ch in a + b):
            return 0.0
        if min(len(a), len(b)) >= 3 and (b.startswith(a) or a.startswith(b)):
            return 0.92
        if min(len(a), len(b)) < 3 or abs(len(a) - len(b)) > 3:
            return 0.0
        key = (a, b)
        if key not in self._sim:
            ratio = difflib.SequenceMatcher(None, a, b).ratio()
            self._sim[key] = ratio if ratio >= 0.72 else 0.0
        return self._sim[key]

    def search(self, query: str, limit: int = 5) -> list[tuple[Product, float]]:
        """Har bir aytilgan so'z nomda bo'lishi kerak. Nomdagi ortiqcha so'zlar bahoni ozgina tushiradi."""
        exact = self.by_code.get((query or "").strip())
        if exact:
            return [(exact, 1.0)]
        q = _tokens(query)
        words = [t for t in q if not t.isdigit() and t != "l"]
        if not q:
            return []
        out = []
        for p, name in self.rows:
            if name == q:
                out.append((p, 1.0))
                continue
            if not name:
                continue
            hits = [max(self._similar(t, n) for n in name) for t in q]
            if words and not any(h and t in words for t, h in zip(q, hits)):
                continue
            score = sum(hits) / len(q) - 0.01 * min(8, max(0, len(name) - len(q)))
            if score >= MATCH_MIN:
                out.append((p, round(score, 3)))
        out.sort(key=lambda x: -x[1])
        return out[:limit]


def _match_product(products, query: str) -> tuple[Product | None, float]:
    index = products if isinstance(products, ProductIndex) else ProductIndex(products)
    found = index.search(query, 1)
    return found[0] if found else (None, 0.0)


def _shop_index(shop) -> ProductIndex:
    return ProductIndex(
        list(
            Product.objects.filter(shop=shop, is_deleted=False)
            .select_related("base_unit")
            .prefetch_related("unit_conversions__from_unit")
        )
    )


def _match_customer(customers: list[Customer], query: str) -> Customer | None:
    """Faqat bitta aniq mos mijoz bo'lsa qaytaradi: nasiya adashib boshqa odamga yozilmasin."""
    q = _norm(query)
    if len(q) < 2:
        return None
    forms = {q, re.sub(r"(ga|ka|qa|ni|dan)$", "", q).strip() or q}

    def score(name: str) -> float:
        words = name.split()
        best = 0.0
        for form in forms:
            parts = form.split()
            if form == name:
                best = max(best, 1.0)
            elif all(part in words for part in parts):
                best = max(best, 0.95)
            elif len(form) >= 4:
                best = max(best, difflib.SequenceMatcher(None, form, name).ratio())
                best = max(best, min(max(difflib.SequenceMatcher(None, a, w).ratio() for w in words) for a in parts) - 0.05 if words else 0)
        return best

    ranked = sorted(((score(_norm(c.full_name)), c) for c in customers), key=lambda x: -x[0])
    if not ranked or ranked[0][0] < 0.78:
        return None
    if len(ranked) > 1 and ranked[1][0] >= ranked[0][0] - 0.03:
        return None
    return ranked[0][1]


def _local_parse_sale_text(text: str, products: ProductIndex, customers: list[Customer]) -> dict:
    """
    Tezkor, 100% deterministik mahalliy o'zbek/rus tahlilchisi (Gemini kaliti bo'lmaganda ham mukammal ishlaydi).
    Masalan: "3 ta non, 2.5 kg shakar, 10 dona mix, Usta Aliga nasiya 10 kunga"
    """
    norm_full = _norm(text)
    payment_mode = None
    if any(w in norm_full for w in ("nasiya", "qarz", "dolg", "kredit")):
        payment_mode = "NASIYA"
    elif any(w in norm_full for w in ("karta", "plastik", "uzcard", "humo", "click", "payme", "perevod")):
        payment_mode = "CARD"
    elif any(w in norm_full for w in ("naqd", "nalich")):
        payment_mode = "CASH"

    due_days = None
    m_days = re.search(r"(\d+)\s*(kun|kunga|dney|dnya)", norm_full)
    if m_days:
        due_days = int(m_days.group(1))
    elif re.search(r"(\d+)\s*(hafta|nedel)", norm_full):
        due_days = int(re.search(r"(\d+)\s*(hafta|nedel)", norm_full).group(1)) * 7
    elif re.search(r"(\d+)\s*(oy|oyga|mesyats)", norm_full):
        due_days = int(re.search(r"(\d+)\s*(oy|oyga|mesyats)", norm_full).group(1)) * 30
    elif "bir oy" in norm_full or "1 oy" in norm_full:
        due_days = 30

    # Segmentlarga bo'lish: vergul, "va", "hamda", "+", yangi qator, "i"
    cleaned = re.sub(r"\b(nasiya|nasiyaga|qarz|qarzga|naqd|naqdga|karta|kartaga|plastik|ber|bering|sot|soting|qosh|qoshing)\b", ",", text, flags=re.I)
    cleaned = re.sub(r"\b\d+\s*(kun|kunga|hafta|oy|oyga)\b", ",", cleaned, flags=re.I)
    parts = [p.strip() for p in re.split(r"(?<!\d),|,(?!\d)|[;\n+]+|\s+(?:va|hamda|bilan|и)\s+", cleaned) if p.strip()]

    parts = [piece for p in parts for piece in _split_spoken(p, products)]

    raw_items = []
    customer_query = ""
    for part in parts:
        pnorm = _norm(part)
        if not pnorm:
            continue
        # Agar mijoz ismi kabi ko'rinsa ("Aliga", "Usta Rustamga")
        if re.search(r"(ga|ka|qa)$", pnorm) and not re.search(r"\d", pnorm):
            cand = _match_customer(customers, pnorm)
            if cand:
                customer_query = cand.full_name
                continue
            # "Karimga nasiya": bunday mijoz yo'q, lekin bu tovar ham emas
            if payment_mode == "NASIYA" and not customer_query and _match_product(products, pnorm)[1] < 0.7:
                customer_query = re.sub(r"(ga|ka|qa)$", "", pnorm).strip()
                continue
        # Miqdor + birlik + nom: "2.5 kg shakar", "20 minglik shakar", "mmm 3 ta non"
        pnorm = re.sub(r"\b(\d+(?:[.,]\d+)?)(kg|kilo|gr|gramm?)\b", r"\1 \2", pnorm)
        tokens = [t for t in pnorm.split() if t not in _FILLER_WORDS and not re.fullmatch(r"([mhxaeou])\1{1,}", t)]
        if not tokens:
            continue
        # "uchta non yo'q ikkita non", "kola emas pepsi": oxirgi aytilgani olinadi. "shakar kerakmas": qo'shilmaydi
        cancel = [n for n, t in enumerate(tokens) if t in ("yoq", "emas")]
        previous = []
        if cancel:
            previous, tokens = tokens[: cancel[-1]], tokens[cancel[-1] + 1 :]
        if not tokens or any(t in ("kerakmas", "bekor") for t in tokens):
            continue
        qty = Decimal("1")
        qty_said = False
        amount_uzs: Decimal | None = None
        unit = ""
        name_tokens = []
        i = 0
        while i < len(tokens):
            tok = tokens[i]
            weight, end = (None, i) if qty_said else _read_weight(tokens, i)
            if weight:
                qty, qty_said, unit, i = weight, True, "kg", end
                continue
            number, after = _read_number(tokens, i)
            nxt = tokens[after] if after < len(tokens) else ""
            if number and nxt in ("minglik", "mingga", "mingli", "ming", "tis", "tisyach"):
                more = tokens[after + 1] if after + 1 < len(tokens) else ""
                if nxt != "ming" or more in ("somlik", "somga", "som", "lik", "ga"):
                    amount_uzs = number * 1000
                    i = after + 1 + (more in ("somlik", "somga", "som", "lik", "ga"))
                    continue
            if number and number >= 500 and nxt in ("somlik", "somga", "sumlik", "sumga"):
                amount_uzs = number
                i = after + 1
                continue
            # Raqam + birlik yopishgan holat: "2kg", "3ta", "500gr"
            m_combo = re.match(r"^(\d+(?:[.,]\d+)?)([a-z]+)$", tok)
            if m_combo and m_combo.group(2) in _UNIT_ALIASES:
                if qty_said:
                    name_tokens.append(tok)
                else:
                    qty, qty_said = _to_dec(m_combo.group(1), Decimal("1")), True
                    unit = _UNIT_ALIASES[m_combo.group(2)]
                i += 1
                continue
            if number is not None:
                # Miqdor allaqachon aytilgan bo'lsa bu son nomning bir qismi: "bitta kola 1.5 litr"
                if qty_said or (name_tokens and tok in _WORD_NUMBERS):
                    # "kola bir yarim litr": tovar nomida bu "1.5" deb yozilgan
                    size = _UNIT_ALIASES.get(nxt) in _SIZE_UNITS
                    name_tokens.extend([f"{number:g}"] if size else tokens[i:after])
                    i = after
                    if i < len(tokens) and tokens[i] in _UNIT_ALIASES:
                        name_tokens.append(tokens[i])
                        i += 1
                    continue
                qty, qty_said, i = number, True, after
                if nxt in _UNIT_ALIASES:
                    unit = _UNIT_ALIASES[nxt]
                    i += 1
                continue
            if tok in _UNIT_ALIASES and not unit:
                unit = _UNIT_ALIASES[tok]
                i += 1
                continue
            name_tokens.append(tok)
            i += 1

        if not name_tokens and previous:
            name_tokens = [t for t in previous if t not in _WORD_NUMBERS and t not in _UNIT_ALIASES and not t[0].isdigit()]
        item_query = " ".join(name_tokens).strip()
        if not item_query:
            continue
        # Ehtimol mijoz nomi?
        if not re.search(r"\d", part) and qty == 1 and not unit and not amount_uzs:
            cand_p, score_p = _match_product(products, item_query)
            if not cand_p or score_p < 0.7:
                cand_c = _match_customer(customers, item_query)
                if cand_c:
                    customer_query = cand_c.full_name
                    continue
        item_entry = {"query": item_query, "quantity": float(qty), "unit": unit}
        if amount_uzs is not None:
            item_entry["amount_uzs"] = float(amount_uzs)
        raw_items.append(item_entry)

    return {
        "items": raw_items,
        "customer_query": customer_query,
        "payment_mode": payment_mode,
        "due_days": due_days,
    }


def _resolve_sale_items_deterministic(shop, parsed: dict, products: ProductIndex, customers: list[Customer]) -> dict:
    """
    AI (yoki lokal parser) chiqargan xom natijani BAZADAGI HAQIQIY narx va qoldiqlar bilan
    100% aniq Decimal matematika orqali hisoblaydi.
    """
    customer_query = str(parsed.get("customer_query") or "").strip()
    said = set(_tokens(str(parsed.get("transcript") or "")))
    customer = _match_customer(customers, customer_query)
    is_wholesale = bool(customer and customer.price_type == "WHOLESALE")

    matched_items = []
    unmatched = []
    grand_total = Decimal("0")

    for raw in parsed.get("items") or []:
        query = str(raw.get("query") or raw.get("name") or "").strip()
        qty = _to_dec(raw.get("quantity"), Decimal("1"))
        if qty <= 0:
            qty = Decimal("1")
        req_amount_uzs = _to_dec(raw.get("amount_uzs"), Decimal("0"))
        req_unit = _UNIT_ALIASES.get(_norm(str(raw.get("unit") or "")), _norm(str(raw.get("unit") or "")))

        found = products.search(query)
        product, confidence = found[0] if found else (None, 0.0)
        if product and said:
            # Hajmi aytilmagan bo'lsa AI taxmin qilgan hajm tanlov bo'lib qoladi, qolgan hajmlar ham ko'rsatiladi
            guessed = [t for t in _tokens(query) if t[0].isdigit() and t not in said]
            if guessed:
                plain = " ".join(t for t in _tokens(query) if t not in guessed and t != "l")
                others = [f for f in products.search(plain) if f[0].pk != product.pk]
                if others:
                    confidence = others[0][1]
                    found = [(product, confidence), *others]
            # Kassir "petlya" degan, AI esa "Petlya GTV" deb aniqlashtirgan: teng mos tovarlar kassirga tanlov bo'ladi
            added = [t for t in _tokens(query) if not t[0].isdigit() and t != "l" and not any(products._similar(t, w) for w in said)]
            if added and not guessed:
                plain = " ".join(t for t in _tokens(query) if t not in added)
                same = products.search(plain, 50) if re.search(r"[a-z]{2}", plain) else []
                own = next((sc for p, sc in same if p.pk == product.pk), 0)
                others = [f for f in same if f[0].pk != product.pk and f[1] >= own - 0.05][:4] if own else []
                confidence = min(confidence, 0.8 if not own else max(MATCH_MIN, others[0][1] - 0.01) if others else confidence)
                if others:
                    found = [(product, confidence), *others]
        if not product:
            if query:
                unmatched.append({"query": query, "quantity": float(qty), "unit": req_unit})
            continue

        # Gram so'ralgan bo'lsa va mahsulot kg da bo'lsa: 500 gr -> 0.5 kg
        chosen_unit = product.base_unit.short_name
        chosen_unit_id = product.base_unit_id
        multiplier = Decimal("1")
        sell_price_override = None

        if req_unit == "gr" and _norm(product.base_unit.short_name) == "kg":
            qty = _round3(qty / Decimal("1000"))
        elif req_unit and req_unit != _norm(product.base_unit.short_name):
            for conv in product.unit_conversions.all():
                if not conv.is_deleted and _norm(conv.from_unit.short_name) == req_unit:
                    chosen_unit = conv.from_unit.short_name
                    chosen_unit_id = conv.from_unit_id
                    multiplier = conv.multiplier_to_base
                    sell_price_override = conv.sell_price_override
                    break
            else:
                if req_unit in ("kg", "gr"):
                    # "Un 400 gramm" donalab sotiladi: 0.4 dona emas, kassir sonini tekshiradi
                    qty = qty if req_unit == "kg" and qty == qty.to_integral_value() else Decimal("1")
                    confidence = min(confidence, 0.8)

        if sell_price_override is not None:
            unit_price = _round2(sell_price_override)
        elif is_wholesale and product.wholesale_price is not None:
            unit_price = _round2(product.wholesale_price * multiplier)
        else:
            unit_price = _round2(product.sell_price * multiplier)

        # Agar mijoz "20 minglik shakar" desa — og'irlik/miqdor bazadagi narxdan 100% aniq hisoblanadi!
        by_amount_uzs = None
        if req_amount_uzs > 0 and unit_price > 0:
            qty = _round3(req_amount_uzs / unit_price)
            if qty <= 0:
                qty = Decimal("0.001")
            by_amount_uzs = float(_round2(req_amount_uzs))
        else:
            qty = _round3(qty)

        subtotal = _round2(qty * unit_price)
        base_needed = _round3(qty * multiplier)
        stock_ok = bool(shop.allow_negative_stock or product.stock_qty >= base_needed)
        grand_total += subtotal

        matched_items.append(
            {
                "product_id": product.id,
                "product_uuid": str(product.client_uuid),
                "name": product.name,
                "unit": chosen_unit,
                "unit_id": chosen_unit_id,
                "quantity": float(qty),
                "unit_price": float(unit_price),
                "subtotal": float(subtotal),
                "by_amount_uzs": by_amount_uzs,
                "stock_qty": float(product.stock_qty),
                "base_unit": product.base_unit.short_name,
                "stock_ok": stock_ok,
                "confidence": confidence,
                "asked_sizes": {t for t in _tokens(query) if t[0].isdigit()},
                # Bir xil mos keladiganlar ("pepsi": 0.5 L, 1.5 L): kassir o'zi tanlaydi
                "alternatives": [
                    {
                        "product_id": p.id,
                        "product_uuid": str(p.client_uuid),
                        "name": p.name,
                        "unit": p.base_unit.short_name,
                        "unit_id": p.base_unit_id,
                        "unit_price": float(
                            _round2(p.wholesale_price if is_wholesale and p.wholesale_price is not None else p.sell_price)
                        ),
                        "stock_qty": float(p.stock_qty),
                    }
                    for p, sc in found[1:]
                    if confidence < 1 and sc >= confidence - 0.05
                ],
            }
        )

    payment_mode = parsed.get("payment_mode")
    if payment_mode not in ("CASH", "CARD", "NASIYA"):
        payment_mode = None
    times = Counter(item["product_id"] for item in matched_items)
    for item in matched_items:
        # Aytilgan hajm tovar nomida yo'q yoki bitta tovar ikki marta chiqqan: kassir tekshirsin
        wrong_size = item.pop("asked_sizes") - set(_tokens(item["name"]))
        if wrong_size or times[item["product_id"]] > 1:
            item["confidence"] = min(item["confidence"], 0.8)

    due_days = parsed.get("due_days")
    due_date = None
    if due_days and isinstance(due_days, (int, float)) and 1 <= int(due_days) <= 365:
        due_date = (timezone.localdate() + timedelta(days=int(due_days))).isoformat()

    return {
        "items": matched_items,
        "unmatched": unmatched,
        "total_amount": float(_round2(grand_total)),
        "customer_query": "" if customer else customer_query,
        "customer": (
            {
                "id": customer.id,
                "client_uuid": str(customer.client_uuid),
                "full_name": customer.full_name,
                "phone": customer.phone,
                "price_type": customer.price_type,
            }
            if customer
            else None
        ),
        "payment_mode": payment_mode,
        "due_date": due_date,
    }


def _catalog_hints(shop, index: ProductIndex, text: str, limit: int = 300) -> list[str]:
    """Katta do'konda hamma tovar sig'maydi: matnga o'xshashlari, ovozda esa ko'p sotiladiganlari yuboriladi."""
    if len(index.products) <= limit:
        chosen = index.products
    else:
        chosen = []
        for token in dict.fromkeys(t for t in _tokens(text) if len(t) >= 3 and t not in _UNIT_ALIASES):
            chosen += [p for p, _ in index.search(token, 40)]
        if len(chosen) < limit:
            since = timezone.now() - timedelta(days=60)
            top = (
                SaleItem.objects.filter(sale__shop=shop, sale__sold_at__gte=since)
                .values_list("product_id")
                .annotate(n=Sum("quantity"))
                .order_by("-n")[:limit]
            )
            by_id = {p.id: p for p in index.products}
            chosen += [by_id[pid] for pid, _ in top if pid in by_id]
            chosen += [p for p in index.products if p.is_quick_item]
        chosen = list(dict.fromkeys(chosen))[:limit]
    return [f"{p.name} ({p.base_unit.short_name})" for p in chosen]


# "ta" bilan aytilgan sonlar doim miqdor: "ikkita", "beshta"
_COUNT_WORDS = {w for w in _WORD_NUMBERS if w.endswith("ta")}
_SIZE_UNITS = {"litr", "m"}


def _quantity_end(tokens: list[str], i: int) -> int:
    """i dan miqdor boshlansa uning oxiri, aks holda i. Hajm ("1.5 litr") va yalang'och son miqdor emas: nomda ham uchraydi."""
    weight, end = _read_weight(tokens, i)
    if weight:
        return end
    number, after = _read_number(tokens, i)
    if not number:
        return i
    nxt = tokens[after] if after < len(tokens) else ""
    if nxt in ("minglik", "mingga", "mingli") or (nxt in _UNIT_ALIASES and _UNIT_ALIASES[nxt] not in _SIZE_UNITS):
        return after + 1
    return after if tokens[after - 1] in _COUNT_WORDS else i


def _split_spoken(part: str, products: "ProductIndex") -> list[str]:
    """
    Ovozda vergul bo'lmaydi: "ikkita non bir kilo shakar bitta sut" -> uchta tovar.
    Faqat bir xil tartibda aytilgan gap bo'linadi (hamma miqdor nomdan oldin yoki hammasi keyin). Aralash gapni AI hal qiladi.
    """
    norm = re.sub(r"\b(\d+(?:[.,]\d+)?)([a-z]+)\b", lambda m: f"{m[1]} {m[2]}" if m[2] in _UNIT_ALIASES else m[0], _norm(part))
    tokens = [t for t in norm.split() if t not in _FILLER_WORDS]
    if any(t in ("yoq", "emas", "kerakmas", "bekor") for t in tokens):
        return [part]
    runs: list[tuple[bool, list[str]]] = []
    i = 0
    while i < len(tokens):
        end = _quantity_end(tokens, i)
        is_qty = end > i
        chunk = tokens[i:end] if is_qty else [tokens[i]]
        if runs and not is_qty and not runs[-1][0]:
            runs[-1][1].extend(chunk)
        else:
            runs.append((is_qty, chunk))
        i = end if is_qty else i + 1
    kinds = [is_qty for is_qty, _ in runs]
    if len(runs) < 4 or len(runs) % 2 or any(a == b for a, b in zip(kinds, kinds[1:])):
        return [part]
    # "bitta tuxum 10 dona ...": "10 dona" tovar nomining o'zida bor, bu yangi miqdor emasligi mumkin
    for (_, words), (_, amount) in zip(runs, runs[1:]) if kinds[0] else []:
        number, after = _read_number(amount, 0)
        unit = _UNIT_ALIASES.get(amount[after]) if number and after < len(amount) else None
        if unit and any(
            n == f"{number:g}" and _UNIT_ALIASES.get(u) == unit and any(products._similar(w, t) for w in words for t in name)
            for _, name in products.rows for n, u in zip(name, name[1:])
        ):
            return [part]
    pairs = [(runs[n][1], runs[n + 1][1]) for n in range(0, len(runs), 2)]
    return [" ".join(amount + words) for amount, words in (pairs if kinds[0] else [p[::-1] for p in pairs])]


def _restore_dropped_items(parsed: dict, local: dict) -> None:
    """AI aytilgan tovarni jim tashlab ketsa, uni qaytaramiz: kassir ko'rib hal qiladi."""
    items = parsed.setdefault("items", [])
    seen = [t for it in items for t in _tokens(str(it.get("query") or ""))]
    seen += _tokens(str(parsed.get("customer_query") or ""))
    for it in local["items"]:
        words = [t for t in _tokens(it["query"]) if len(t) >= 3 and not t[0].isdigit()]
        if words and not any(
            w == s or w.startswith(s) or s.startswith(w) or difflib.SequenceMatcher(None, w, s).ratio() >= 0.6
            for w in words for s in seen if len(s) >= 3
        ):
            items.append(it)


def quick_sale_command(shop, text: str) -> dict | None:
    """
    Oddiy buyruq ("2 ta non, 1 kilo shakar") AI'siz, darhol hisoblanadi.
    Biror so'z tushunarsiz qolsa None qaytadi va buyruq AI'ga boradi.
    """
    text = text.strip()
    if not text:
        return None
    products = _shop_index(shop)
    customers = list(Customer.objects.filter(shop=shop, is_deleted=False))
    result = _resolve_sale_items_deterministic(shop, _local_parse_sale_text(text, products, customers), products, customers)
    sure = result["items"] and not result["unmatched"] and not result["customer_query"]
    if not sure or any(item["confidence"] < 0.9 for item in result["items"]):
        return None
    return {**result, "transcript": text, "engine": "local"}


_LISTEN_RULES = (
    "Sen o'zbek tilidagi nutqni matnga aylantirasan. Gapiruvchi do'kon kassiri, ruscha so'zlar ham aralashadi.\n"
    "Faqat mikrofonga yaqin odamning gapini so'zma-so'z, lotin yozuvida, imlosini to'g'rilab, so'zlarni ajratib yoz. "
    "Fondagi boshqa ovozlar, shovqin va 'mmm', 'eee' kabilarni yozma. Hech narsa qo'shma, qisqartirma, javob berma.\n"
    "Kassir odatda tovar va miqdor ('ikkita non, bir yarim kilo shakar, yigirma minglik guruch'), mijoz va nasiya, yoki "
    "buyruq aytadi: 'jami qancha bo'ldi', 'oxirgisini olib tashla', 'savatni tozala', 'to'lovga o't', 'yuz ming naqd oldim', "
    "'omborda nechta qoldi', 'narxi qancha', 'bugungi savdo qancha', 'yo'q, uchta emas'.\n"
    "Bular faqat uslub namunasi: eshitilmagan so'zni yozma. Gap bo'lmasa transcript bo'sh qolsin."
)


def quick_transcripts(audio_bytes: bytes, audio_mime: str = "audio/webm"):
    """Bir vaqtda eshitgan AI'larning matnlari, tezkori birinchi: (asosiymi, matn)."""
    from apps.ai_assistant.key_pool import race_transcripts

    clean_mime = (audio_mime or "audio/webm").split(";")[0].strip() or "audio/webm"
    for is_main, text in race_transcripts(audio_bytes, clean_mime, _LISTEN_RULES):
        yield is_main, text[:1000]


def transcribe_audio(audio_bytes: bytes, audio_mime: str = "audio/webm") -> str:
    """
    Ovozni faqat matnga aylantiradi. Tovarlar ro'yxati ATAYLAB berilmaydi: AI uni ko'rsa, "oxirgisini olib tashla"
    kabi gapni ham katalogdagi biror tovar deb "eshitadi".
    """
    from apps.ai_assistant.key_pool import has_any_ai_key

    if not has_any_ai_key("audio"):
        raise BusinessError("Ovozli buyruq uchun serverda AI kaliti sozlanmagan. Matn yozing.")
    clean_mime = (audio_mime or "audio/webm").split(";")[0].strip() or "audio/webm"
    try:
        from apps.ai_assistant.key_pool import execute_transcribe_with_pool, get_candidate_keys

        cands = get_candidate_keys("audio")
        if cands and cands[0].provider != "GEMINI":
            raw_transcript = execute_transcribe_with_pool(
                audio_bytes, clean_mime, _LISTEN_RULES, timeout_ms=14_000, total_ms=22_000
            )
        else:
            try:
                ans = _call_gemini_json(
                    [
                        {"type": "text", "text": "Shu ovozni matnga aylantir."},
                        {"type": "audio", "data": base64.b64encode(audio_bytes).decode("utf-8"), "mime_type": clean_mime},
                    ],
                    {"type": "object", "properties": {"transcript": {"type": "string"}}, "required": ["transcript"]},
                    system_instruction=_LISTEN_RULES,
                    thinking_level="minimal",
                    model=settings.GEMINI_AUDIO_MODEL or settings.GEMINI_VOICE_MODEL,
                    timeout_ms=6_000,
                    total_ms=12_000,
                    capability="web_search",
                )
                raw_transcript = str(ans.get("transcript") or "")
            except Exception:
                # Agar Gemini band bo'lsa, Groq/OpenAI Whisper zaxira kalitlari orqali matnga aylantiramiz
                if any(c.provider != "GEMINI" for c in cands):
                    raw_transcript = execute_transcribe_with_pool(
                        audio_bytes, clean_mime, _LISTEN_RULES, timeout_ms=14_000, total_ms=22_000
                    )
                else:
                    raise
    except Exception as exc:
        logger.warning("Ovoz matnga aylanmadi: %s", type(exc).__name__)
        raise BusinessError("Ovozni hozir tahlil qilib bo'lmadi. Qayta ayting yoki matn yozing.")
    transcript = str(raw_transcript or "").strip()[:1000]
    if not transcript:
        raise BusinessError("Gap eshitilmadi. Mikrofonga yaqinroq, aniqroq ayting.")
    return transcript


def parse_sale_command(shop, text: str, also_heard: str = "") -> dict:
    products = _shop_index(shop)
    customers = list(Customer.objects.filter(shop=shop, is_deleted=False))

    if not text.strip():
        raise BusinessError("Buyruq matni yoki ovozli xabar yuboring.")

    used_engine = "local"
    parsed = None
    transcript = text.strip()

    if has_gemini_key():
        try:
            # Gemini'ga faqat tovar nomlari boradi. Mijozlar ro'yxati, narx va qoldiq yuborilmaydi
            catalog_lines = _catalog_hints(shop, products, transcript)
            system_instruction = (
                "Sen O'zbekistondagi real, shovqinli do'kon va bozor kassiri uchun professional AI yordamchisan.\n"
                "QAT'IY QOIDALAR:\n"
                "1. TASHQI SHOVQINNI E'TIBORSIZ QOLDIR: atrofdagi boshqa odamlar gapirishi, TV, musiqa, mashina, paket shitirlashi, yo'tal yoki sukutni butunlay o'tkazib yubor. Faqat mikrofonga yaqin asosiy gapiruvchining savdo buyrug'ini ol.\n"
                "2. INSONIY TO'XTALISH VA PARAZIT SO'ZLARNI OLIB TASHLA: 'mmm', 'xmm', 'aaa', 'eee', 'ooo', 'haligi', 'anaqa', 'xo'sh', 'demak', 'keyin', 'aka', 'uka', 'opa', 'iltimos', 'davay', 'nu', 'koroche', 'vot', 'salom', 'rahmat' kabi so'zlarni HECH QACHON mahsulot deb o'ylama va 'transcript' ga ham yozma!\n"
                "3. O'ZINI TUZATISHNI (SELF-CORRECTION) TO'G'RI TUSHUN:\n"
                "   - 'uchta non... yo'q, ikkita non qil' -> non: quantity=2.\n"
                "   - 'shakar qo'sh... yo'q, shakar kerakmas / bekor' -> shakarni ro'yxatga qo'shma!\n"
                "   - 'kola emas, pepsi ber' -> faqat pepsi.\n"
                "4. SUMMA BO'YICHA BUYURTMA: '20 minglik shakar', '10 ming so'mga olma' desa amount_uzs=20000 (so'mda) qaytar va quantity=1 qoldir (aniq og'irlikni server hisoblaydi!).\n"
                "5. O'LCHOV BIRLIKLARI: 'yarim kilo / pol kilo'=0.5 kg, 'chorak kilo'=0.25 kg, '500 gr'=500 gr.\n"
                "6. NARX HISOBLAMA VA O'YLAB TOPMA: faqat aytilgan narsalarni qaytar. Agar audio faqat shovqin/sukut/'mmm' bo'lsa, items=[] qaytar.\n"
                "7. AYTILGAN HAR BIR TOVARNI QAYTAR, hatto katalogda bo'lmasa ham! 'query' ga: katalogda mosi bo'lsa katalogdagi nomini, "
                "bir nechta mosi bo'lsa (hajmi aytilmagan) yoki mosi bo'lmasa aytilgan so'zning o'zini yoz. HECH QAYSI tovarni tashlab ketma.\n"
                "8. 'yigirma beshta' = 25, 'bitta kola 1.5' = 1 dona 1.5 litrli kola.\n"
                "9. Mijoz ismi aytilsa ('Aliga nasiya') customer_query ga faqat ismni yoz: 'Ali'.\n"
                "10. HAR GAP HAM TOVAR EMAS. Kassir savol yoki boshqaruv buyrug'i ham aytadi: 'jami qancha bo'ldi', 'oxirgisini olib tashla', "
                "'savatni tozala', 'to'lovga o't', '... naqd oldim' (pul summasi), 'omborda nechta ... bor', '... narxi qancha', "
                "'bugungi savdo qancha', 'nima tugayapti'. Bunday gapni transcript ga so'zma-so'z yoz va items=[] qaytar.\n"
                "11. Katalog faqat aytilgan tovar nomini to'g'ri yozish uchun. Eshitilmagan tovarni katalogdan tanlab qo'yma: "
                "gap hech bir tovarga o'xshamasa, eshitganingni transcript ga yoz va items=[] qaytar."
            )
            prompt = (
                "Buyruqni toza JSON ga ajrat.\n"
                "AVVAL 'transcript' ga eshitilgan butun buyruqni boshidan oxirigacha so'zma-so'z yoz (faqat 'mmm', 'haligi' kabi parazitlarsiz): "
                "har bir tovar, son, hajm ('bir yarim litr'), ism va muddat ('o'n kunga') qolsin, hech narsani qisqartirma. "
                "KEYIN shu transcript'dagi HAR BIR tovarni items ga yoz.\n\n"
                f"MAHSULOTLAR KATALOGI:\n" + "\n".join(catalog_lines) + "\n"
            )
            if transcript:
                prompt += f"\nBUYRUQ: {transcript}"
            if also_heard:
                prompt += (
                    f"\nIZOH (BU IKKINCHI BUYRUQ EMAS, o'sha bitta gapning zaxira eshitilishi — "
                    f"faqat tushunarsiz so'zni aniqlashtir, tovarlarni ASLO ikki marta qo'shma): {also_heard}"
                )

            schema = {
                "type": "object",
                "properties": {
                    "transcript": {"type": "string"},
                    "items": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "query": {"type": "string"},
                                "quantity": {"type": "number"},
                                "unit": {"type": "string"},
                                "amount_uzs": {"type": "number"},
                            },
                            "required": ["query", "quantity"],
                        },
                    },
                    "customer_query": {"type": "string"},
                    "payment_mode": {"type": "string", "enum": ["CASH", "CARD", "NASIYA", ""]},
                    "due_days": {"type": "integer"},
                },
                "required": ["transcript", "items"],
            }
            parsed = _call_gemini_json(
                prompt,
                schema,
                system_instruction=system_instruction,
                thinking_level="minimal",
                model=settings.GEMINI_VOICE_MODEL,
                timeout_ms=4_000,
                total_ms=9_000,
                fast_first=True,
            )
            used_engine = "gemini"
        except Exception as exc:
            logger.warning("Gemini parse_sale fallback to local parser: %s", exc)

    if parsed is not None:
        parsed["transcript"] = transcript
        _restore_dropped_items(parsed, _local_parse_sale_text(transcript, products, customers))
    else:
        parsed = _local_parse_sale_text(transcript, products, customers)

    result = _resolve_sale_items_deterministic(shop, parsed, products, customers)
    result["transcript"] = transcript
    result["engine"] = used_engine
    return result


def scan_invoice_image(shop, image_bytes: bytes, mime_type: str = "image/jpeg") -> dict:
    if not image_bytes:
        raise BusinessError("Nakladnoy rasmi yuborilmadi.")
    if not has_gemini_key():
        raise BusinessError(
            "Rasmdan nakladnoy o'qish uchun serverda GEMINI_API_KEY sozlanishi kerak (aistudio.google.com/apikey dan bepul olinadi)."
        )

    products = _shop_index(shop)
    units = list(Unit.objects.filter(shop=shop, is_deleted=False))
    unit_by_short = {_norm(u.short_name): u for u in units}
    default_unit = unit_by_short.get("dona") or (units[0] if units else None)

    prompt = (
        "Bu yetkazib beruvchi nakladnoyi / fakturasi (bosma yoki qo'lda yozilgan) rasmi. "
        "Jadvaldagi BARCHA mahsulot qatorlarini aniq o'qi: mahsulot nomi, miqdori, o'lchov birligi va 1 birlik narxi (kelish narxi). "
        "Agar narx USD ($) da bo'lsa currency='USD', so'mda bo'lsa currency='UZS' qil. "
        "Yig'indi (jami) qatorlarini mahsulot sifatida QO'SHMA!"
    )
    schema = {
        "type": "object",
        "properties": {
            "supplier_name": {"type": "string"},
            "currency": {"type": "string", "enum": ["UZS", "USD"]},
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "raw_name": {"type": "string"},
                        "quantity": {"type": "number"},
                        "unit_short": {"type": "string"},
                        "unit_price": {"type": "number"},
                    },
                    "required": ["raw_name", "quantity", "unit_price"],
                },
            },
        },
        "required": ["items"],
    }
    raw = _call_gemini_json(
        [
            {"type": "text", "text": prompt},
            {"type": "image", "data": base64.b64encode(image_bytes).decode("utf-8"), "mime_type": mime_type},
        ],
        schema,
        capability="vision",
        timeout_ms=25_000,
        total_ms=35_000,
    )

    currency = "USD" if raw.get("currency") == "USD" else "UZS"
    usd_rate = shop.usd_rate or Decimal("12900")
    out_items = []
    grand_total = Decimal("0")

    for row in raw.get("items") or []:
        raw_name = str(row.get("raw_name") or "").strip()
        if not raw_name:
            continue
        qty = _round3(_to_dec(row.get("quantity"), Decimal("1")))
        if qty <= 0:
            qty = Decimal("1")
        price_raw = _to_dec(row.get("unit_price"), Decimal("0"))
        if price_raw < 0:
            price_raw = Decimal("0")
        unit_price_uzs = _round2(price_raw * usd_rate) if currency == "USD" else _round2(price_raw)
        subtotal_uzs = _round2(qty * unit_price_uzs)
        grand_total += subtotal_uzs

        unit_key = _UNIT_ALIASES.get(_norm(str(row.get("unit_short") or "")), _norm(str(row.get("unit_short") or "")))
        matched_unit = unit_by_short.get(unit_key) or default_unit
        matched_p, conf = _match_product(products, raw_name)

        out_items.append(
            {
                "raw_name": raw_name,
                "matched_product_id": matched_p.id if matched_p else None,
                "matched_product_uuid": str(matched_p.client_uuid) if matched_p else None,
                "matched_product_name": matched_p.name if matched_p else None,
                "confidence": conf,
                "quantity": float(qty),
                "unit_short": matched_p.base_unit.short_name if matched_p else (matched_unit.short_name if matched_unit else "dona"),
                "unit_id": matched_p.base_unit_id if matched_p else (matched_unit.id if matched_unit else None),
                "unit_price": float(price_raw),
                "unit_price_uzs": float(unit_price_uzs),
                "subtotal_uzs": float(subtotal_uzs),
            }
        )

    return {
        "supplier_name": str(raw.get("supplier_name") or "").strip(),
        "currency": currency,
        "items": out_items,
        "total_uzs": float(_round2(grand_total)),
        "engine": "gemini",
    }


def identify_product_image(shop, image_bytes: bytes, mime_type: str = "image/jpeg") -> dict:
    if not image_bytes:
        raise BusinessError("Mahsulot rasmi yuborilmadi.")
    if not has_gemini_key():
        raise BusinessError(
            "Rasmdan mahsulot aniqlash uchun serverda GEMINI_API_KEY sozlanishi kerak (aistudio.google.com/apikey)."
        )

    categories = list(Category.objects.filter(shop=shop, is_deleted=False))
    units = list(Unit.objects.filter(shop=shop, is_deleted=False))

    prompt = (
        "Bu savdo do'konidagi mahsulot rasmi. Qadoq yoki yorliqdan aniq o'zbek/rus tilida qisqa va tushunarli "
        "mahsulot nomini, mos kategoriyasini, o'lchov birligini (dona/kg/litr/pachka/m/quti), ko'rinsa shtrix-kodini "
        "va o'lcham/rang/xususiyatini (attributes_note) aniqla. "
        "name ichida brend, tovar turi va qadoqda yozilgan hajm yoki og'irlik ham bo'lsin: 'Makfa makaron 450 g'. "
        "Qadoqda ko'rinmagan narsani taxmin qilma; yozuv o'qilmasa name bo'sh qolsin."
    )
    schema = {
        "type": "object",
        "properties": {
            "name": {"type": "string"},
            "category_name": {"type": "string"},
            "unit_short": {"type": "string"},
            "barcode": {"type": "string"},
            "attributes_note": {"type": "string"},
        },
        "required": ["name"],
    }
    raw = _call_gemini_json(
        [
            {"type": "text", "text": prompt},
            {"type": "image", "data": base64.b64encode(image_bytes).decode("utf-8"), "mime_type": mime_type},
        ],
        schema,
        model=getattr(settings, "GEMINI_FAST_MODEL", "") or None,
        capability="vision",
        timeout_ms=18_000,
        total_ms=25_000,
    )

    unit_key = _UNIT_ALIASES.get(_norm(str(raw.get("unit_short") or "dona")), "dona")
    matched_unit = next((u for u in units if _norm(u.short_name) == unit_key), None) or (units[0] if units else None)
    # Rasmdan o'qilgan raqam ko'pincha xato chiqadi: nazorat raqami to'g'ri kelmasa olinmaydi
    barcode = normalize_barcode(str(raw.get("barcode") or ""))
    cat_key = _norm(str(raw.get("category_name") or ""))
    matched_cat = next((c for c in categories if cat_key and (cat_key in _norm(c.name) or _norm(c.name) in cat_key)), None)

    return {
        "name": str(raw.get("name") or "").strip()[:180],
        "category_name": str(raw.get("category_name") or "").strip(),
        "category_id": matched_cat.id if matched_cat else None,
        "unit_short": matched_unit.short_name if matched_unit else "dona",
        "base_unit_id": matched_unit.id if matched_unit else None,
        "barcode": barcode if gtin_valid(barcode) else "",
        "attributes_note": str(raw.get("attributes_note") or "").strip()[:120],
        "engine": "gemini",
    }


def _cited_pages(node) -> list[dict]:
    """Javobdagi haqiqiy veb-sahifa havolalari (url_citation)."""
    if isinstance(node, dict):
        own = [{"url": node["url"], "title": str(node.get("title") or "")}] if node.get("type") == "url_citation" and node.get("url") else []
        return own + [page for value in node.values() for page in _cited_pages(value)]
    if isinstance(node, list):
        return [page for value in node for page in _cited_pages(value)]
    return []


def find_barcode_on_web(raw_code: str) -> dict:
    """
    Hech bir bazada yo'q zavod kodini Google qidiruvi (Uzum, Olcha, Wildberries, Ozon va jahon saytlari) orqali topadi.
    Ko'p kalitli Gemini havzasidan foydalanadi. Manba sahifasi bo'lmasa yolg'on natija qaytarmaydi.
    """
    from apps.ai_assistant.key_pool import get_candidate_keys, record_failure, record_success

    code = normalize_barcode(raw_code)
    if not is_public_barcode(code):
        raise BusinessError("Bu zavod shtrix-kodi emas, internetdan topib bo'lmaydi.")
    candidates = get_candidate_keys("web_search")
    if not (settings.AI_WEB_SEARCH and candidates):
        raise BusinessError("Internetdan qidirish uchun Super Admin panelida Gemini API kaliti ulanishi kerak.")
    key = f"bc-web:{code}"
    cached = cache.get(key)
    if cached is not None:
        return cached
    from google import genai

    prompt = (
        f"Search the web (including uzum.uz, olcha.uz, wildberries, ozon, korzinka, and global EAN/GTIN catalogs) "
        f"for the product with the exact barcode (EAN/GTIN) {code}.\n"
        "Use only pages that show this exact number. Never guess from memory or from a similar number.\n"
        "Reply with ONE line: the product name with brand and size, in Uzbek Latin or Russian as sold in Uzbekistan. "
        "If no page shows this exact number, reply exactly NONE."
    )
    text = ""
    pages: list[dict] = []
    ok = False
    for entry in candidates:
        try:
            client = genai.Client(
                api_key=entry.api_key,
                http_options={"timeout": 16_000, "retry_options": {"attempts": 1}},
            )
            answer = client.interactions.create(
                model=entry.model_name or settings.GEMINI_FAST_MODEL,
                input=prompt,
                tools=[{"type": "google_search"}],
                store=False,
            )
            text = (answer.output_text or "").strip()
            pages = _cited_pages(answer.model_dump(mode="json"))
            record_success(entry)
            ok = True
            break
        except Exception as exc:
            record_failure(entry, exc)
            logger.warning("Internetdan qidirish '%s' kalitida ishlamadi: %s", entry.name, type(exc).__name__)
            continue
    if not ok:
        raise BusinessError("Internetdan hozir qidirib bo'lmadi. Qadoqni rasmga oling yoki nomini yozing.")
    name = text.splitlines()[0].strip(" *\"") if text else ""
    if not pages or not name or name.upper().startswith("NONE"):
        result = {"found": False}
    else:
        result = {"found": True, "name": name[:180], "source_url": pages[0]["url"], "source_title": pages[0]["title"][:120]}
    cache.set(key, result, 24 * 3600)
    return result


def generate_daily_insights(shop, user) -> dict:
    """100% SQL/Decimal bilan aniq hisoblangan KPI + qisqa o'zbekcha AI tavsiyalar."""
    today = timezone.localdate()
    yesterday = today - timedelta(days=1)
    week_ago = today - timedelta(days=7)
    can_cost = user.role != "EMPLOYEE" or user_can(user, "can_view_cost_price")

    def day_stats(d):
        qs = Sale.objects.filter(shop=shop, is_deleted=False, is_returned=False, sold_at__date=d)
        agg = qs.aggregate(
            gross=Sum("total_amount"),
            disc=Sum("discount_amount"),
            ret=Sum("returned_amount"),
            cash=Sum("paid_cash"),
            card=Sum("paid_card"),
            debt=Sum("debt_amount"),
        )
        gross = agg["gross"] or Decimal("0")
        disc = agg["disc"] or Decimal("0")
        ret = agg["ret"] or Decimal("0")
        net = max(Decimal("0"), gross - disc - ret)
        profit = None
        if can_cost:
            cost_sum = (
                SaleItem.objects.filter(sale__in=qs)
                .aggregate(c=Sum((F("quantity") - F("returned_quantity")) * F("cost_price_snapshot")))["c"]
                or Decimal("0")
            )
            profit = _round2(net - cost_sum)
        return {
            "count": qs.count(),
            "net_sales": float(_round2(net)),
            "profit": float(profit) if profit is not None else None,
            "cash": float(_round2(agg["cash"] or Decimal("0"))),
            "card": float(_round2(agg["card"] or Decimal("0"))),
            "nasiya": float(_round2(agg["debt"] or Decimal("0"))),
        }

    today_kpi = day_stats(today)
    yest_kpi = day_stats(yesterday)
    delta_pct = None
    if yest_kpi["net_sales"] > 0:
        delta_pct = round(((today_kpi["net_sales"] - yest_kpi["net_sales"]) / yest_kpi["net_sales"]) * 100, 1)

    top_rows = list(
        SaleItem.objects.filter(
            sale__shop=shop,
            sale__is_deleted=False,
            sale__is_returned=False,
            sale__sold_at__date__gte=week_ago,
        )
        .values("product__name")
        .annotate(rev=Sum("subtotal"), qty=Sum("quantity"))
        .order_by("-rev")[:5]
    )
    top_products = [
        {"name": r["product__name"] or "Tovar", "revenue": float(_round2(r["rev"] or Decimal("0"))), "qty": float(r["qty"] or 0)}
        for r in top_rows
    ]

    low_stock_qs = Product.objects.filter(shop=shop, is_deleted=False, stock_qty__lte=F("min_stock")).select_related("base_unit").order_by("stock_qty")[:8]
    low_stock = [
        {"id": p.id, "name": p.name, "stock_qty": float(p.stock_qty), "min_stock": float(p.min_stock), "unit": p.base_unit.short_name}
        for p in low_stock_qs
    ]

    exp_limit = today + timedelta(days=7)
    exp_qs = (
        Product.objects.filter(shop=shop, is_deleted=False, expiry_date__isnull=False, expiry_date__lte=exp_limit, stock_qty__gt=0)
        .select_related("base_unit")
        .order_by("expiry_date")[:8]
    )
    expiring = [
        {
            "id": p.id,
            "name": p.name,
            "expiry_date": p.expiry_date.isoformat(),
            "days_left": (p.expiry_date - today).days,
            "stock_qty": float(p.stock_qty),
            "unit": p.base_unit.short_name,
        }
        for p in exp_qs
    ]

    overdue_qs = Debt.objects.filter(shop=shop, is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"], due_date__lt=today)
    overdue_sum = overdue_qs.aggregate(s=Sum("remaining_amount"))["s"] or Decimal("0")
    overdue_count = overdue_qs.count()

    today_due_qs = Debt.objects.filter(shop=shop, is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"], due_date=today)
    today_due_sum = today_due_qs.aggregate(s=Sum("remaining_amount"))["s"] or Decimal("0")

    cash_in = CashboxTransaction.objects.filter(shop=shop, is_deleted=False, direction="IN").aggregate(s=Sum("amount"))["s"] or Decimal("0")
    cash_out = CashboxTransaction.objects.filter(shop=shop, is_deleted=False, direction="OUT").aggregate(s=Sum("amount"))["s"] or Decimal("0")
    cash_balance = float(_round2(cash_in - cash_out))

    metrics = {
        "shop_type": shop.shop_type,
        "today": today_kpi,
        "yesterday_sales": yest_kpi["net_sales"],
        "delta_pct": delta_pct,
        "top_products": top_products,
        "low_stock": low_stock,
        "expiring": expiring,
        "overdue_debts_count": overdue_count,
        "overdue_debts_sum": float(_round2(overdue_sum)),
        "today_due_debts_sum": float(_round2(today_due_sum)),
        "cash_balance": cash_balance,
    }

    # Deterministik aniq tavsiyalar (har doim 100% rost raqamlar!)
    bullets = []
    if today_kpi["count"] > 0:
        cmp_str = ""
        if delta_pct is not None:
            cmp_str = f" (kechagidan {'+' if delta_pct >= 0 else ''}{delta_pct}%)"
        prof_str = f", sof foyda {_fmt_uzs(today_kpi['profit'])}" if today_kpi["profit"] is not None else ""
        bullets.append(f"Bugun {today_kpi['count']} ta savdoda {_fmt_uzs(today_kpi['net_sales'])}{cmp_str}{prof_str} bo'ldi.")
    else:
        bullets.append("Bugun hali savdo amalga oshirilmagan.")

    if top_products:
        names = ", ".join(f"{t['name']} ({_fmt_uzs(t['revenue'])})" for t in top_products[:3])
        bullets.append(f"Haftaning eng xaridorgir tovarlari: {names}.")

    if expiring:
        expired_cnt = sum(1 for e in expiring if e["days_left"] < 0)
        soon_cnt = len(expiring) - expired_cnt
        sample_names = ", ".join(e["name"] for e in expiring[:3])
        if expired_cnt:
            bullets.append(f"DIQQAT! {expired_cnt} ta mahsulotning yaroqlilik muddati o'tgan, {soon_cnt} tasi 7 kunda tugaydi ({sample_names}) — darhol tekshiring!")
        else:
            bullets.append(f"Yaroqlilik muddati yaqin ({len(expiring)} ta): {sample_names} — tezroq sotish uchun chegirma qo'yish tavsiya etiladi.")

    if low_stock:
        names = ", ".join(f"{p['name']} ({p['stock_qty']} {p['unit']})" for p in low_stock[:3])
        bullets.append(f"Omborda tugab borayotgan tovarlar ({len(low_stock)} ta): {names} — yangi kirim rejalashtiring.")

    if overdue_count > 0:
        bullets.append(f"Muddati o'tgan {overdue_count} ta nasiya bor (jami {_fmt_uzs(overdue_sum)}) — mijozlarga eslatma yuboring.")
    elif today_due_sum > 0:
        bullets.append(f"Bugun qaytarish muddati kelgan nasiyalar jami {_fmt_uzs(today_due_sum)}.")

    used_engine = "deterministic"
    if has_gemini_key():
        try:
            prompt = (
                "Sen do'kon egasining samimiy, qisqa va aniq o'zbek tilidagi biznes maslahatchisisan. "
                "Quyidagi HAQIQIY raqamlarga qarab, do'kon egasi darhol foyda oladigan 4 ta qisqa tavsiya yoz. "
                "HECH QANDAY yangi raqam o'ylab topma, faqat berilgan aniq raqamlardan foydalan!\n"
                f"MA'LUMOTLAR: {json.dumps(metrics, ensure_ascii=False)}"
            )
            schema = {
                "type": "object",
                "properties": {
                    "bullets": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["bullets"],
            }
            cache_key = f"ai-insights:{shop.id}:{int(can_cost)}"
            ready = cache.get(cache_key)
            if not ready:
                ai_out = _call_gemini_json(prompt, schema)
                ready = [str(b).strip() for b in (ai_out.get("bullets") or [])[:5] if str(b).strip()]
                if ready:
                    cache.set(cache_key, ready, 30 * 60)
            if ready:
                bullets = ready
                used_engine = "gemini"
        except Exception as exc:
            logger.warning("Gemini insights fallback to deterministic: %s", exc)

    return {
        "metrics": metrics,
        "bullets": bullets,
        "engine": used_engine,
        "gemini_configured": has_gemini_key(),
    }


def question_period(question: str, today):
    """Savolning o'zida aytilgan davr: 'kecha', 'shu hafta', 'o'tgan oy'... Aytilmagan bo'lsa None."""
    q = _norm(question)
    last = bool(re.search(r"\bo ?tgan (hafta|oy)", q))
    this = bool(re.search(r"\b(shu|bu)\b", q))
    if re.search(r"\bhafta", q):
        monday = today - timedelta(days=today.weekday())
        if last:
            return monday - timedelta(days=7), monday - timedelta(days=1)
        return (monday if this else today - timedelta(days=6)), today
    if last:
        end = today.replace(day=1) - timedelta(days=1)
        return end.replace(day=1), end
    if re.search(r"\b(shu|bu) oy", q):
        return today.replace(day=1), today
    if re.search(r"\b(oxirgi|bir|songgi) oy\b", q):
        return today - timedelta(days=29), today
    if re.search(r"\b(shu|bu) yil", q):
        return today.replace(month=1, day=1), today
    if re.search(r"\bkecha(gi|ning|dan)?\b", q):
        return today - timedelta(days=1), today - timedelta(days=1)
    if re.search(r"\bbugun", q):
        return today, today
    return None


def use_ai_quota(shop) -> bool:
    """Do'konning kunlik AI chegarasidan bitta so'rov oladi (ilova va Telegram uchun umumiy)."""
    key = f"ai-used:{shop.id}:{timezone.localdate()}"
    cache.add(key, 0, 26 * 3600)
    try:
        used = cache.incr(key)
    except ValueError:
        used = 1
    return used <= settings.AI_DAILY_LIMIT_PER_SHOP


def answer_report_question(
    shop,
    user,
    question: str = "",
    start_date=None,
    end_date=None,
    audio_bytes: bytes | None = None,
    audio_mime: str = "audio/webm",
) -> dict:
    """
    AI Hisobot Savol-Javob (matn yoki ovoz bilan):
    Barcha raqamlar 100% SQL/Decimal orqali bazadan olinadi — AI hech qachon raqam o'ylab topmaydi!
    """
    from apps.inventory.models import Supplier
    from apps.reports.services import cash_flow, cashbox_summary, period_totals, stock_value, top_products

    today = timezone.localdate()
    start = start_date or today
    end = end_date or today
    if not question.strip() and not audio_bytes:
        raise BusinessError("Savol yozing yoki ovoz bilan ayting.")
    if audio_bytes and not question.strip():
        question = transcribe_audio(audio_bytes, audio_mime)
    # "Kecha", "shu hafta" deb so'ralsa hisob ham shu davr uchun olinadi
    start, end = question_period(question, today) or (start, end)

    totals = period_totals(shop, start, end)
    can_profit = user_can(user, "can_view_reports")
    cbox = cashbox_summary(shop)
    sval = stock_value(shop)
    customer_debt = float(
        Debt.objects.filter(shop=shop, is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"]).aggregate(s=Sum("remaining_amount"))["s"]
        or 0
    )
    supplier_debt = float(
        Supplier.objects.filter(shop=shop, is_deleted=False, balance__gt=0).aggregate(s=Sum("balance"))["s"] or 0
    )
    low_stock = [
        {"name": p.name, "stock_qty": float(p.stock_qty), "min_stock": float(p.min_stock), "unit": p.base_unit.short_name}
        for p in Product.objects.filter(shop=shop, is_deleted=False, stock_qty__lte=F("min_stock")).select_related("base_unit")[:10]
    ]
    top_debtors = [
        {"customer": d.customer.full_name, "remaining": float(d.remaining_amount), "due_date": str(d.due_date)}
        for d in Debt.objects.filter(shop=shop, is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"])
        .select_related("customer")
        .order_by("-remaining_amount")[:6]
    ]
    top_suppliers = [
        {"supplier": s.name, "debt": float(s.balance)}
        for s in Supplier.objects.filter(shop=shop, is_deleted=False, balance__gt=0).order_by("-balance")[:6]
    ]

    facts = {
        "period": f"{start} .. {end}",
        "sales_count": totals["sales_count"],
        "net_sales": float(totals["net_sales"]),
        "sales_cash": float(totals["sales_cash"]),
        "sales_card": float(totals["sales_card"]),
        "nasiya_issued": float(totals["nasiya_issued"]),
        "nasiya_collected": float(totals["nasiya_collected"]),
        "returns_total": float(totals["returns_total"]),
        "expenses_total": float(totals["expenses_total"]),
        "salaries_total": float(totals["salaries_total"]),
        "gross_profit": float(totals["gross_profit"]) if can_profit else None,
        "net_profit": float(totals["net_profit"]) if can_profit else None,
        "stock_in_total": float(totals["stock_in_total"]),
        "stock_in_paid": float(totals["stock_in_paid"]),
        "stock_in_debt": float(totals["stock_in_debt"]),
        "supplier_payments_total": float(totals["supplier_payments_total"]),
        "cash_in_total": float(totals["cash_in_total"]),
        "cash_out_total": float(totals["cash_out_total"]),
        "cashbox_balance": cbox,
        "stock_value": sval,
        "customer_debt_total": customer_debt,
        "supplier_debt_total": supplier_debt,
        "top_products": top_products(shop, start, end, limit=6),
        "cash_flow": cash_flow(shop, start, end),
        "low_stock": low_stock,
        "top_debtors": top_debtors,
        "top_suppliers_debt": top_suppliers,
    }

    # Google'ga mijoz va ta'minotchi ismi emas, belgi boradi. Javobda belgi o'rniga ism qo'yiladi
    aliases = {}
    for rows, key, label in ((top_debtors, "customer", "MIJOZ"), (top_suppliers, "supplier", "TAMINOTCHI")):
        for n, row in enumerate(rows, 1):
            aliases[f"{label}_{n}"] = row[key]
            row[key] = f"{label}_{n}"

    q_text = question.strip()
    answer = ""
    used_engine = "deterministic"

    if has_gemini_key():
        try:
            sys_inst = (
                "Sen SavdoPOS do'kon egasining moliyaviy AI tahlilchisisan. "
                "O'zbek tilida qisqa, tushunarli va aniq javob ber (3-6 qator). "
                "QAT'IY QOIDA: FAQAT quyidagi JSON dagi HAQIQIY raqamlardan foydalan, hech qachon taxminiy raqam yozma! "
                "Savol javobi JSON da bo'lmasa, shuni ochiq ayt. Pulni '1 250 000 so'm' ko'rinishida yoz."
            )
            prompt = f"DAVR HISOBOTI (100% HAQIQIY RAQAMLAR):\n{json.dumps(facts, ensure_ascii=False)}\n"
            if q_text:
                prompt += f"\nSAVOL: {q_text}"
            schema = {
                "type": "object",
                "properties": {
                    "question": {"type": "string"},
                    "answer": {"type": "string"},
                },
                "required": ["answer"],
            }
            fast_model = getattr(settings, "GEMINI_FAST_MODEL", "gemini-3.5-flash-lite") or "gemini-3.5-flash-lite"
            out = _call_gemini_json(prompt, schema, system_instruction=sys_inst, thinking_level="minimal", model=fast_model)
            if out.get("answer"):
                answer = re.sub(r"(?:MIJOZ|TAMINOTCHI)_\d+", lambda m: aliases.get(m.group(), m.group()), str(out["answer"]).strip())
                if out.get("question") and not q_text:
                    q_text = str(out["question"]).strip()
                used_engine = "gemini"
        except Exception as exc:
            logger.warning("Gemini ask_report fallback to deterministic: %s", exc)

    if not answer:
        qn = _norm(q_text)
        parts = [f"Davr ({start} — {end}) bo'yicha aniq hisobot:"]
        if any(w in qn for w in ("qarz", "nasiya", "taminotchi")):
            parts.append(f"• Mijozlardan olinadigan qarz: {_fmt_uzs(customer_debt)}")
            parts.append(f"• Ta'minotchilarga bizning qarzimiz: {_fmt_uzs(supplier_debt)}")
            parts.append(f"• Davrda berilgan nasiya: {_fmt_uzs(totals['nasiya_issued'])}, yig'ilgan: {_fmt_uzs(totals['nasiya_collected'])}")
        elif any(w in qn for w in ("ombor", "tovar", "qoldiq", "tugay")):
            parts.append(f"• Omborda {sval['products_count']} xil tovar bor.")
            parts.append(f"• Kelish narxida qiymati: {_fmt_uzs(sval['cost'])}, sotish narxida: {_fmt_uzs(sval['sell'])}")
            if low_stock:
                parts.append("• Kam qolganlar: " + ", ".join(f"{x['name']} ({x['stock_qty']} {x['unit']})" for x in low_stock[:4]))
        else:
            parts.append(f"• Savdo ({totals['sales_count']} ta): {_fmt_uzs(totals['net_sales'])} (Naqd: {_fmt_uzs(totals['sales_cash'])}, Karta: {_fmt_uzs(totals['sales_card'])})")
            if can_profit:
                parts.append(f"• Sof foyda: {_fmt_uzs(totals['net_profit'])} | Xarajat: {_fmt_uzs(totals['expenses_total'])} | Oylik: {_fmt_uzs(totals['salaries_total'])}")
            parts.append(f"• Kelgan tovarlar (kirim): {_fmt_uzs(totals['stock_in_total'])} (to'langan: {_fmt_uzs(totals['stock_in_paid'])}, qarz qolgan: {_fmt_uzs(totals['stock_in_debt'])})")
            parts.append(f"• Kassadagi qoldiq: {_fmt_uzs(cbox['total'])} | Ombor qiymati (kelish): {_fmt_uzs(sval['cost'])}")
        answer = "\n".join(parts)

    return {
        "question": q_text,
        "answer": answer,
        "engine": used_engine,
        "period": {"start_date": str(start), "end_date": str(end)},
    }
