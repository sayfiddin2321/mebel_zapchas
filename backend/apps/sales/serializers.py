from django.db.models import Sum
from rest_framework import serializers

from apps.common.utils import normalize_phone
from apps.inventory.models import Product, Unit
from apps.sales.models import CashboxTransaction, CashShift, Customer, Expense, Quote, QuoteItem, Sale, SaleItem, SaleReturn
from apps.sales.services import create_expense, create_quote, create_sale


class CustomerSerializer(serializers.ModelSerializer):
    active_debt = serializers.SerializerMethodField()

    class Meta:
        model = Customer
        fields = ["id", "client_uuid", "full_name", "phone", "address", "note", "price_type", "credit_limit", "active_debt", "sync_version", "updated_at"]

    def get_active_debt(self, obj):
        if hasattr(obj, "active_debt_sum"):
            return float(obj.active_debt_sum or 0)
        val = obj.debts.filter(is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"]).aggregate(
            s=Sum("remaining_amount")
        )["s"]
        return float(val or 0)

    def validate_phone(self, value):
        phone = normalize_phone(value)
        if not phone:
            raise serializers.ValidationError("Telefon raqami noto'g'ri.")
        request = self.context.get("request")
        if request and request.user.shop_id:
            clash = Customer.objects.filter(shop_id=request.user.shop_id, phone=phone, is_deleted=False)
            if self.instance:
                clash = clash.exclude(pk=self.instance.pk)
            if clash.exists():
                raise serializers.ValidationError("Bu raqamli mijoz allaqachon bor.")
        return phone


class SaleItemInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    unit = serializers.PrimaryKeyRelatedField(queryset=Unit.objects.all(), required=False, allow_null=True)
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3)
    unit_price = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, allow_null=True)


class SaleItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    unit_name = serializers.CharField(source="unit.short_name", read_only=True)

    class Meta:
        model = SaleItem
        fields = [
            "id",
            "product",
            "product_name",
            "unit",
            "unit_name",
            "quantity",
            "returned_quantity",
            "base_quantity",
            "unit_price",
            "subtotal",
        ]


class PaymentInputSerializer(serializers.Serializer):
    method = serializers.ChoiceField(choices=["CASH", "CARD"])
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=0)


class SaleSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.full_name", read_only=True, default="Naqd mijoz")
    customer_phone = serializers.CharField(source="customer.phone", read_only=True, default="")
    sold_by_name = serializers.CharField(source="sold_by.full_name", read_only=True, default="")
    items = SaleItemSerializer(many=True, read_only=True)
    items_input = SaleItemInputSerializer(many=True, write_only=True)
    payments = PaymentInputSerializer(many=True, write_only=True, required=False)

    # Nasiya maydonlari: bitta so'rovda savdo + mijoz + nasiya + 5 SMS yaratiladi
    due_date = serializers.DateField(write_only=True, required=False, allow_null=True)
    customer_full_name = serializers.CharField(write_only=True, required=False, allow_blank=True)
    customer_phone_input = serializers.CharField(write_only=True, required=False, allow_blank=True)
    customer_address_input = serializers.CharField(write_only=True, required=False, allow_blank=True, max_length=255)

    class Meta:
        model = Sale
        fields = [
            "id",
            "client_uuid",
            "customer",
            "customer_name",
            "customer_phone",
            "payment_type",
            "total_amount",
            "discount_amount",
            "paid_amount",
            "paid_cash",
            "paid_card",
            "debt_amount",
            "returned_amount",
            "is_returned",
            "returned_at",
            "return_reason",
            "note",
            "sold_by_name",
            "sold_at",
            "items",
            "items_input",
            "payments",
            "due_date",
            "customer_full_name",
            "customer_phone_input",
            "customer_address_input",
            "created_at",
        ]
        read_only_fields = [
            "total_amount", "paid_cash", "paid_card", "debt_amount", "returned_amount", "is_returned", "returned_at", "return_reason",
        ]

    def create(self, validated_data):
        return create_sale(
            shop=validated_data["shop"],
            user=self.context["request"].user,
            items=validated_data["items_input"],
            payment_type=validated_data.get("payment_type", "CASH"),
            discount_amount=validated_data.get("discount_amount", 0),
            paid_amount=validated_data.get("paid_amount", 0),
            payments=validated_data.get("payments"),
            customer=validated_data.get("customer"),
            customer_name=validated_data.get("customer_full_name", ""),
            customer_phone=validated_data.get("customer_phone_input", ""),
            customer_address=validated_data.get("customer_address_input", ""),
            due_date=validated_data.get("due_date"),
            note=validated_data.get("note", ""),
            sold_at=validated_data.get("sold_at"),
            client_uuid=validated_data.get("client_uuid"),
        )


class SaleReturnSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, default="")

    class Meta:
        model = SaleReturn
        fields = ["id", "sale", "amount", "debt_reduced", "refund_amount", "refund_method", "reason", "created_by_name", "occurred_at"]


class CashShiftSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source="user.full_name", read_only=True)

    class Meta:
        model = CashShift
        fields = [
            "id", "client_uuid", "user", "user_name", "opened_at", "opening_cash", "closed_at", "expected_cash", "counted_cash",
            "difference", "note",
        ]


class ExpenseSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, default="")

    class Meta:
        model = Expense
        fields = [
            "id",
            "client_uuid",
            "category",
            "amount",
            "payment_method",
            "note",
            "created_by_name",
            "occurred_at",
            "created_at",
        ]

    def create(self, validated_data):
        return create_expense(user=self.context["request"].user, **{"category": "OTHER", **validated_data})


class CashboxTransactionSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, default="")

    class Meta:
        model = CashboxTransaction
        fields = [
            "id",
            "client_uuid",
            "direction",
            "source",
            "payment_method",
            "amount",
            "reference_id",
            "note",
            "created_by_name",
            "occurred_at",
            "created_at",
        ]


class QuoteItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    warehouse_location = serializers.CharField(source="product.warehouse_location", read_only=True, default="")
    unit_name = serializers.CharField(source="unit.short_name", read_only=True)

    class Meta:
        model = QuoteItem
        fields = [
            "id",
            "product",
            "product_name",
            "warehouse_location",
            "unit",
            "unit_name",
            "quantity",
            "base_quantity",
            "unit_price",
            "subtotal",
        ]


class QuoteSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, default="")
    items = QuoteItemSerializer(many=True, read_only=True)
    items_input = SaleItemInputSerializer(many=True, write_only=True)

    class Meta:
        model = Quote
        fields = [
            "id",
            "client_uuid",
            "customer",
            "customer_name",
            "customer_phone",
            "status",
            "is_reserved",
            "valid_until",
            "total_amount",
            "discount_amount",
            "note",
            "converted_sale",
            "created_by_name",
            "items",
            "items_input",
            "created_at",
        ]
        read_only_fields = ["status", "total_amount", "converted_sale"]

    def create(self, validated_data):
        items = validated_data.pop("items_input", [])
        return create_quote(
            shop=validated_data.get("shop") or self.context["request"].user.shop,
            user=self.context["request"].user,
            items=items,
            is_reserved=validated_data.get("is_reserved", False),
            discount_amount=validated_data.get("discount_amount", 0),
            customer=validated_data.get("customer"),
            customer_name=validated_data.get("customer_name", ""),
            customer_phone=validated_data.get("customer_phone", ""),
            valid_until=validated_data.get("valid_until"),
            note=validated_data.get("note", ""),
            client_uuid=validated_data.get("client_uuid"),
        )
