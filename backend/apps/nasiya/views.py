from rest_framework import serializers, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.mixins import TenantModelViewSet
from apps.common.permissions import IsActiveShopMember, make_employee_permission
from apps.nasiya.models import Debt, DebtPayment, ScheduledSMS
from apps.nasiya.services import (
    apply_debt_payment,
    create_debt_with_sms_schedule,
    dispatch_due_sms_batch,
    dispatch_single_sms,
)
from apps.sales.models import Customer


class DebtPaymentSerializer(serializers.ModelSerializer):
    received_by_name = serializers.CharField(source="received_by.full_name", read_only=True, default="")

    class Meta:
        model = DebtPayment
        fields = ["id", "client_uuid", "debt", "amount", "payment_method", "note", "received_by_name", "paid_at"]
        read_only_fields = ["debt", "paid_at"]


class ScheduledSMSSerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source="shop.name", read_only=True)
    customer_name = serializers.CharField(source="debt.customer.full_name", read_only=True)
    sms_type_display = serializers.CharField(source="get_sms_type_display", read_only=True)

    class Meta:
        model = ScheduledSMS
        fields = [
            "id",
            "shop",
            "shop_name",
            "debt",
            "customer_name",
            "sms_type",
            "sms_type_display",
            "phone",
            "message",
            "scheduled_for",
            "status",
            "retry_count",
            "provider_name",
            "last_error",
            "sent_at",
            "created_at",
        ]


class DebtSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.full_name", read_only=True)
    customer_phone = serializers.CharField(source="customer.phone", read_only=True)
    payments = DebtPaymentSerializer(many=True, read_only=True)
    scheduled_sms = ScheduledSMSSerializer(many=True, read_only=True)
    customer_full_name = serializers.CharField(write_only=True, required=False, allow_blank=True)
    customer_phone_input = serializers.CharField(write_only=True, required=False, allow_blank=True)

    class Meta:
        model = Debt
        fields = [
            "id",
            "client_uuid",
            "customer",
            "customer_name",
            "customer_phone",
            "customer_full_name",
            "customer_phone_input",
            "sale",
            "items_summary",
            "total_amount",
            "initial_payment",
            "remaining_amount",
            "issued_date",
            "due_date",
            "status",
            "note",
            "payments",
            "scheduled_sms",
            "created_at",
        ]
        read_only_fields = ["remaining_amount", "status"]
        extra_kwargs = {"customer": {"required": False}}

    def create(self, validated_data):
        request = self.context.get("request")
        shop = validated_data.pop("shop", None) or request.user.shop
        user = request.user if request and request.user.is_authenticated else None
        cust_name = (validated_data.pop("customer_full_name", "") or "").strip()
        cust_phone = (validated_data.pop("customer_phone_input", "") or "").strip()

        customer = validated_data.get("customer")
        if not customer:
            if not cust_phone:
                raise serializers.ValidationError({"customer_phone_input": "Mijoz telefon raqami shart."})
            customer, _ = Customer.objects.get_or_create(
                shop=shop,
                phone=cust_phone,
                defaults={"full_name": cust_name or cust_phone},
            )

        return create_debt_with_sms_schedule(
            shop=shop,
            customer=customer,
            sale=validated_data.get("sale"),
            total_amount=validated_data["total_amount"],
            initial_payment=validated_data.get("initial_payment", 0),
            due_date=validated_data["due_date"],
            items_summary=validated_data.get("items_summary", ""),
            note=validated_data.get("note", ""),
            created_by=user,
            client_uuid=validated_data.get("client_uuid"),
        )


class DebtViewSet(TenantModelViewSet):
    queryset = Debt.objects.select_related("customer", "sale").prefetch_related("payments", "scheduled_sms")
    serializer_class = DebtSerializer
    permission_classes = [make_employee_permission("can_manage_nasiya")]
    filterset_fields = ["status", "customer", "due_date"]
    search_fields = ["customer__full_name", "customer__phone", "items_summary"]

    @action(detail=True, methods=["post"], url_path="pay")
    def pay(self, request, pk=None):
        debt = self.get_object()
        amount = request.data.get("amount")
        payment_method = request.data.get("payment_method", "CASH")
        note = request.data.get("note", "")
        try:
            payment = apply_debt_payment(
                debt=debt,
                amount=amount,
                payment_method=payment_method,
                note=note,
                received_by=request.user,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        debt.refresh_from_db()
        return Response(
            {
                "payment": DebtPaymentSerializer(payment).data,
                "debt": DebtSerializer(debt).data,
            },
            status=status.HTTP_201_CREATED,
        )


class ScheduledSMSViewSet(TenantModelViewSet):
    queryset = ScheduledSMS.objects.select_related("shop", "debt__customer")
    serializer_class = ScheduledSMSSerializer
    permission_classes = [IsActiveShopMember]
    http_method_names = ["get", "post", "head", "options"]
    filterset_fields = ["status", "sms_type", "shop"]
    search_fields = ["phone", "message", "debt__customer__full_name"]

    @action(detail=True, methods=["post"], url_path="retry")
    def retry_sms(self, request, pk=None):
        sms = self.get_object()
        if sms.status == "SENT":
            return Response({"detail": "SMS allaqachon yuborilgan."}, status=400)
        sms.status = "PENDING"
        sms.save(update_fields=["status", "sync_version", "updated_at"])
        result = dispatch_single_sms(sms)
        return Response(ScheduledSMSSerializer(result).data)


class DispatchDueSMSView(APIView):
    permission_classes = [IsActiveShopMember]

    def post(self, request):
        if request.user.role not in ("SUPER_ADMIN", "SHOP_OWNER"):
            return Response({"detail": "Ruxsat yo'q."}, status=403)
        stats = dispatch_due_sms_batch()
        return Response(stats)
