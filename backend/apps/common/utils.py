from datetime import timedelta
from decimal import Decimal, InvalidOperation

from django.utils import timezone
from django.utils.dateparse import parse_datetime

from apps.common.exceptions import BusinessError

MONEY = Decimal("0.01")
QTY = Decimal("0.001")
MAX_VALUE = Decimal("99999999999")


def normalize_phone(raw) -> str:
    """'+998 90 111-22-33' / '901112233' -> '+998901112233'. Chala raqam uchun '' qaytaradi."""
    digits = "".join(ch for ch in str(raw or "") if ch.isdigit())
    if len(digits) == 9:
        digits = "998" + digits
    if len(digits) < 11 or len(digits) > 15:
        return ""
    return "+" + digits


def to_decimal(value, label="Qiymat", *, minimum=None, positive=False, quant=None) -> Decimal:
    try:
        result = Decimal(str(value if value not in (None, "") else 0))
    except (InvalidOperation, ValueError):
        raise BusinessError(f"{label} noto'g'ri kiritilgan.")
    if not result.is_finite() or abs(result) > MAX_VALUE:
        raise BusinessError(f"{label} noto'g'ri kiritilgan.")
    if quant is not None:
        result = result.quantize(quant)
    if positive and result <= 0:
        raise BusinessError(f"{label} 0 dan katta bo'lishi kerak.")
    if minimum is not None and result < minimum:
        raise BusinessError(f"{label} {minimum} dan kichik bo'lishi mumkin emas.")
    return result


def parse_client_datetime(raw):
    """Telefon yuborgan vaqt. Bo'sh yoki kelajakdagi vaqt o'rniga server vaqti olinadi."""
    now = timezone.now()
    if not raw:
        return now
    value = parse_datetime(raw) if isinstance(raw, str) else raw
    if value is None:
        return now
    if timezone.is_naive(value):
        value = timezone.make_aware(value)
    return now if value > now + timedelta(minutes=5) else value
