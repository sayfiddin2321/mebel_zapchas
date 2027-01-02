from datetime import timedelta
import io
from decimal import Decimal, InvalidOperation
from django.core.management import call_command
from django.db import connection, transaction
from django.db.models import Count, Sum
from django.http import FileResponse, HttpResponse, HttpResponseRedirect
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.audit.models import log_audit
from apps.common.permissions import IsActiveShopMember, IsShopOwnerOrSuperAdmin, IsSuperAdmin
from apps.common.utils import normalize_phone
from apps.nasiya.models import ScheduledSMS
from apps.sales.models import Sale
from apps.shops.models import AppRelease, Plan, Shop, SubscriptionPayment
from apps.shops.serializers import (
    AppReleaseSerializer,
    CreateShopWithOwnerSerializer,
    PlanSerializer,
    ShopSerializer,
    SubscriptionPaymentSerializer,
)


class PlanViewSet(viewsets.ModelViewSet):
    queryset = Plan.objects.all()
    serializer_class = PlanSerializer
    permission_classes = [IsSuperAdmin]


class ShopViewSet(viewsets.ModelViewSet):
    queryset = Shop.objects.select_related("plan").all()
    serializer_class = ShopSerializer
    permission_classes = [IsSuperAdmin]
    search_fields = ["name", "phone", "address"]
    filterset_fields = ["is_active", "plan"]

    @action(detail=False, methods=["post"], url_path="create-with-owner")
    def create_with_owner(self, request):
        serializer = CreateShopWithOwnerSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = serializer.save()
        shop = result["shop"]
        owner = result["owner"]
        log_audit(
            shop=shop,
            user=request.user,
            action="CREATE",
            entity_type="Shop",
            entity_id=shop.id,
            summary=f"Yangi do'kon ochildi: {shop.name} (egasi: {owner.full_name})",
        )
        return Response(
            {
                "shop": ShopSerializer(shop).data,
                "owner": {
                    "id": owner.id,
                    "full_name": owner.full_name,
                    "phone": owner.phone,
                    "role": owner.role,
                },
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["post"], url_path="toggle-active")
    def toggle_active(self, request, pk=None):
        shop = self.get_object()
        shop.is_active = not shop.is_active
        shop.save(update_fields=["is_active", "updated_at"])
        state = "faollashtirildi" if shop.is_active else "bloklandi"
        log_audit(
            shop=shop,
            user=request.user,
            action="UPDATE",
            entity_type="Shop",
            entity_id=shop.id,
            summary=f"Do'kon {state}: {shop.name}",
        )
        return Response(ShopSerializer(shop).data)

    @action(detail=True, methods=["post"], url_path="reset-owner-password")
    @transaction.atomic
    def reset_owner_password(self, request, pk=None):
        """Do'kon egasining parolini (va ixtiyoriy ravishda telefon/ismini) Super Admin tomonidan o'zgartirish."""
        shop = self.get_object()
        owner = shop.users.filter(role="SHOP_OWNER").first() or shop.users.order_by("id").first()
        if not owner:
            return Response({"detail": "Bu do'konda egasi topilmadi."}, status=404)

        new_password = str(request.data.get("new_password") or "").strip()
        new_phone = str(request.data.get("owner_phone") or "").strip()
        new_name = str(request.data.get("owner_full_name") or "").strip()

        if not new_password and not new_phone and not new_name:
            return Response({"detail": "Yangi parol, telefon yoki ism kiriting."}, status=400)
        if new_password and len(new_password) < 6:
            return Response({"detail": "Parol kamida 6 ta belgidan iborat bo'lishi kerak."}, status=400)

        changed = []
        if new_phone:
            norm_phone = normalize_phone(new_phone)
            if not norm_phone:
                return Response({"detail": "Telefon raqami noto'g'ri."}, status=400)
            if User.objects.filter(phone=norm_phone).exclude(pk=owner.pk).exists():
                return Response({"detail": "Bu telefon raqami boshqa foydalanuvchida bor."}, status=400)
            if norm_phone != owner.phone:
                owner.phone = norm_phone
                changed.append("telefon")
        if new_name and new_name != owner.full_name:
            owner.full_name = new_name[:150]
            changed.append("ism")
        if new_password:
            owner.set_password(new_password)
            changed.append("parol")

        owner.save()
        log_audit(
            shop=shop,
            user=request.user,
            action="UPDATE",
            entity_type="User",
            entity_id=owner.id,
            summary=f"Super Admin do'kon egasi ma'lumotlarini yangiladi ({', '.join(changed) or 'tekshirildi'}): {owner.full_name}",
        )
        return Response(
            {
                "shop": ShopSerializer(shop).data,
                "owner": {"id": owner.id, "full_name": owner.full_name, "phone": owner.phone},
                "changed": changed,
            }
        )

    @action(detail=True, methods=["post"], url_path="extend")
    @transaction.atomic
    def extend_subscription(self, request, pk=None):
        """Do'kon obunasini uzaytirish (+30/+90/+365 kun yoki aniq sana), tarif almashtirish va SMS qo'shish."""
        shop = self.get_object()
        today = timezone.localdate()

        raw_until = str(request.data.get("valid_until") or "").strip()
        raw_days = request.data.get("days")
        if raw_until:
            target_date = parse_date(raw_until)
            if not target_date:
                return Response({"detail": "Sana noto'g'ri (YYYY-MM-DD)."}, status=400)
        else:
            try:
                days = int(raw_days if raw_days is not None else 30)
            except (TypeError, ValueError):
                return Response({"detail": "Kunlar soni noto'g'ri."}, status=400)
            if days < 1 or days > 1825:
                return Response({"detail": "Kunlar soni 1 dan 1825 gacha bo'lishi kerak."}, status=400)
            base_date = shop.subscription_expires_at if (shop.subscription_expires_at and shop.subscription_expires_at >= today) else today
            target_date = base_date + timedelta(days=days)

        plan_id = request.data.get("plan_id")
        if plan_id not in (None, ""):
            plan = Plan.objects.filter(pk=plan_id).first()
            if not plan:
                return Response({"detail": "Tanlangan tarif topilmadi."}, status=404)
            shop.plan = plan

        try:
            add_sms = int(request.data.get("add_sms") or 0)
        except (TypeError, ValueError):
            add_sms = 0
        if add_sms > 0:
            shop.sms_balance = max(0, shop.sms_balance) + add_sms

        shop.subscription_expires_at = target_date
        shop.is_active = True
        shop.save(update_fields=["plan", "sms_balance", "subscription_expires_at", "is_active", "updated_at"])

        record_payment = bool(request.data.get("record_payment"))
        raw_amount = request.data.get("amount")
        note = str(request.data.get("note") or "Obuna uzaytirildi").strip()[:255]
        if record_payment and raw_amount not in (None, ""):
            try:
                amt = Decimal(str(raw_amount).replace(" ", "").replace(",", "."))
            except (InvalidOperation, ValueError):
                amt = Decimal("0")
            if amt > 0:
                billing_period = "YEARLY" if (raw_days and int(raw_days) >= 300) else "MONTHLY"
                SubscriptionPayment.objects.create(
                    shop=shop,
                    plan=shop.plan,
                    amount=amt,
                    billing_period=billing_period,
                    valid_until=target_date,
                    note=note,
                )

        log_audit(
            shop=shop,
            user=request.user,
            action="UPDATE",
            entity_type="Shop",
            entity_id=shop.id,
            summary=f"Obuna {target_date} gacha uzaytirildi (SMS +{add_sms}): {shop.name}",
        )
        return Response(ShopSerializer(shop).data)

    @action(detail=True, methods=["get"], url_path="stats")
    def stats(self, request, pk=None):
        shop = self.get_object()
        sales_agg = Sale.objects.filter(shop=shop, is_deleted=False, is_returned=False).aggregate(
            total_sales=Sum("total_amount"),
            sales_count=Count("id"),
        )
        sms_sent = ScheduledSMS.objects.filter(shop=shop, status="SENT").count()
        sms_pending = ScheduledSMS.objects.filter(shop=shop, status="PENDING").count()
        sms_failed = ScheduledSMS.objects.filter(shop=shop, status="FAILED").count()
        return Response(
            {
                "shop_id": shop.id,
                "shop_name": shop.name,
                "total_sales": float(sales_agg["total_sales"] or 0),
                "sales_count": sales_agg["sales_count"] or 0,
                "users_count": shop.users.count(),
                "sms_balance": shop.sms_balance,
                "sms_sent": sms_sent,
                "sms_pending": sms_pending,
                "sms_failed": sms_failed,
                "last_synced_at": shop.last_synced_at,
                "sync_version": shop.sync_version,
            }
        )


class CurrentShopSettingsView(APIView):
    permission_classes = [IsActiveShopMember]

    def get(self, request):
        if not request.user.shop:
            return Response({"detail": "Foydalanuvchi do'konga biriktirilmagan."}, status=400)
        return Response(ShopSerializer(request.user.shop).data)

    @transaction.atomic
    def patch(self, request):
        if request.user.role not in ("SHOP_OWNER", "SUPER_ADMIN") or not request.user.shop:
            return Response({"detail": "Faqat do'kon egasi sozlamalarni o'zgartira oladi."}, status=403)
        allowed_fields = {
            "name",
            "shop_type",
            "phone",
            "address",
            "usd_rate",
            "sms_enabled",
            "allow_negative_stock",
            "receipt_footer",
            "work_start_time",
            "work_end_time",
        }
        data = {k: v for k, v in request.data.items() if k in allowed_fields}
        old_rate = request.user.shop.usd_rate
        serializer = ShopSerializer(request.user.shop, data=data, partial=True)
        serializer.is_valid(raise_exception=True)
        shop = serializer.save()
        updated_usd_products = 0
        if "usd_rate" in data and shop.usd_rate != old_rate:
            from apps.inventory.services import reprice_usd_products

            updated_usd_products = reprice_usd_products(shop=shop, user=request.user)
        resp = dict(serializer.data)
        resp["updated_usd_products"] = updated_usd_products
        return Response(resp)


class SubscriptionPaymentViewSet(viewsets.ModelViewSet):
    queryset = SubscriptionPayment.objects.select_related("shop", "plan").all()
    serializer_class = SubscriptionPaymentSerializer
    permission_classes = [IsSuperAdmin]
    filterset_fields = ["shop", "billing_period"]


class AppReleaseViewSet(viewsets.ModelViewSet):
    queryset = AppRelease.objects.all()
    serializer_class = AppReleaseSerializer
    permission_classes = [IsSuperAdmin]


class LatestAppVersionView(APIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        release = AppRelease.objects.filter(is_active=True).order_by("-version_code").first()
        if not release:
            return Response(
                {
                    "version_name": "1.0.0",
                    "version_code": 1,
                    "changelog": "Dastlabki reliz",
                    "force_update": False,
                    "resolved_download_url": "",
                }
            )
        return Response(AppReleaseSerializer(release).data)


class DownloadLatestApkView(APIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        release = AppRelease.objects.filter(is_active=True).order_by("-version_code").first()
        if release and release.download_url and not release.apk_file:
            return HttpResponseRedirect(release.download_url)
        if not release or not release.apk_file:
            return Response({"detail": "Yuklash uchun APK fayl topilmadi."}, status=404)
        return FileResponse(
            release.apk_file.open("rb"),
            as_attachment=True,
            filename=f"savdopos-v{release.version_name}.apk",
            content_type="application/vnd.android.package-archive",
        )


class SuperAdminOverviewView(APIView):
    permission_classes = [IsSuperAdmin]

    def get(self, request):
        from apps.accounts.models import User

        total_shops = Shop.objects.count()
        active_shops = Shop.objects.filter(is_active=True).count()
        blocked_shops = total_shops - active_shops
        total_users = User.objects.exclude(role="SUPER_ADMIN").count()
        total_sales_amount = Sale.objects.filter(is_deleted=False, is_returned=False).aggregate(
            total=Sum("total_amount")
        )["total"] or 0
        total_subscription_revenue = SubscriptionPayment.objects.aggregate(total=Sum("amount"))["total"] or 0
        sms_sent = ScheduledSMS.objects.filter(status="SENT").count()
        sms_pending = ScheduledSMS.objects.filter(status="PENDING").count()
        sms_failed = ScheduledSMS.objects.filter(status="FAILED").count()

        per_shop = []
        for shop in Shop.objects.select_related("plan").all()[:50]:
            s_agg = Sale.objects.filter(shop=shop, is_deleted=False, is_returned=False).aggregate(
                total=Sum("total_amount"), count=Count("id")
            )
            per_shop.append(
                {
                    "id": shop.id,
                    "name": shop.name,
                    "phone": shop.phone,
                    "plan_name": shop.plan.name if shop.plan else "Tarifsiz",
                    "is_active": shop.is_active,
                    "sales_total": float(s_agg["total"] or 0),
                    "sales_count": s_agg["count"] or 0,
                    "sms_balance": shop.sms_balance,
                    "last_synced_at": shop.last_synced_at,
                    "subscription_expires_at": shop.subscription_expires_at,
                }
            )

        return Response(
            {
                "total_shops": total_shops,
                "active_shops": active_shops,
                "blocked_shops": blocked_shops,
                "total_users": total_users,
                "total_sales_amount": float(total_sales_amount),
                "total_subscription_revenue": float(total_subscription_revenue),
                "sms_stats": {
                    "sent": sms_sent,
                    "pending": sms_pending,
                    "failed": sms_failed,
                },
                "shops": per_shop,
                "server_time": timezone.now(),
            }
        )


class HealthView(APIView):
    """Monitoring uchun: ilova va baza ishlayotganini tekshiradi."""

    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    def get(self, request):
        connection.ensure_connection()
        return Response({"status": "ok"})


class TriggerBackupView(APIView):
    permission_classes = [IsSuperAdmin]

    def post(self, request):
        buf = io.StringIO()
        call_command("dumpdata", "--exclude", "contenttypes", "--exclude", "auth.Permission", stdout=buf)
        log_audit(
            user=request.user,
            action="BACKUP",
            entity_type="Database",
            summary="Super Admin tomonidan JSON zaxira nusxasi yuklab olindi",
        )
        timestamp = timezone.now().strftime("%Y%m%d_%H%M%S")
        resp = HttpResponse(buf.getvalue(), content_type="application/json")
        resp["Content-Disposition"] = f'attachment; filename="savdopos_backup_{timestamp}.json"'
        return resp
