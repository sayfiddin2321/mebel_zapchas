import logging
import uuid
from datetime import timedelta

from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.views import UserSerializer
from apps.audit.models import log_audit
from apps.common.exceptions import BusinessError
from apps.common.models import lock_shop
from apps.common.permissions import IsActiveShopMember, user_can
from apps.hr.models import Attendance
from apps.hr.views import AttendanceSerializer
from apps.inventory.models import Category, Product, Supplier, Unit
from apps.inventory.serializers import CategorySerializer, ProductSerializer, SupplierSerializer, UnitSerializer
from apps.nasiya.models import Debt
from apps.nasiya.views import DebtSerializer
from apps.sales.models import CashShift, Customer, Expense, Quote, Sale
from apps.sales.serializers import CashShiftSerializer, CustomerSerializer, ExpenseSerializer, QuoteSerializer, SaleSerializer
from apps.shops.models import Shop
from apps.sync.models import SyncOperationLog
from apps.sync.operations import apply_operation

logger = logging.getLogger(__name__)

MAX_PUSH_OPERATIONS = 200
PULL_PAGE_SIZE = 500
HISTORY_DAYS = 180


class SyncPushView(APIView):
    """
    Telefondagi navbatni qabul qiladi (har bir amal alohida tranzaksiyada, takroriy yuborish xavfsiz).
    Amallar ro'yxati va ruxsatlari: apps/sync/operations.py
    """

    permission_classes = [IsActiveShopMember]

    def post(self, request):
        user, shop = request.user, request.user.shop
        if not shop:
            return Response({"detail": "Do'kon topilmadi."}, status=400)
        operations = request.data.get("operations", [])
        if not isinstance(operations, list) or not all(isinstance(op, dict) for op in operations):
            return Response({"detail": "'operations' ro'yxat bo'lishi kerak."}, status=400)
        if len(operations) > MAX_PUSH_OPERATIONS:
            return Response({"detail": f"Bir so'rovda ko'pi bilan {MAX_PUSH_OPERATIONS} ta amal yuboring."}, status=400)

        device_id = str(request.data.get("device_id", ""))[:128]
        results = [self._process(shop, user, device_id, op) for op in operations]
        counts = {s: sum(r["status"] == s for r in results) for s in ("APPLIED", "ALREADY_APPLIED", "FAILED")}

        Shop.objects.filter(pk=shop.pk).update(last_synced_at=timezone.now())
        if operations:
            log_audit(
                shop=shop,
                user=user,
                action="SYNC",
                entity_type="SyncPush",
                summary=f"Offline sinxronlash: {counts['APPLIED']} qo'llandi, {counts['ALREADY_APPLIED']} takroriy, {counts['FAILED']} xato",
                metadata={"device_id": device_id, "errors": [r for r in results if r["status"] == "FAILED"][:20]},
            )
        shop.refresh_from_db(fields=["sync_version"])
        return Response(
            {
                "applied": counts["APPLIED"],
                "already_applied": counts["ALREADY_APPLIED"],
                "failed": counts["FAILED"],
                "current_sync_version": shop.sync_version,
                "server_time": timezone.now(),
                "results": results,
            },
            status=status.HTTP_200_OK,
        )

    def _process(self, shop, user, device_id, op):
        op_type, raw_uuid = str(op.get("type", "")), op.get("client_uuid")
        result = {"client_uuid": raw_uuid, "type": op_type}
        try:
            op_uuid = uuid.UUID(str(raw_uuid))
        except ValueError:
            return {**result, "status": "FAILED", "error": "client_uuid majburiy yoki noto'g'ri"}

        try:
            with transaction.atomic():
                # Avval qulf, keyin tekshiruv: telefon javobni kutmay qayta yuborsa ham savdo ikki marta yozilmaydi
                lock_shop(shop.pk)
                existing = SyncOperationLog.objects.filter(shop=shop, client_uuid=op_uuid, status="APPLIED").first()
                if existing and existing.entity_type == op_type and not op_type.endswith("_upsert"):
                    return {**result, "status": "ALREADY_APPLIED", "server_id": existing.server_id}
                server_id = str(apply_operation(shop, user, op_type, op_uuid, op.get("payload") or {}))
                SyncOperationLog.objects.update_or_create(
                    shop=shop,
                    client_uuid=op_uuid,
                    defaults={
                        "entity_type": op_type,
                        "server_id": server_id,
                        "device_id": device_id,
                        "status": "APPLIED",
                        "error_message": "",
                        "processed_by": user,
                    },
                )
            return {**result, "status": "APPLIED", "server_id": server_id}
        except BusinessError as exc:
            return {**result, "status": "FAILED", "error": str(exc)}
        except Exception:
            logger.exception("Sync amali bajarilmadi: %s %s (shop=%s)", op_type, op_uuid, shop.pk)
            return {**result, "status": "FAILED", "error": "Server xatosi. Qayta urinib ko'ring.", "retryable": True}


class SyncPullView(APIView):
    """
    since_version dan keyingi o'zgarishlarni sahifalab beradi.
    has_more=true bo'lsa, telefon current_sync_version bilan yana so'raydi - shunda hech narsa tushib qolmaydi.
    """

    permission_classes = [IsActiveShopMember]

    def get(self, request):
        user = request.user
        if not user.shop_id:
            return Response({"detail": "Do'kon topilmadi."}, status=400)
        try:
            since = max(0, int(request.query_params.get("since_version", 0)))
        except ValueError:
            return Response({"detail": "since_version noto'g'ri."}, status=400)

        # Versiya so'rovlardan OLDIN o'qiladi: orada qo'shilgan yozuv keyingi safar albatta keladi
        shop = Shop.objects.get(pk=user.shop_id)
        history = timezone.now() - timedelta(days=HISTORY_DAYS)
        is_employee = user.role == "EMPLOYEE"

        def scoped(model):
            return model.objects.filter(shop=shop)

        def own(qs, field, perm=None):
            if is_employee and not (perm and user_can(user, perm)):
                return qs.filter(**{field: user})
            return qs

        sources = {
            "units": (UnitSerializer, scoped(Unit)),
            "categories": (CategorySerializer, scoped(Category)),
            "products": (
                ProductSerializer,
                scoped(Product).select_related("category", "base_unit").prefetch_related("unit_conversions__from_unit"),
            ),
            "customers": (
                CustomerSerializer,
                scoped(Customer).annotate(
                    active_debt_sum=Sum(
                        "debts__remaining_amount",
                        filter=Q(debts__is_deleted=False, debts__status__in=["OPEN", "PARTIAL", "OVERDUE"]),
                    )
                ),
            ),
            "sales": (
                SaleSerializer,
                own(scoped(Sale), "sold_by", "can_view_reports")
                .filter(sold_at__gte=history)
                .select_related("customer", "sold_by")
                .prefetch_related("items__product", "items__unit"),
            ),
            "attendance": (
                AttendanceSerializer,
                own(scoped(Attendance), "employee").filter(date__gte=history.date()).select_related("employee", "approved_by"),
            ),
            "shifts": (CashShiftSerializer, own(scoped(CashShift), "user").filter(opened_at__gte=history).select_related("user")),
            "quotes": (
                QuoteSerializer,
                scoped(Quote)
                .filter(Q(status__in=["OPEN", "RESERVED"]) | Q(updated_at__gte=history))
                .select_related("customer", "created_by")
                .prefetch_related("items__product", "items__unit"),
            ),
        }
        if user_can(user, "can_stock_in"):
            sources["suppliers"] = (SupplierSerializer, scoped(Supplier))
        if user_can(user, "can_manage_nasiya"):
            sources["debts"] = (
                DebtSerializer,
                scoped(Debt)
                .filter(Q(remaining_amount__gt=0) | Q(updated_at__gte=history))
                .select_related("customer", "sale")
                .prefetch_related("payments__received_by", "scheduled_sms"),
            )
        if user_can(user, "can_manage_expenses"):
            sources["expenses"] = (ExpenseSerializer, scoped(Expense).filter(occurred_at__gte=history).select_related("created_by"))

        pages, next_version, has_more = {}, shop.sync_version, False
        if since == shop.sync_version:
            # Hech narsa o'zgarmagan: ko'p telefon tez-tez so'rasa ham baza band bo'lmaydi
            sources = {}
        for name, (_, qs) in sources.items():
            rows = list(qs.filter(sync_version__gt=since).order_by("sync_version")[: PULL_PAGE_SIZE + 1])
            if len(rows) > PULL_PAGE_SIZE:
                rows = rows[:PULL_PAGE_SIZE]
                next_version, has_more = min(next_version, rows[-1].sync_version), True
            pages[name] = rows

        data = {
            name: []
            for name in (
                "units", "categories", "products", "customers", "sales", "attendance", "shifts", "quotes",
                "suppliers", "debts", "expenses",
            )
        }
        deleted = {}
        for name, rows in pages.items():
            if has_more:
                rows = [r for r in rows if r.sync_version <= next_version]
            data[name] = sources[name][0]([r for r in rows if not r.is_deleted], many=True, context={"request": request}).data
            deleted[name] = [str(r.client_uuid) for r in rows if r.is_deleted]

        now = timezone.now()
        if not shop.last_synced_at or now - shop.last_synced_at > timedelta(minutes=1):
            Shop.objects.filter(pk=shop.pk).update(last_synced_at=now)
        return Response(
            {
                "shop": {
                    "id": shop.id,
                    "name": shop.name,
                    "shop_type": shop.shop_type,
                    "ai_enabled": bool(shop.ai_enabled and (shop.plan.ai_enabled if shop.plan else True)),
                    "phone": shop.phone,
                    "address": shop.address,
                    "currency": shop.currency,
                    "usd_rate": float(shop.usd_rate),
                    "sms_enabled": shop.sms_enabled,
                    "sms_balance": shop.sms_balance,
                    "allow_negative_stock": shop.allow_negative_stock,
                    "receipt_footer": shop.receipt_footer,
                    "subscription_expires_at": shop.subscription_expires_at,
                    "subscription_expired": shop.is_subscription_expired,
                    "work_start_time": str(shop.work_start_time),
                    "work_end_time": str(shop.work_end_time),
                },
                "user": UserSerializer(user).data,
                "since_version": since,
                "current_sync_version": next_version,
                "has_more": has_more,
                "server_time": timezone.now(),
                **data,
                "deleted_uuids": deleted,
            }
        )
