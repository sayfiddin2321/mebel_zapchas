from datetime import timedelta
from decimal import Decimal
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from apps.inventory.models import Product, StockMovement, Unit
from apps.sales.models import CashboxTransaction, Customer, Expense, Sale, SaleItem


class CustomerSerializer(serializers.ModelSerializer):
    active_debt = serializers.SerializerMethodField()

    class Meta:
        model = Customer
        fields = ["id", "client_uuid", "full_name", "phone", "address", "note", "active_debt", "sync_version", "updated_at"]

    def get_active_debt(self, obj):
        from django.db.models import Sum

        val = obj.debts.filter(is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"]).aggregate(
            s=Sum("remaining_amount")
        )["s"]
        return float(val or 0)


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
            "base_quantity",
            "unit_price",
            "subtotal",
        ]


class SaleSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.full_name", read_only=True, default="Naqd mijoz")
    customer_phone = serializers.CharField(source="customer.phone", read_only=True, default="")
    sold_by_name = serializers.CharField(source="sold_by.full_name", read_only=True, default="")
    items = SaleItemSerializer(many=True, read_only=True)
    items_input = SaleItemInputSerializer(many=True, write_only=True)

    # Optional inline nasiya fields so mobile POS creates Sale + Customer + Nasiya + 5 SMS in 1 request!
    due_date = serializers.DateField(write_only=True, required=False, allow_null=True)
    customer_full_name = serializers.CharField(write_only=True, required=False, allow_blank=True)
    customer_phone_input = serializers.CharField(write_only=True, required=False, allow_blank=True)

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
            "debt_amount",
            "is_returned",
            "returned_at",
            "return_reason",
            "note",
            "sold_by_name",
            "sold_at",
            "items",
            "items_input",
            "due_date",
            "customer_full_name",
            "customer_phone_input",
            "created_at",
        ]
        read_only_fields = ["total_amount", "debt_amount", "is_returned", "returned_at"]

    @transaction.atomic
    def create(self, validated_data):
        items_data = validated_data.pop("items_input", [])
        due_date = validated_data.pop("due_date", None)
        cust_name = (validated_data.pop("customer_full_name", "") or "").strip()
        cust_phone = (validated_data.pop("customer_phone_input", "") or "").strip()

        if not items_data:
            raise serializers.ValidationError({"items_input": "Kamida bitta mahsulot qo'shing."})

        request = self.context.get("request")
        shop = validated_data.get("shop") or request.user.shop
        user = request.user if request and request.user.is_authenticated else None

        customer = validated_data.get("customer")
        if not customer and cust_phone:
            customer, _ = Customer.objects.get_or_create(
                shop=shop,
                phone=cust_phone,
                defaults={"full_name": cust_name or cust_phone},
            )

        payment_type = validated_data.get("payment_type", "CASH")
        discount_amount = Decimal(str(validated_data.get("discount_amount", 0)))

        sale = Sale.objects.create(
            shop=shop,
            customer=customer,
            payment_type=payment_type,
            discount_amount=discount_amount,
            note=validated_data.get("note", ""),
            sold_by=user,
            sold_at=validated_data.get("sold_at") or timezone.now(),
            **({"client_uuid": validated_data["client_uuid"]} if validated_data.get("client_uuid") else {}),
        )

        total_amount = Decimal("0")
        total_cost = Decimal("0")
        item_summaries = []

        for item in items_data:
            product = item["product"]
            if product.shop_id != shop.id:
                raise serializers.ValidationError("Boshqa do'kon mahsulotini sotib bo'lmaydi.")
            unit = item.get("unit") or product.base_unit
            qty = Decimal(str(item["quantity"]))
            base_qty = product.convert_to_base_qty(qty, unit)

            unit_price = item.get("unit_price")
            if unit_price is None:
                if unit.id == product.base_unit_id:
                    unit_price = product.sell_price
                else:
                    conv = product.unit_conversions.filter(from_unit=unit, is_deleted=False).first()
                    unit_price = (
                        conv.sell_price_override
                        if conv and conv.sell_price_override is not None
                        else product.sell_price * conv.multiplier_to_base
                    )
            unit_price = Decimal(str(unit_price))
            subtotal = (qty * unit_price).quantize(Decimal("0.01"))
            item_cost = (base_qty * product.cost_price).quantize(Decimal("0.01"))
            total_amount += subtotal
            total_cost += item_cost

            SaleItem.objects.create(
                shop=shop,
                sale=sale,
                product=product,
                unit=unit,
                quantity=qty,
                base_quantity=base_qty,
                unit_price=unit_price,
                cost_price_snapshot=product.cost_price,
                subtotal=subtotal,
            )
            StockMovement.record(
                shop=shop,
                product=product,
                movement_type="SALE",
                delta_qty_base=-base_qty,
                unit=unit,
                input_qty=qty,
                reference_id=f"SALE-{sale.id}",
                note=f"Savdo #{sale.id}",
                created_by=user,
            )
            item_summaries.append(f"{product.name} ({qty:g} {unit.short_name})")

        net_total = max(Decimal("0"), total_amount - discount_amount)
        if payment_type in ("CASH", "CARD"):
            paid_amount = net_total
            debt_amount = Decimal("0")
        elif payment_type == "NASIYA":
            paid_amount = Decimal(str(validated_data.get("paid_amount", 0)))
            debt_amount = max(Decimal("0"), net_total - paid_amount)
        else:  # MIXED
            paid_amount = Decimal(str(validated_data.get("paid_amount", 0)))
            debt_amount = max(Decimal("0"), net_total - paid_amount)

        if debt_amount > 0 and not customer:
            raise serializers.ValidationError({"customer": "Nasiya savdo uchun mijoz ismi va telefon raqami shart."})

        sale.total_amount = total_amount
        sale.total_cost = total_cost
        sale.paid_amount = paid_amount
        sale.debt_amount = debt_amount
        sale.save(update_fields=["total_amount", "total_cost", "paid_amount", "debt_amount", "sync_version", "updated_at"])

        if paid_amount > 0:
            CashboxTransaction.objects.create(
                shop=shop,
                direction="IN",
                source="SALE",
                payment_method="CARD" if payment_type == "CARD" else "CASH",
                amount=paid_amount,
                reference_id=f"SALE-{sale.id}",
                note=f"Savdo #{sale.id}",
                created_by=user,
            )

        if debt_amount > 0:
            from apps.nasiya.services import create_debt_with_sms_schedule

            effective_due = due_date or (timezone.localdate() + timedelta(days=30))
            create_debt_with_sms_schedule(
                shop=shop,
                customer=customer,
                sale=sale,
                total_amount=net_total,
                initial_payment=paid_amount,
                due_date=effective_due,
                items_summary=", ".join(item_summaries),
                created_by=user,
            )

        return sale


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
            "created_at",
        ]

    @transaction.atomic
    def create(self, validated_data):
        request = self.context.get("request")
        shop = validated_data.get("shop") or request.user.shop
        user = request.user if request and request.user.is_authenticated else None
        expense = Expense.objects.create(created_by=user, **validated_data)
        CashboxTransaction.objects.create(
            shop=shop,
            direction="OUT",
            source="EXPENSE",
            payment_method=expense.payment_method,
            amount=expense.amount,
            reference_id=f"EXP-{expense.id}",
            note=f"{expense.get_category_display()}: {expense.note}",
            created_by=user,
        )
        return expense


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
            "created_at",
        ]
