import io
from django.core.management import call_command
from django.db import connection, transaction
from django.db.models import Count, Sum
from django.http import FileResponse, HttpResponse, HttpResponseRedirect
from django.utils import timezone
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.models import log_audit
from apps.common.permissions import IsActiveShopMember, IsShopOwnerOrSuperAdmin, IsSuperAdmin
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
