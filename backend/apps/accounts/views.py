from django.contrib.auth import authenticate
from rest_framework import serializers, status, viewsets
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import RefreshToken

from apps.accounts.models import User
from apps.accounts.throttles import LoginIPThrottle, LoginPhoneThrottle
from apps.audit.models import log_audit
from apps.common.exceptions import BusinessError
from apps.common.permissions import IsShopOwnerOrSuperAdmin
from apps.common.utils import normalize_phone


class UserSerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source="shop.name", read_only=True, default="")
    shop_is_active = serializers.BooleanField(source="shop.is_active", read_only=True, default=True)
    password = serializers.CharField(write_only=True, required=False, min_length=6)

    class Meta:
        model = User
        fields = [
            "id",
            "phone",
            "full_name",
            "role",
            "shop",
            "shop_name",
            "shop_is_active",
            "can_sell",
            "can_stock_in",
            "can_manage_products",
            "can_manage_nasiya",
            "can_manage_expenses",
            "can_give_discount",
            "can_view_reports",
            "can_view_cost_price",
            "is_active",
            "password",
            "created_at",
        ]
        read_only_fields = ["id", "shop", "created_at"]

    def validate_phone(self, value):
        phone = normalize_phone(value)
        if not phone:
            raise serializers.ValidationError("Telefon raqami noto'g'ri.")
        clash = User.objects.filter(phone=phone)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError("Bu telefon raqami allaqachon ro'yxatdan o'tgan.")
        return phone

    def create(self, validated_data):
        password = validated_data.pop("password", None)
        if not password:
            raise serializers.ValidationError({"password": "Parol kiritilishi shart."})
        user = User.objects.create_user(password=password, **validated_data)
        return user

    def update(self, instance, validated_data):
        password = validated_data.pop("password", None)
        for attr, val in validated_data.items():
            setattr(instance, attr, val)
        if password:
            instance.set_password(password)
        instance.save()
        return instance


class LoginView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [LoginPhoneThrottle, LoginIPThrottle]

    def post(self, request):
        phone = normalize_phone(request.data.get("phone")) or str(request.data.get("phone") or "").strip()
        password = request.data.get("password") or ""
        user = authenticate(request, username=phone, password=password)
        if not user:
            return Response({"detail": "Telefon raqami yoki parol noto'g'ri."}, status=status.HTTP_401_UNAUTHORIZED)
        if not user.is_active:
            return Response({"detail": "Foydalanuvchi akkaunti bloklangan."}, status=status.HTTP_403_FORBIDDEN)
        if user.role != "SUPER_ADMIN" and (not user.shop or not user.shop.is_active):
            return Response({"detail": "Do'kon vaqtincha bloklangan. Administratorga murojaat qiling."}, status=status.HTTP_403_FORBIDDEN)

        refresh = RefreshToken.for_user(user)
        log_audit(
            shop=user.shop,
            user=user,
            action="LOGIN",
            entity_type="User",
            entity_id=user.id,
            summary=f"Tizimga kirdi: {user.full_name} ({user.role})",
        )
        return Response(
            {
                "access": str(refresh.access_token),
                "refresh": str(refresh),
                "user": UserSerializer(user).data,
            }
        )


class MeView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(UserSerializer(request.user).data)


class ShopStaffViewSet(viewsets.ModelViewSet):
    serializer_class = UserSerializer
    permission_classes = [IsShopOwnerOrSuperAdmin]
    search_fields = ["full_name", "phone"]

    def get_queryset(self):
        user = self.request.user
        if user.role == "SUPER_ADMIN":
            qs = User.objects.select_related("shop").all()
            shop_id = self.request.query_params.get("shop_id")
            return qs.filter(shop_id=shop_id) if shop_id else qs
        return User.objects.filter(shop_id=user.shop_id)

    def _check_limit(self, shop):
        if shop and shop.plan:
            current = shop.users.filter(role="EMPLOYEE", is_active=True).count()
            if current >= shop.plan.max_employees:
                raise BusinessError(f"Tarif bo'yicha maksimal {shop.plan.max_employees} ta xodim qo'shish mumkin.")

    def perform_create(self, serializer):
        user = self.request.user
        shop = user.shop
        self._check_limit(shop)
        role = "EMPLOYEE" if user.role == "SHOP_OWNER" else serializer.validated_data.get("role", "EMPLOYEE")
        created = serializer.save(shop=shop, role=role)
        log_audit(
            shop=shop,
            user=user,
            action="CREATE",
            entity_type="User",
            entity_id=created.id,
            summary=f"Yangi xodim qo'shildi: {created.full_name}",
        )

    def perform_update(self, serializer):
        user, target = self.request.user, serializer.instance
        if user.role != "SUPER_ADMIN":
            # Do'kon egasi hech kimning rolini o'zgartira olmaydi (jumladan o'zinikini)
            serializer.validated_data.pop("role", None)
            if target.role != "EMPLOYEE" and target.pk != user.pk:
                raise PermissionDenied("Bu foydalanuvchini o'zgartira olmaysiz.")
        if target.pk == user.pk:
            serializer.validated_data.pop("is_active", None)
        elif serializer.validated_data.get("is_active") and not target.is_active and target.role == "EMPLOYEE":
            self._check_limit(target.shop)
        updated = serializer.save()
        fields = ", ".join(sorted(k for k in serializer.validated_data if k != "password")) or "parol"
        log_audit(
            shop=updated.shop, user=user, action="UPDATE", entity_type="User", entity_id=updated.id,
            summary=f"Xodim o'zgartirildi: {updated.full_name} ({fields})",
        )

    def perform_destroy(self, instance):
        """Savdo tarixi saqlanishi uchun xodim o'chirilmaydi, faqat bloklanadi."""
        if instance.pk == self.request.user.pk or (self.request.user.role != "SUPER_ADMIN" and instance.role != "EMPLOYEE"):
            raise PermissionDenied("Bu foydalanuvchini bloklab bo'lmaydi.")
        instance.is_active = False
        instance.save(update_fields=["is_active"])
        log_audit(
            shop=instance.shop, user=self.request.user, action="DELETE", entity_type="User", entity_id=instance.id,
            summary=f"Xodim bloklandi: {instance.full_name}",
        )


class ChangePasswordView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [LoginIPThrottle]

    def post(self, request):
        new = str(request.data.get("new_password") or "")
        if not request.user.check_password(str(request.data.get("old_password") or "")):
            raise BusinessError("Joriy parol noto'g'ri.")
        if len(new) < 6:
            raise BusinessError("Yangi parol kamida 6 belgidan iborat bo'lsin.")
        request.user.set_password(new)
        request.user.save(update_fields=["password"])
        log_audit(shop=request.user.shop, user=request.user, action="UPDATE", entity_type="User", entity_id=request.user.id, summary="Parol o'zgartirildi")
        return Response({"detail": "Parol o'zgartirildi."})
