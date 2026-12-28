from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from rest_framework.decorators import action
from rest_framework.response import Response
from apps.audit.models import log_audit
from apps.common.mixins import TenantModelViewSet
from apps.common.permissions import make_employee_permission
from apps.inventory.models import StockMovement
from apps.sales.models import CashboxTransaction, Customer, Expense, Sale
from apps.sales.serializers import (
    CashboxTransactionSerializer,
    CustomerSerializer,
    ExpenseSerializer,
    SaleSerializer,
)


class CustomerViewSet(TenantModelViewSet):
    queryset = Customer.objects.all()
    serializer_class = CustomerSerializer
    permission_classes = [make_employee_permission("can_sell")]
    search_fields = ["full_name", "phone", "address"]


class SaleViewSet(TenantModelViewSet):
    queryset = Sale.objects.select_related("customer", "sold_by").prefetch_related("items__product", "items__unit")
    serializer_class = SaleSerializer
    permission_classes = [make_employee_permission("can_sell")]
    filterset_fields = ["payment_type", "is_returned", "customer"]
    search_fields = ["customer__full_name", "customer__phone", "note"]

    @action(detail=True, methods=["post"], url_path="return")
    @transaction.atomic
    def return_sale(self, request, pk=None):
        sale = self.get_object()
        if sale.is_returned:
            return Response({"detail": "Bu savdo allaqachon qaytarilgan."}, status=400)

        reason = request.data.get("reason", "Mijoz tomonidan qaytarildi")
        sale.is_returned = True
        sale.returned_at = timezone.now()
        sale.return_reason = reason
        sale.save(update_fields=["is_returned", "returned_at", "return_reason", "sync_version", "updated_at"])

        for item in sale.items.all():
            StockMovement.record(
                shop=sale.shop,
                product=item.product,
                movement_type="RETURN",
                delta_qty_base=item.base_quantity,
                unit=item.unit,
                input_qty=item.quantity,
                reference_id=f"RET-SALE-{sale.id}",
                note=reason,
                created_by=request.user,
            )

        if sale.paid_amount > 0:
            CashboxTransaction.objects.create(
                shop=sale.shop,
                direction="OUT",
                source="RETURN",
                payment_method="CARD" if sale.payment_type == "CARD" else "CASH",
                amount=sale.paid_amount,
                reference_id=f"RET-SALE-{sale.id}",
                note=f"Savdo #{sale.id} qaytarildi: {reason}",
                created_by=request.user,
            )

        # Cancel linked nasiya debt & pending SMS if any
        if hasattr(sale, "debt") and sale.debt:
            from apps.nasiya.services import cancel_pending_sms_for_debt

            debt = sale.debt
            debt.remaining_amount = 0
            debt.status = "CANCELLED"
            debt.save(update_fields=["remaining_amount", "status", "sync_version", "updated_at"])
            cancel_pending_sms_for_debt(debt)

        log_audit(
            shop=sale.shop,
            user=request.user,
            action="UPDATE",
            entity_type="Sale",
            entity_id=sale.id,
            summary=f"Savdo #{sale.id} qaytarildi ({reason})",
        )
        return Response(SaleSerializer(sale).data)


class ExpenseViewSet(TenantModelViewSet):
    queryset = Expense.objects.select_related("created_by")
    serializer_class = ExpenseSerializer
    permission_classes = [make_employee_permission("can_manage_expenses")]
    filterset_fields = ["category", "payment_method"]
    search_fields = ["note"]


class CashboxViewSet(TenantModelViewSet):
    queryset = CashboxTransaction.objects.select_related("created_by")
    serializer_class = CashboxTransactionSerializer
    permission_classes = [make_employee_permission("can_manage_expenses")]
    filterset_fields = ["direction", "source", "payment_method"]

    @action(detail=False, methods=["get"], url_path="balance")
    def balance(self, request):
        qs = self.get_queryset()
        cash_in = qs.filter(direction="IN", payment_method="CASH").aggregate(s=Sum("amount"))["s"] or 0
        cash_out = qs.filter(direction="OUT", payment_method="CASH").aggregate(s=Sum("amount"))["s"] or 0
        card_in = qs.filter(direction="IN", payment_method="CARD").aggregate(s=Sum("amount"))["s"] or 0
        card_out = qs.filter(direction="OUT", payment_method="CARD").aggregate(s=Sum("amount"))["s"] or 0
        return Response(
            {
                "cash_balance": float(cash_in - cash_out),
                "card_balance": float(card_in - card_out),
                "total_balance": float((cash_in - cash_out) + (card_in - card_out)),
                "total_in": float(cash_in + card_in),
                "total_out": float(cash_out + card_out),
            }
        )
