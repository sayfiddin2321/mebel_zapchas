from django.db import transaction
from django.db.models import Q, Sum
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from django.utils.dateparse import parse_date

from apps.audit.models import log_audit
from apps.common.exceptions import BusinessError
from apps.common.mixins import TenantModelViewSet
from apps.common.permissions import IsActiveShopMember, make_employee_permission, user_can
from apps.sales.models import CashboxTransaction, CashShift, Customer, Expense, Quote, Sale
from apps.sales.serializers import (
    CashboxTransactionSerializer,
    CashShiftSerializer,
    CustomerSerializer,
    ExpenseSerializer,
    QuoteSerializer,
    SaleReturnSerializer,
    SaleSerializer,
)
from apps.sales.services import (
    cancel_quote,
    close_shift,
    convert_quote_to_sale,
    create_manual_cash,
    create_return,
    open_shift,
    reverse_cash,
    shift_cash_totals,
)


class CustomerViewSet(TenantModelViewSet):
    queryset = Customer.objects.all()
    serializer_class = CustomerSerializer
    permission_classes = [make_employee_permission("can_sell")]
    search_fields = ["full_name", "phone", "address"]

    def _guard_terms(self, serializer):
        """Ulgurji narx va nasiya limitini faqat chegirma huquqi borlar belgilaydi."""
        if {"price_type", "credit_limit"} & set(serializer.validated_data) and not user_can(self.request.user, "can_give_discount"):
            raise PermissionDenied("Narx turi va limitni o'zgartirishga ruxsatingiz yo'q.")

    def perform_create(self, serializer):
        self._guard_terms(serializer)
        super().perform_create(serializer)

    def perform_update(self, serializer):
        self._guard_terms(serializer)
        super().perform_update(serializer)

    def perform_destroy(self, instance):
        if not user_can(self.request.user, "can_manage_nasiya"):
            raise PermissionDenied()
        if instance.debts.filter(is_deleted=False, remaining_amount__gt=0).exists():
            raise BusinessError("Mijozning yopilmagan nasiyasi bor.")
        super().perform_destroy(instance)


class SaleViewSet(TenantModelViewSet):
    """Savdo o'zgartirilmaydi va o'chirilmaydi: xato faqat qaytarish orqali tuzatiladi."""

    http_method_names = ["get", "post", "head", "options"]
    queryset = Sale.objects.select_related("customer", "sold_by").prefetch_related("items__product", "items__unit")
    serializer_class = SaleSerializer
    permission_classes = [make_employee_permission("can_sell")]
    filterset_fields = {"payment_type": ["exact"], "is_returned": ["exact"], "customer": ["exact"], "sold_at": ["date", "date__gte", "date__lte"]}
    search_fields = ["customer__full_name", "customer__phone", "note", "items__product__name"]

    @action(detail=True, methods=["post"], url_path="return")
    def return_sale(self, request, pk=None):
        sale = self.get_object()
        ret = create_return(
            sale=sale,
            user=request.user,
            items=request.data.get("items"),
            reason=request.data.get("reason", ""),
            refund_method=request.data.get("refund_method"),
        )
        data = SaleSerializer(self.get_queryset().get(pk=sale.pk)).data
        data["return"] = SaleReturnSerializer(ret).data
        return Response(data)


class ExpenseViewSet(TenantModelViewSet):
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]
    queryset = Expense.objects.select_related("created_by")
    serializer_class = ExpenseSerializer
    permission_classes = [make_employee_permission("can_manage_expenses", restrict_read=True)]
    filterset_fields = ["category", "payment_method"]
    search_fields = ["note"]

    @transaction.atomic
    def perform_update(self, serializer):
        if self.request.user.role == "EMPLOYEE":
            raise PermissionDenied("Xarajatni faqat do'kon egasi tahrirlay oladi.")
        old = self.get_object()
        reverse_cash(shop=old.shop, user=self.request.user, reference_id=f"EXP-{old.id}", note="Xarajat tahrirlandi")
        exp = serializer.save()
        from apps.sales.services import record_cash

        record_cash(
            shop=exp.shop,
            user=self.request.user,
            direction="OUT",
            source="EXPENSE",
            method=exp.payment_method,
            amount=exp.amount,
            reference_id=f"EXP-{exp.id}",
            note=f"{exp.get_category_display()}: {exp.note}".strip(": "),
            occurred_at=exp.occurred_at,
        )
        log_audit(
            shop=exp.shop, user=self.request.user, action="UPDATE", entity_type="Expense", entity_id=exp.id,
            summary=f"Xarajat tahrirlandi: {exp.get_category_display()} {exp.amount:g}",
        )

    @transaction.atomic
    def perform_destroy(self, instance):
        if self.request.user.role == "EMPLOYEE":
            raise PermissionDenied("Xarajatni faqat do'kon egasi bekor qila oladi.")
        super().perform_destroy(instance)
        reverse_cash(shop=instance.shop, user=self.request.user, reference_id=f"EXP-{instance.id}", note="Xarajat bekor qilindi")


class CashboxViewSet(TenantModelViewSet):
    http_method_names = ["get", "post", "head", "options"]
    queryset = CashboxTransaction.objects.select_related("created_by")
    serializer_class = CashboxTransactionSerializer
    permission_classes = [make_employee_permission("can_manage_expenses", restrict_read=True)]
    filterset_fields = ["direction", "source", "payment_method"]

    def create(self, request, *args, **kwargs):
        if not request.user.shop:
            raise BusinessError("Foydalanuvchi do'konga biriktirilmagan.")
        tx = create_manual_cash(
            shop=request.user.shop,
            user=request.user,
            direction=request.data.get("direction"),
            amount=request.data.get("amount"),
            payment_method=request.data.get("payment_method", "CASH"),
            note=request.data.get("note", ""),
        )
        log_audit(
            shop=tx.shop, user=request.user, action="CREATE", entity_type="Cashbox", entity_id=tx.id,
            summary=f"Kassa ({tx.get_direction_display()}): {tx.amount:g} - {tx.note}",
        )
        return Response(CashboxTransactionSerializer(tx).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["get"], url_path="balance")
    def balance(self, request):
        agg = self.get_queryset().aggregate(
            cash_in=Sum("amount", filter=Q(direction="IN", payment_method="CASH")),
            cash_out=Sum("amount", filter=Q(direction="OUT", payment_method="CASH")),
            card_in=Sum("amount", filter=Q(direction="IN", payment_method="CARD")),
            card_out=Sum("amount", filter=Q(direction="OUT", payment_method="CARD")),
        )
        v = {k: x or 0 for k, x in agg.items()}
        cash, card = v["cash_in"] - v["cash_out"], v["card_in"] - v["card_out"]
        return Response(
            {
                "cash_balance": float(cash),
                "card_balance": float(card),
                "total_balance": float(cash + card),
                "total_in": float(v["cash_in"] + v["card_in"]),
                "total_out": float(v["cash_out"] + v["card_out"]),
            }
        )


class CashShiftViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    queryset = CashShift.objects.select_related("user")
    serializer_class = CashShiftSerializer
    permission_classes = [IsActiveShopMember]

    def get_queryset(self):
        user = self.request.user
        qs = super().get_queryset().filter(shop_id=user.shop_id, is_deleted=False)
        return qs.filter(user=user) if user.role == "EMPLOYEE" else qs

    @action(detail=False, methods=["post"], url_path="open")
    def open(self, request):
        if not request.user.shop:
            raise BusinessError("Foydalanuvchi do'konga biriktirilmagan.")
        shift = open_shift(shop=request.user.shop, user=request.user, opening_cash=request.data.get("opening_cash", 0))
        return Response(CashShiftSerializer(shift).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="close")
    def close(self, request, pk=None):
        shift = close_shift(
            shift=self.get_object(), user=request.user, counted_cash=request.data.get("counted_cash"), note=request.data.get("note", "")
        )
        return Response(CashShiftSerializer(shift).data)

    @action(detail=True, methods=["get"], url_path="totals")
    def totals(self, request, pk=None):
        # Kassir kutilgan summani yopishdan oldin ko'rmaydi (ko'r-ko'rona sanash)
        shift = self.get_object()
        if request.user.role == "EMPLOYEE" and not shift.closed_at:
            raise PermissionDenied("Kutilgan summa smena yopilgandan keyin ko'rinadi.")
        return Response({k: float(v) for k, v in shift_cash_totals(shift).items()})


class QuoteViewSet(TenantModelViewSet):
    http_method_names = ["get", "post", "head", "options"]
    queryset = Quote.objects.select_related("customer", "created_by", "converted_sale").prefetch_related("items__product", "items__unit")
    serializer_class = QuoteSerializer
    permission_classes = [make_employee_permission("can_sell")]
    filterset_fields = ["status", "is_reserved", "customer"]
    search_fields = ["customer_name", "customer_phone", "note"]

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        quote = cancel_quote(quote=self.get_object(), user=request.user)
        return Response(QuoteSerializer(quote).data)

    @action(detail=True, methods=["post"], url_path="convert")
    def convert(self, request, pk=None):
        raw_due = request.data.get("due_date")
        due_date = parse_date(raw_due) if raw_due else None
        sale = convert_quote_to_sale(
            quote=self.get_object(),
            user=request.user,
            payment_type=request.data.get("payment_type", "CASH"),
            paid_amount=request.data.get("paid_amount", 0),
            payments=request.data.get("payments"),
            due_date=due_date,
            note=request.data.get("note", ""),
            customer_address=request.data.get("customer_address", ""),
        )
        return Response(
            {
                "sale": SaleSerializer(sale).data,
                "quote": QuoteSerializer(self.get_queryset().get(pk=pk)).data,
            },
            status=status.HTTP_201_CREATED,
        )
