import logging
from datetime import datetime, time, timedelta
from decimal import Decimal

from django.conf import settings
from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone

from apps.common.models import lock_shop
from apps.audit.models import log_audit
from apps.common.exceptions import BusinessError
from apps.common.utils import MONEY, parse_client_datetime, to_decimal
from apps.nasiya.models import Debt, DebtPayment, ScheduledSMS
from apps.nasiya.sms_providers import get_sms_provider
from apps.shops.models import Shop

logger = logging.getLogger(__name__)


REMINDER_TYPES = ("REMINDER_3D", "REMINDER_2D", "REMINDER_1D", "REMINDER_0D")
PAYMENT_SMS_TYPES = ("PARTIAL_PAYMENT", "PAID_OFF")


def format_uzs(amount: Decimal) -> str:
    return f"{int(Decimal(str(amount))):,}".replace(",", " ") + " so'm"


def build_sms_text(debt: Debt, sms_type: str, paid_amount: Decimal | None = None) -> str:
    shop_name = debt.shop.name
    customer_name = debt.customer.full_name
    remaining_str = format_uzs(debt.remaining_amount)
    due_str = debt.due_date.strftime("%d.%m.%Y")

    if sms_type == "ON_CREATE":
        return (
            f"Hurmatli {customer_name}! '{shop_name}' do'konidan {format_uzs(debt.total_amount)} "
            f"miqdorida nasiya rasmiylashtirildi. Qolgan qarz: {remaining_str}. "
            f"Qaytarish sanasi: {due_str}. Tel: {debt.shop.phone}"
        )
    if sms_type == "PARTIAL_PAYMENT":
        paid_str = format_uzs(paid_amount or Decimal("0"))
        return (
            f"Hurmatli {customer_name}! '{shop_name}' do'koniga {paid_str} nasiya to'lovi qabul qilindi. "
            f"Qolgan qarz: {remaining_str}. Qaytarish sanasi: {due_str}. Tel: {debt.shop.phone}"
        )
    if sms_type == "PAID_OFF":
        paid_str = format_uzs(paid_amount or Decimal("0"))
        return (
            f"Hurmatli {customer_name}! '{shop_name}' do'koniga {paid_str} to'lov qabul qilindi. "
            f"Nasiya qarzingiz to'liq yopildi! Ishonchingiz uchun rahmat. Tel: {debt.shop.phone}"
        )
    if sms_type == "REMINDER_3D":
        return (
            f"Eslatma ({shop_name}): Hurmatli {customer_name}, nasiya to'lov muddatingizga 3 kun qoldi ({due_str}). "
            f"Qolgan qarz: {remaining_str}. Tel: {debt.shop.phone}"
        )
    if sms_type == "REMINDER_2D":
        return (
            f"Eslatma ({shop_name}): Hurmatli {customer_name}, nasiya to'lov muddatingizga 2 kun qoldi ({due_str}). "
            f"Qolgan qarz: {remaining_str}. Tel: {debt.shop.phone}"
        )
    if sms_type == "REMINDER_1D":
        return (
            f"Eslatma ({shop_name}): Hurmatli {customer_name}, ertaga ({due_str}) nasiya to'lov muddati. "
            f"Qolgan qarz: {remaining_str}. Tel: {debt.shop.phone}"
        )
    # REMINDER_0D
    return (
        f"Eslatma ({shop_name}): Hurmatli {customer_name}, bugun ({due_str}) nasiya to'lov kuni. "
        f"Qolgan qarz: {remaining_str}. Iltimos, o'z vaqtida to'lovni amalga oshiring. Tel: {debt.shop.phone}"
    )


def _make_reminder_dt(target_date) -> datetime:
    # Default daily reminder dispatch at 09:00 Asia/Tashkent
    naive = datetime.combine(target_date, time(9, 0, 0))
    return timezone.make_aware(naive, timezone.get_current_timezone())


@transaction.atomic
def schedule_five_sms_for_debt(debt: Debt) -> list[ScheduledSMS]:
    """
    Creates the 5 confirmed SMS records for a Nasiya debt:
      1) ON_CREATE    - immediately
      2) REMINDER_3D  - 3 days before due_date
      3) REMINDER_2D  - 2 days before due_date
      4) REMINDER_1D  - 1 day before due_date
      5) REMINDER_0D  - on due_date
    Idempotent via get_or_create on (debt, sms_type).
    """
    now = timezone.now()
    schedule_plan = [
        ("ON_CREATE", now),
        ("REMINDER_3D", _make_reminder_dt(debt.due_date - timedelta(days=3))),
        ("REMINDER_2D", _make_reminder_dt(debt.due_date - timedelta(days=2))),
        ("REMINDER_1D", _make_reminder_dt(debt.due_date - timedelta(days=1))),
        ("REMINDER_0D", _make_reminder_dt(debt.due_date)),
    ]

    created_records = []
    for sms_type, when_dt in schedule_plan:
        # Skip past reminder dates (except ON_CREATE which always fires immediately)
        if sms_type != "ON_CREATE" and timezone.localdate(when_dt) < timezone.localdate():
            continue
        sms_obj, _ = ScheduledSMS.objects.get_or_create(
            debt=debt,
            sms_type=sms_type,
            defaults={
                "shop": debt.shop,
                "phone": debt.customer.phone,
                "message": build_sms_text(debt, sms_type),
                "scheduled_for": when_dt,
                "status": "PENDING",
            },
        )
        created_records.append(sms_obj)
    return created_records


def _touch(debt: Debt):
    """Telefonlar nasiyaning yangi SMS holatini keyingi sinxronda olishi uchun."""
    Debt.objects.get(pk=debt.pk).save(update_fields=["sync_version"])


def cancel_pending_sms_for_debt(debt: Debt, *, include_payments: bool = False) -> int:
    """Qarz yopilganda eslatmalarni, bekor qilinganda esa barcha kutilayotgan SMSlarni bekor qiladi."""
    qs = ScheduledSMS.objects.filter(debt=debt, status__in=["PENDING", "FAILED"])
    if not include_payments:
        qs = qs.filter(sms_type__in=("ON_CREATE", *REMINDER_TYPES))
    return qs.update(status="CANCELLED", updated_at=timezone.now())


def dispatch_single_sms(sms: ScheduledSMS, now=None) -> ScheduledSMS:
    """
    Bitta SMS yuboradi. Avval yozuv "SENDING" holatiga band qilinadi, shu sabab
    ikki worker bir vaqtda ishlasa ham bitta SMS ikki marta ketmaydi.
    """
    claimed = ScheduledSMS.objects.filter(pk=sms.pk, status__in=["PENDING", "FAILED"]).update(
        status="SENDING", updated_at=timezone.now()
    )
    sms = ScheduledSMS.objects.select_related("debt__customer", "debt__shop", "shop").get(pk=sms.pk)
    if not claimed:
        return sms
    debt, shop = sms.debt, sms.shop

    def finish(status, error="", failed_attempt=False):
        sms.status = status
        sms.last_error = error[:500]
        sms.retry_count += 1 if failed_attempt else 0
        sms.save()
        _touch(debt)
        return sms

    is_payment_sms = sms.sms_type in PAYMENT_SMS_TYPES
    if debt.is_deleted or debt.status == "CANCELLED":
        return finish("CANCELLED")
    if not is_payment_sms and (debt.status == "PAID" or debt.remaining_amount <= 0):
        return finish("CANCELLED")
    # Kechikib qolgan "3 kun qoldi" kabi eslatma endi noto'g'ri ma'lumot beradi
    if sms.sms_type in REMINDER_TYPES and timezone.localdate(sms.scheduled_for) < timezone.localdate(now or timezone.now()):
        return finish("CANCELLED", "Eslatma vaqti o'tib ketgan.")
    if not shop.sms_enabled or not shop.is_active:
        sms.status, sms.last_error = "PENDING", "Do'kon uchun SMS xizmati o'chirilgan yoki do'kon faol emas."
        sms.save()
        return sms
    if shop.sms_balance <= 0:
        return finish("FAILED", "SMS balansi tugagan.", failed_attempt=True)

    # Eslatmalarda qisman to'lovdan keyingi haqiqiy qolgan qarz matni yangilanadi;
    # to'lov cheki SMSi esa o'sha to'lov paytidagi aniq matni bilan ketadi.
    if not is_payment_sms or not sms.message:
        sms.message = build_sms_text(debt, sms.sms_type)
    provider = get_sms_provider()
    try:
        sms.provider_message_id = provider.send(sms.phone, sms.message, sender_name=shop.sms_sender_name)
    except Exception as exc:  # provayder yoki tarmoq xatosi
        logger.warning("SMS #%s yuborilmadi: %s", sms.pk, exc)
        return finish("FAILED", str(exc), failed_attempt=True)

    sms.provider_name = provider.name
    sms.sent_at = timezone.now()
    finish("SENT")
    Shop.objects.filter(pk=shop.pk).update(sms_balance=F("sms_balance") - 1)
    log_audit(
        shop=shop,
        action="SMS",
        entity_type="ScheduledSMS",
        entity_id=sms.id,
        summary=f"SMS yuborildi ({sms.get_sms_type_display()}) -> {sms.phone}",
    )
    return sms


@transaction.atomic
def create_debt_with_sms_schedule(
    *,
    shop,
    customer,
    sale=None,
    total_amount: Decimal,
    initial_payment: Decimal = Decimal("0"),
    due_date,
    issued_date=None,
    items_summary: str = "",
    note: str = "",
    created_by=None,
    client_uuid=None,
) -> Debt:
    total_amount = to_decimal(total_amount, "Nasiya summasi", positive=True, quant=MONEY)
    initial_payment = to_decimal(initial_payment, "Boshlang'ich to'lov", minimum=0, quant=MONEY)
    if initial_payment > total_amount:
        raise BusinessError("Boshlang'ich to'lov nasiya summasidan katta.")
    issued_date = issued_date or timezone.localdate()
    if due_date < issued_date:
        raise BusinessError("Qaytarish sanasi berilgan sanadan oldin bo'lishi mumkin emas.")
    remaining = total_amount - initial_payment
    kwargs = {"client_uuid": client_uuid} if client_uuid else {}

    debt = Debt.objects.create(
        shop=shop,
        customer=customer,
        sale=sale,
        items_summary=items_summary,
        total_amount=total_amount,
        initial_payment=initial_payment,
        remaining_amount=remaining,
        issued_date=issued_date,
        due_date=due_date,
        status="PAID" if remaining == 0 else ("PARTIAL" if initial_payment > 0 else "OPEN"),
        note=(note or "")[:255],
        created_by=created_by,
        **kwargs,
    )
    if remaining > 0:
        for sms in schedule_five_sms_for_debt(debt):
            # Tashqi SMS xizmati faqat tranzaksiya saqlangandan keyin chaqiriladi.
            # Productionda (SMS_INLINE_DISPATCH=False) buni alohida worker bajaradi.
            if sms.sms_type == "ON_CREATE" and settings.SMS_INLINE_DISPATCH:
                transaction.on_commit(lambda sms=sms: dispatch_single_sms(sms))
    return debt


def _open_status(debt: Debt) -> str:
    if debt.due_date < timezone.localdate():
        return "OVERDUE"
    return "PARTIAL" if debt.paid_total > 0 else "OPEN"


@transaction.atomic
def apply_debt_payment(
    *,
    debt: Debt,
    amount: Decimal,
    payment_method: str = "CASH",
    note: str = "",
    received_by=None,
    client_uuid=None,
    paid_at=None,
) -> DebtPayment:
    lock_shop(debt.shop_id)
    from apps.sales.services import check_method, record_cash

    amount = to_decimal(amount, "To'lov summasi", positive=True, quant=MONEY)
    debt = Debt.objects.select_for_update().get(pk=debt.pk)
    if debt.status in ("PAID", "CANCELLED"):
        raise BusinessError("Ushbu nasiya allaqachon yopilgan.")
    if amount > debt.remaining_amount:
        raise BusinessError(f"To'lov qolgan qarzdan katta. Qolgan qarz: {format_uzs(debt.remaining_amount)}")

    kwargs = {"client_uuid": client_uuid} if client_uuid else {}
    payment = DebtPayment.objects.create(
        shop=debt.shop,
        debt=debt,
        amount=amount,
        payment_method=check_method(payment_method),
        note=(note or "")[:255],
        received_by=received_by,
        paid_at=parse_client_datetime(paid_at),
        **kwargs,
    )
    debt.remaining_amount -= amount
    debt.status = "PAID" if debt.remaining_amount == 0 else _open_status(debt)
    if debt.status == "PAID":
        cancel_pending_sms_for_debt(debt)
    debt.save(update_fields=["remaining_amount", "status"])
    record_cash(
        shop=debt.shop,
        user=received_by,
        direction="IN",
        source="DEBT_PAYMENT",
        method=payment_method,
        amount=amount,
        reference_id=f"DEBT-{debt.id}",
        note=f"Nasiya to'lovi: {debt.customer.full_name}",
        occurred_at=payment.paid_at,
    )
    # Qisman to'lov yoki to'liq yopish bo'yicha darhol mijozga SMS yuborish
    pay_sms_type = "PAID_OFF" if debt.remaining_amount == 0 else "PARTIAL_PAYMENT"
    pay_sms, _ = ScheduledSMS.objects.get_or_create(
        payment=payment,
        sms_type=pay_sms_type,
        defaults={
            "shop": debt.shop,
            "debt": debt,
            "phone": debt.customer.phone,
            "message": build_sms_text(debt, pay_sms_type, paid_amount=amount),
            "scheduled_for": timezone.now(),
            "status": "PENDING",
        },
    )
    if settings.SMS_INLINE_DISPATCH:
        transaction.on_commit(lambda sms=pay_sms: dispatch_single_sms(sms))
    return payment


def reduce_debt_for_return(debt: Debt, amount: Decimal, *, cancelled: bool) -> Decimal:
    """Tovar qaytganda qarzni kamaytiradi va kamaygan summani qaytaradi (tranzaksiya ichida chaqiriladi)."""
    debt = Debt.objects.select_for_update().get(pk=debt.pk)
    reduced = min(amount, debt.remaining_amount)
    debt.remaining_amount -= reduced
    debt.returned_amount += reduced
    if cancelled:
        debt.status = "CANCELLED"
    elif debt.remaining_amount == 0:
        debt.status = "PAID"
    if debt.remaining_amount == 0:
        cancel_pending_sms_for_debt(debt, include_payments=cancelled)
    debt.save(update_fields=["remaining_amount", "returned_amount", "status"])
    return reduced


@transaction.atomic
def reschedule_debt(*, debt: Debt, due_date, user) -> Debt:
    lock_shop(debt.shop_id)
    debt = Debt.objects.select_for_update().get(pk=debt.pk)
    if debt.remaining_amount <= 0:
        raise BusinessError("Yopilgan nasiya muddatini o'zgartirib bo'lmaydi.")
    if not due_date or due_date < timezone.localdate():
        raise BusinessError("Yangi muddat bugundan oldin bo'lishi mumkin emas.")
    old, debt.due_date = debt.due_date, due_date
    debt.status = _open_status(debt)
    debt.save(update_fields=["due_date", "status"])
    ScheduledSMS.objects.filter(debt=debt, sms_type__in=REMINDER_TYPES).delete()
    schedule_five_sms_for_debt(debt)
    log_audit(
        shop=debt.shop, user=user, action="UPDATE", entity_type="Debt", entity_id=debt.id,
        summary=f"Nasiya muddati o'zgardi: {debt.customer.full_name} {old} -> {due_date}",
    )
    return debt


def dispatch_due_sms_batch(now=None) -> dict:
    """
    Worker har daqiqada chaqiradi:
      1) Muddati o'tgan nasiyalarni belgilaydi
      2) Vaqti kelgan PENDING va qayta urinish mumkin bo'lgan FAILED SMSlarni yuboradi
    """
    now = now or timezone.now()
    today = timezone.localdate(now)

    for debt in Debt.objects.filter(
        is_deleted=False, status__in=["OPEN", "PARTIAL"], remaining_amount__gt=0, due_date__lt=today
    ):
        debt.status = "OVERDUE"
        debt.save(update_fields=["status"])

    # Worker yuborish paytida to'xtab qolgan: SMS ketgan-ketmagani noma'lum, takrorlamaymiz
    ScheduledSMS.objects.filter(status="SENDING", updated_at__lt=timezone.now() - timedelta(minutes=15)).update(
        status="FAILED", retry_count=F("max_retries"), last_error="Yuborish uzilib qolgan, holati noma'lum."
    )

    due = ScheduledSMS.objects.filter(
        scheduled_for__lte=now, is_deleted=False, shop__sms_enabled=True, shop__is_active=True
    ).filter(
        Q(status="PENDING") | Q(status="FAILED", retry_count__lt=F("max_retries"))
    )
    stats = {"processed": 0, "sent": 0, "failed": 0, "cancelled": 0}
    for sms in list(due):
        stats["processed"] += 1
        key = dispatch_single_sms(sms, now=now).status.lower()
        if key in stats:
            stats[key] += 1
    return stats
