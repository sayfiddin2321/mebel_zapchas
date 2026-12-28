from django.utils.dateparse import parse_date
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.mixins import TenantModelViewSet
from apps.common.permissions import IsSuperAdmin, make_employee_permission
from apps.nasiya.models import Debt, DebtPayment, ScheduledSMS
from apps.nasiya.services import (
    apply_debt_payment,
    create_debt_with_sms_schedule,
    dispatch_due_sms_batch,
    dispatch_single_sms,
    reschedule_debt,
)
from apps.sales.services import get_or_create_customer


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


class DebtSMSSerializer(serializers.ModelSerializer):
    sms_type_display = serializers.CharField(source="get_sms_type_display", read_only=True)

    class Meta:
        model = ScheduledSMS
        fields = ["id", "sms_type", "sms_type_display", "status", "scheduled_for", "sent_at", "last_error"]


class DebtSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.full_name", read_only=True)
    customer_phone = serializers.CharField(source="customer.phone", read_only=True)
    sale_uuid = serializers.UUIDField(source="sale.client_uuid", read_only=True, default=None)
    customer_address = serializers.CharField(source="customer.address", read_only=True)
    payments = DebtPaymentSerializer(many=True, read_only=True)
    scheduled_sms = DebtSMSSerializer(many=True, read_only=True)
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
            "customer_address",
            "customer_full_name",
            "customer_phone_input",
            "sale",
            "sale_uuid",
            "items_summary",
            "total_amount",
            "initial_payment",
            "returned_amount",
            "remaining_amount",
            "issued_date",
            "due_date",
            "status",
            "note",
            "payments",
            "scheduled_sms",
            "created_at",
        ]
        read_only_fields = ["sale", "returned_amount", "remaining_amount", "status"]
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
            customer = get_or_create_customer(shop, cust_phone, cust_name)
            if not customer:
                raise serializers.ValidationError({"customer_phone_input": "Telefon raqami noto'g'ri."})

        return create_debt_with_sms_schedule(
            shop=shop,
            customer=customer,
            total_amount=validated_data["total_amount"],
            initial_payment=validated_data.get("initial_payment", 0),
            due_date=validated_data["due_date"],
            items_summary=validated_data.get("items_summary", ""),
            note=validated_data.get("note", ""),
            created_by=user,
            client_uuid=validated_data.get("client_uuid"),
        )


class DebtViewSet(TenantModelViewSet):
    http_method_names = ["get", "post", "head", "options"]
    queryset = Debt.objects.select_related("customer", "sale").prefetch_related("payments__received_by", "scheduled_sms")
    serializer_class = DebtSerializer
    permission_classes = [make_employee_permission("can_manage_nasiya", restrict_read=True)]
    filterset_fields = ["status", "customer", "due_date"]
    search_fields = ["customer__full_name", "customer__phone", "items_summary"]

    @action(detail=True, methods=["post"], url_path="pay")
    def pay(self, request, pk=None):
        payment = apply_debt_payment(
            debt=self.get_object(),
            amount=request.data.get("amount"),
            payment_method=request.data.get("payment_method", "CASH"),
            note=request.data.get("note", ""),
            received_by=request.user,
        )
        return Response(
            {"payment": DebtPaymentSerializer(payment).data, "debt": DebtSerializer(self.get_object()).data},
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["post"], url_path="reschedule")
    def reschedule(self, request, pk=None):
        due_date = parse_date(str(request.data.get("due_date") or ""))
        reschedule_debt(debt=self.get_object(), due_date=due_date, user=request.user)
        return Response(DebtSerializer(self.get_object()).data)


class ScheduledSMSViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    queryset = ScheduledSMS.objects.select_related("shop", "debt__customer").order_by("-scheduled_for")
    serializer_class = ScheduledSMSSerializer
    permission_classes = [make_employee_permission("can_manage_nasiya", restrict_read=True)]
    filterset_fields = ["status", "sms_type", "shop"]
    search_fields = ["phone", "message", "debt__customer__full_name"]

    def get_queryset(self):
        qs = super().get_queryset().filter(is_deleted=False)
        user = self.request.user
        return qs if user.role == "SUPER_ADMIN" else qs.filter(shop_id=user.shop_id)

    @action(detail=True, methods=["post"], url_path="retry")
    def retry_sms(self, request, pk=None):
        sms = self.get_object()
        if sms.status not in ("PENDING", "FAILED"):
            return Response({"detail": "Bu SMSni qayta yuborib bo'lmaydi."}, status=400)
        return Response(ScheduledSMSSerializer(dispatch_single_sms(sms)).data)


class DispatchDueSMSView(APIView):
    """Barcha do'konlar navbatini yuboradi, shuning uchun faqat Super Admin uchun."""

    permission_classes = [IsSuperAdmin]

    def post(self, request):
        return Response(dispatch_due_sms_batch())
