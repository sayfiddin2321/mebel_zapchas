from datetime import timedelta
from django.conf import settings
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from apps.accounts.models import User
from apps.common.utils import normalize_phone
from apps.shops.models import AppRelease, Plan, Shop, SubscriptionPayment


class PlanSerializer(serializers.ModelSerializer):
    shops_count = serializers.IntegerField(source="shops.count", read_only=True)

    class Meta:
        model = Plan
        fields = [
            "id",
            "name",
            "description",
            "price_monthly",
            "price_yearly",
            "max_employees",
            "monthly_sms_limit",
            "ai_enabled",
            "is_active",
            "shops_count",
            "created_at",
        ]


class ShopSerializer(serializers.ModelSerializer):
    plan_name = serializers.CharField(source="plan.name", read_only=True, default=None)
    users_count = serializers.IntegerField(source="users.count", read_only=True)
    owner_name = serializers.SerializerMethodField()
    owner_phone = serializers.SerializerMethodField()

    def validate_usd_rate(self, value):
        if value <= 0:
            raise serializers.ValidationError("Dollar kursi 0 dan katta bo'lishi kerak.")
        return value

    class Meta:
        model = Shop
        fields = [
            "id",
            "name",
            "shop_type",
            "phone",
            "address",
            "currency",
            "usd_rate",
            "plan",
            "plan_name",
            "is_active",
            "ai_enabled",
            "subscription_expires_at",
            "sms_enabled",
            "sms_sender_name",
            "sms_balance",
            "allow_negative_stock",
            "receipt_footer",
            "work_start_time",
            "work_end_time",
            "sync_version",
            "last_synced_at",
            "users_count",
            "owner_name",
            "owner_phone",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["sync_version", "last_synced_at", "created_at", "updated_at"]

    def get_owner_name(self, obj):
        owner = obj.users.filter(role="SHOP_OWNER").first()
        return owner.full_name if owner else ""

    def get_owner_phone(self, obj):
        owner = obj.users.filter(role="SHOP_OWNER").first()
        return owner.phone if owner else ""


class CreateShopWithOwnerSerializer(serializers.Serializer):
    shop_name = serializers.CharField(max_length=150)
    shop_type = serializers.ChoiceField(choices=["BAZA", "MARKET", "DOKON"], required=False, default="BAZA")
    ai_enabled = serializers.BooleanField(required=False, default=True)
    shop_phone = serializers.CharField(max_length=20)
    address = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    plan_id = serializers.IntegerField(required=False, allow_null=True)
    sms_balance = serializers.IntegerField(required=False)
    subscription_days = serializers.IntegerField(required=False, default=30)
    owner_full_name = serializers.CharField(max_length=150)
    owner_phone = serializers.CharField(max_length=20)
    owner_password = serializers.CharField(min_length=6, write_only=True)

    def validate_owner_phone(self, value):
        value = normalize_phone(value)
        if not value:
            raise serializers.ValidationError("Telefon raqami noto'g'ri.")
        if User.objects.filter(phone=value).exists():
            raise serializers.ValidationError("Bu telefon raqami tizimda allaqachon ro'yxatdan o'tgan.")
        return value

    @transaction.atomic
    def create(self, validated_data):
        plan = None
        if validated_data.get("plan_id"):
            plan = Plan.objects.filter(pk=validated_data["plan_id"]).first()

        expires = timezone.localdate() + timedelta(days=validated_data.get("subscription_days", 30))
        shop = Shop.objects.create(
            name=validated_data["shop_name"],
            shop_type=validated_data.get("shop_type", "BAZA"),
            ai_enabled=validated_data.get("ai_enabled", plan.ai_enabled if plan else True),
            phone=validated_data["shop_phone"],
            address=validated_data.get("address", ""),
            plan=plan,
            sms_balance=validated_data.get("sms_balance", plan.monthly_sms_limit if plan else 500),
            subscription_expires_at=expires,
            is_active=True,
        )

        # Seed default standard measurement units for furniture spare parts shops
        from apps.inventory.models import Unit

        default_units = [
            ("Dona", "dona"),
            ("Juft", "juft"),
            ("Komplekt", "komplekt"),
            ("Kilogramm", "kg"),
            ("Pachka", "pachka"),
            ("Quti", "quti"),
            ("Metr", "m"),
            ("Litr", "l"),
        ]
        for u_name, u_short in default_units:
            Unit.objects.create(shop=shop, name=u_name, short_name=u_short, is_default=True)

        owner = User.objects.create_user(
            phone=validated_data["owner_phone"],
            password=validated_data["owner_password"],
            full_name=validated_data["owner_full_name"],
            role="SHOP_OWNER",
            shop=shop,
            can_sell=True,
            can_stock_in=True,
            can_manage_products=True,
            can_manage_nasiya=True,
            can_manage_expenses=True,
            can_give_discount=True,
            can_view_reports=True,
            can_view_cost_price=True,
        )
        from apps.telegram_bot.alerts import notify_admin_new_shop

        transaction.on_commit(lambda s=shop, o=owner: notify_admin_new_shop(s, o.full_name, o.phone))
        return {"shop": shop, "owner": owner}


class SubscriptionPaymentSerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source="shop.name", read_only=True)
    plan_name = serializers.CharField(source="plan.name", read_only=True, default="")

    class Meta:
        model = SubscriptionPayment
        fields = [
            "id",
            "shop",
            "shop_name",
            "plan",
            "plan_name",
            "amount",
            "billing_period",
            "paid_at",
            "valid_until",
            "note",
        ]

    def create(self, validated_data):
        payment = super().create(validated_data)
        shop = payment.shop
        shop.plan = payment.plan
        shop.subscription_expires_at = payment.valid_until
        from apps.telegram_bot.alerts import notify_admin_payment

        transaction.on_commit(lambda p=payment: notify_admin_payment(p))
        shop.is_active = True
        if payment.plan:
            shop.sms_balance += payment.plan.monthly_sms_limit
        shop.save()
        return payment


class AppReleaseSerializer(serializers.ModelSerializer):
    resolved_download_url = serializers.SerializerMethodField()

    class Meta:
        model = AppRelease
        fields = [
            "id",
            "version_name",
            "version_code",
            "changelog",
            "apk_file",
            "download_url",
            "resolved_download_url",
            "force_update",
            "is_active",
            "published_at",
        ]

    def validate_apk_file(self, value):
        if value and not value.name.lower().endswith(".apk"):
            raise serializers.ValidationError("Faqat .apk fayl yuklang.")
        return value

    def get_resolved_download_url(self, obj):
        if obj.download_url:
            return obj.download_url
        if obj.apk_file:
            return f"{settings.PUBLIC_BASE_URL.rstrip('/')}{obj.apk_file.url}"
        return f"{settings.PUBLIC_BASE_URL.rstrip('/')}/api/v1/shops/app/download/"
