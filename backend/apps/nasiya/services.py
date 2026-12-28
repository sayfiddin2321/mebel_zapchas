from datetime import datetime, time, timedelta
from decimal import Decimal
from django.db import transaction
from django.db.models import F
from django.utils import timezone

from apps.audit.models import log_audit
from apps.nasiya.models import Debt, DebtPayment, ScheduledSMS
from apps.nasiya.sms_providers import SMSDeliveryError, get_sms_provider
from apps.sales.models import CashboxTransaction
from apps.shops.models import Shop


def format_uzs(amount: Decimal) -> str:
    return f"{int(Decimal(str(amount))):,}".replace(",", " ") + " so'm"


def build_sms_text(debt: Debt, sms_type: str) -> str:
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
        if sms_type != "ON_CREATE" and when_dt.date() < timezone.localdate():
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


def cancel_pending_sms_for_debt(debt: Debt) -> int:
    """Cancels all unsent SMS reminders once a debt is paid off or cancelled."""
    return ScheduledSMS.objects.filter(debt=debt, status__in=["PENDING", "FAILED"]).update(
        status="CANCELLED", updated_at=timezone.now()
    )


def dispatch_single_sms(sms: ScheduledSMS) -> ScheduledSMS:
    """Sends a single ScheduledSMS with live remaining_amount check, retry tracking & shop balance decrement."""
    debt = sms.debt
    if sms.status == "SENT":
        return sms

    # Never send reminder if debt is already paid, cancelled, or zero remaining
    if debt.status in ("PAID", "CANCELLED") or debt.remaining_amount <= 0 or debt.is_deleted:
        sms.status = "CANCELLED"
        sms.save(update_fields=["status", "sync_version", "updated_at"])
        return sms

    shop = sms.shop
    if not shop.sms_enabled or not shop.is_active:
        sms.last_error = "Do'kon uchun SMS xizmati o'chirilgan yoki do'kon faol emas."
        sms.save(update_fields=["last_error", "sync_version", "updated_at"])
        return sms

    if shop.sms_balance <= 0:
        sms.status = "FAILED"
        sms.retry_count += 1
        sms.last_error = "SMS balansi tugagan."
        sms.save(update_fields=["status", "retry_count", "last_error", "sync_version", "updated_at"])
        return sms

    # Dynamically rebuild text so partial payments show up-to-date remaining debt!
    sms.message = build_sms_text(debt, sms.sms_type)
    provider = get_sms_provider()
    try:
        provider_id = provider.send(sms.phone, sms.message, sender_name=shop.sms_sender_name)
        sms.status = "SENT"
        sms.provider_name = provider.name
        sms.provider_message_id = provider_id
        sms.sent_at = timezone.now()
        sms.last_error = ""
        sms.save(
            update_fields=[
                "message",
                "status",
                "provider_name",
                "provider_message_id",
                "sent_at",
                "last_error",
                "sync_version",
                "updated_at",
            ]
        )
        Shop.objects.filter(pk=shop.pk).update(sms_balance=F("sms_balance") - 1)
        log_audit(
            shop=shop,
            action="SMS",
            entity_type="ScheduledSMS",
            entity_id=sms.id,
            summary=f"SMS yuborildi ({sms.get_sms_type_display()}) -> {sms.phone}",
        )
    except Exception as exc:
        sms.retry_count += 1
        sms.status = "FAILED"
        sms.last_error = str(exc)[:500]
        sms.save(update_fields=["message", "status", "retry_count", "last_error", "sync_version", "updated_at"])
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
    items_summary: str = "",
    note: str = "",
    created_by=None,
    client_uuid=None,
) -> Debt:
    total_amount = Decimal(str(total_amount))
    initial_payment = Decimal(str(initial_payment))
    remaining = max(Decimal("0"), total_amount - initial_payment)
    debt_status = "PAID" if remaining == 0 else ("PARTIAL" if initial_payment > 0 else "OPEN")

    kwargs = dict(
        shop=shop,
        customer=customer,
        sale=sale,
        items_summary=items_summary,
        total_amount=total_amount,
        initial_payment=initial_payment,
        remaining_amount=remaining,
        issued_date=timezone.localdate(),
        due_date=due_date,
        status=debt_status,
        note=note,
        created_by=created_by,
    )
    if client_uuid:
        kwargs["client_uuid"] = client_uuid

    debt = Debt.objects.create(**kwargs)
    if remaining > 0:
        scheduled = schedule_five_sms_for_debt(debt)
        # Immediately dispatch ON_CREATE SMS
        for sms in scheduled:
            if sms.sms_type == "ON_CREATE":
                dispatch_single_sms(sms)
    return debt


@transaction.atomic
def apply_debt_payment(
    *,
    debt: Debt,
    amount: Decimal,
    payment_method: str = "CASH",
    note: str = "",
    received_by=None,
    client_uuid=None,
) -> DebtPayment:
    amount = Decimal(str(amount))
    if amount <= 0:
        raise ValueError("To'lov summasi 0 dan katta bo'lishi kerak.")
    if debt.status in ("PAID", "CANCELLED"):
        raise ValueError("Ushbu nasiya allaqachon yopilgan.")

    kwargs = dict(
        shop=debt.shop,
        debt=debt,
        amount=amount,
        payment_method=payment_method,
        note=note,
        received_by=received_by,
    )
    if client_uuid:
        kwargs["client_uuid"] = client_uuid

    payment = DebtPayment.objects.create(**kwargs)

    debt.remaining_amount = max(Decimal("0"), debt.remaining_amount - amount)
    if debt.remaining_amount == 0:
        debt.status = "PAID"
        debt.save(update_fields=["remaining_amount", "status", "sync_version", "updated_at"])
        cancel_pending_sms_for_debt(debt)
    else:
        debt.status = "PARTIAL"
        debt.save(update_fields=["remaining_amount", "status", "sync_version", "updated_at"])

    CashboxTransaction.objects.create(
        shop=debt.shop,
        direction="IN",
        source="DEBT_PAYMENT",
        payment_method=payment_method,
        amount=amount,
        reference_id=f"DEBT-{debt.id}",
        note=f"Nasiya to'lovi: {debt.customer.full_name}",
        created_by=received_by,
    )
    return payment


def dispatch_due_sms_batch(now=None) -> dict:
    """
    Runs periodically (cron / Celery / API trigger) to:
      1) Mark overdue debts
      2) Send all PENDING SMS whose scheduled_for <= now
      3) Retry FAILED SMS where retry_count < max_retries
    """
    now = now or timezone.now()
    today = timezone.localdate(now) if timezone.is_aware(now) else now.date()

    # Mark overdue debts
    Debt.objects.filter(
        is_deleted=False,
        status__in=["OPEN", "PARTIAL"],
        remaining_amount__gt=0,
        due_date__lt=today,
    ).update(status="OVERDUE")

    due_qs = (
        ScheduledSMS.objects.select_related("debt", "debt__customer", "shop")
        .filter(scheduled_for__lte=now, is_deleted=False)
        .filter(status="PENDING")
    )
    retry_qs = (
        ScheduledSMS.objects.select_related("debt", "debt__customer", "shop")
        .filter(scheduled_for__lte=now, is_deleted=False, status="FAILED", retry_count__lt=F("max_retries"))
    )

    stats = {"processed": 0, "sent": 0, "failed": 0, "cancelled": 0}
    for sms in list(due_qs) + list(retry_qs):
        stats["processed"] += 1
        result = dispatch_single_sms(sms)
        if result.status == "SENT":
            stats["sent"] += 1
        elif result.status == "CANCELLED":
            stats["cancelled"] += 1
        elif result.status == "FAILED":
            stats["failed"] += 1
    return stats
