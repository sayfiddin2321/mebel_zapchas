import uuid
from datetime import date, datetime
from decimal import Decimal
from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_date, parse_datetime
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.models import log_audit
from apps.common.permissions import IsActiveShopMember
from apps.hr.models import Attendance, EmployeeProfile, PayrollTransaction
from apps.hr.views import AttendanceSerializer, EmployeeProfileSerializer, PayrollTransactionSerializer
from apps.inventory.models import Category, Product, ProductUnitConversion, StockIn, StockInItem, StockMovement, Supplier, Unit
from apps.inventory.serializers import CategorySerializer, ProductSerializer, SupplierSerializer, UnitSerializer
from apps.nasiya.models import Debt, DebtPayment, ScheduledSMS
from apps.nasiya.services import apply_debt_payment, create_debt_with_sms_schedule
from apps.nasiya.views import DebtSerializer, ScheduledSMSSerializer
from apps.sales.models import CashboxTransaction, Customer, Expense, Sale, SaleItem
from apps.sales.serializers import CustomerSerializer, ExpenseSerializer, SaleSerializer
from apps.sync.models import SyncOperationLog


def _parse_uuid(val) -> uuid.UUID:
    return uuid.UUID(str(val))


def _resolve_by_id_or_uuid(model_cls, shop, raw_id=None, raw_uuid=None):
    if raw_uuid:
        obj = model_cls.objects.filter(shop=shop, client_uuid=_parse_uuid(raw_uuid)).first()
        if obj:
            return obj
    if raw_id:
        return model_cls.objects.filter(shop=shop, pk=raw_id).first()
    return None


class SyncPushView(APIView):
    """
    Receives a batch of offline-queued operations from the mobile app.
    Supports:
      - category_upsert
      - supplier_upsert
      - customer_upsert
      - product_upsert
      - stock_in_create
      - sale_create (including inline Nasiya + automatic 5-SMS scheduling & ON_CREATE dispatch!)
      - debt_payment_create (auto-cancels pending SMS on full payoff)
      - expense_create
      - attendance_upsert
    """
    permission_classes = [IsActiveShopMember]

    def post(self, request):
        user = request.user
        shop = user.shop
        if not shop:
            return Response({"detail": "Do'kon topilmadi."}, status=400)

        device_id = request.data.get("device_id", "")
        operations = request.data.get("operations", [])
        if not isinstance(operations, list):
            return Response({"detail": "'operations' ro'yxat bo'lishi kerak."}, status=400)

        results = []
        applied_count = 0
        skipped_count = 0
        failed_count = 0

        for op in operations:
            op_type = op.get("type", "")
            raw_uuid = op.get("client_uuid")
            payload = op.get("payload") or {}

            if not raw_uuid:
                failed_count += 1
                results.append({"client_uuid": None, "type": op_type, "status": "FAILED", "error": "client_uuid majburiy"})
                continue

            try:
                op_uuid = _parse_uuid(raw_uuid)
            except ValueError:
                failed_count += 1
                results.append({"client_uuid": raw_uuid, "type": op_type, "status": "FAILED", "error": "Noto'g'ri UUID"})
                continue

            # Idempotency check: never apply the same offline operation twice!
            existing = SyncOperationLog.objects.filter(shop=shop, client_uuid=op_uuid).first()
            if existing and existing.status == "APPLIED":
                skipped_count += 1
                results.append(
                    {
                        "client_uuid": str(op_uuid),
                        "type": op_type,
                        "status": "ALREADY_APPLIED",
                        "server_id": existing.server_id,
                    }
                )
                continue

            try:
                with transaction.atomic():
                    server_id = self._apply_operation(shop, user, op_type, op_uuid, payload)
                    SyncOperationLog.objects.update_or_create(
                        shop=shop,
                        client_uuid=op_uuid,
                        defaults={
                            "entity_type": op_type,
                            "server_id": str(server_id),
                            "device_id": device_id,
                            "status": "APPLIED",
                            "error_message": "",
                            "processed_by": user,
                        },
                    )
                    applied_count += 1
                    results.append(
                        {
                            "client_uuid": str(op_uuid),
                            "type": op_type,
                            "status": "APPLIED",
                            "server_id": str(server_id),
                        }
                    )
            except Exception as exc:
                failed_count += 1
                results.append(
                    {
                        "client_uuid": str(op_uuid),
                        "type": op_type,
                        "status": "FAILED",
                        "error": str(exc),
                    }
                )

        shop.last_synced_at = timezone.now()
        shop.save(update_fields=["last_synced_at"])

        log_audit(
            shop=shop,
            user=user,
            action="SYNC",
            entity_type="SyncPush",
            summary=f"Offline sinxronlash: {applied_count} qo'llandi, {skipped_count} takroriy, {failed_count} xato",
            metadata={"device_id": device_id},
        )

        return Response(
            {
                "applied": applied_count,
                "already_applied": skipped_count,
                "failed": failed_count,
                "current_sync_version": shop.sync_version,
                "server_time": timezone.now(),
                "results": results,
            },
            status=status.HTTP_200_OK,
        )

    def _apply_operation(self, shop, user, op_type: str, op_uuid: uuid.UUID, payload: dict):
        if op_type == "category_upsert":
            obj, _ = Category.objects.update_or_create(
                shop=shop,
                client_uuid=op_uuid,
                defaults={"name": payload["name"], "is_deleted": payload.get("is_deleted", False)},
            )
            return obj.id

        if op_type == "supplier_upsert":
            obj, _ = Supplier.objects.update_or_create(
                shop=shop,
                client_uuid=op_uuid,
                defaults={
                    "name": payload["name"],
                    "phone": payload.get("phone", ""),
                    "company": payload.get("company", ""),
                    "note": payload.get("note", ""),
                    "is_deleted": payload.get("is_deleted", False),
                },
            )
            return obj.id

        if op_type == "customer_upsert":
            obj, _ = Customer.objects.update_or_create(
                shop=shop,
                client_uuid=op_uuid,
                defaults={
                    "full_name": payload["full_name"],
                    "phone": payload["phone"],
                    "address": payload.get("address", ""),
                    "note": payload.get("note", ""),
                    "is_deleted": payload.get("is_deleted", False),
                },
            )
            return obj.id

        if op_type == "product_upsert":
            base_unit = _resolve_by_id_or_uuid(
                Unit, shop, payload.get("base_unit_id"), payload.get("base_unit_uuid")
            ) or Unit.objects.filter(shop=shop).first()
            category = _resolve_by_id_or_uuid(Category, shop, payload.get("category_id"), payload.get("category_uuid"))
            existing_prod = Product.objects.filter(shop=shop, client_uuid=op_uuid).first()
            if existing_prod:
                # NOTE: Never overwrite stock_qty directly during conflict! Stock is governed by StockMovement ledger.
                existing_prod.name = payload.get("name", existing_prod.name)
                existing_prod.barcode = payload.get("barcode", existing_prod.barcode)
                existing_prod.category = category
                existing_prod.base_unit = base_unit
                existing_prod.cost_price = Decimal(str(payload.get("cost_price", existing_prod.cost_price)))
                existing_prod.sell_price = Decimal(str(payload.get("sell_price", existing_prod.sell_price)))
                existing_prod.min_stock = Decimal(str(payload.get("min_stock", existing_prod.min_stock)))
                existing_prod.warehouse_location = payload.get("warehouse_location", existing_prod.warehouse_location)
                existing_prod.is_deleted = payload.get("is_deleted", False)
                existing_prod.save()
                return existing_prod.id
            prod = Product.objects.create(
                shop=shop,
                client_uuid=op_uuid,
                name=payload["name"],
                barcode=payload.get("barcode", ""),
                category=category,
                base_unit=base_unit,
                cost_price=Decimal(str(payload.get("cost_price", 0))),
                sell_price=Decimal(str(payload.get("sell_price", 0))),
                stock_qty=Decimal(str(payload.get("initial_stock_qty", payload.get("stock_qty", 0)))),
                min_stock=Decimal(str(payload.get("min_stock", 5))),
                warehouse_location=payload.get("warehouse_location", ""),
            )
            return prod.id

        if op_type == "stock_in_create":
            supplier = _resolve_by_id_or_uuid(Supplier, shop, payload.get("supplier_id"), payload.get("supplier_uuid"))
            stock_in = StockIn.objects.create(
                shop=shop,
                client_uuid=op_uuid,
                supplier=supplier,
                note=payload.get("note", ""),
                received_by=user,
            )
            total_cost = Decimal("0")
            for it in payload.get("items", []):
                prod = _resolve_by_id_or_uuid(Product, shop, it.get("product_id"), it.get("product_uuid"))
                if not prod:
                    raise ValueError("Kirim mahsuloti topilmadi")
                unit = _resolve_by_id_or_uuid(Unit, shop, it.get("unit_id"), it.get("unit_uuid")) or prod.base_unit
                qty = Decimal(str(it["quantity"]))
                unit_cost = Decimal(str(it["unit_cost"]))
                base_qty = prod.convert_to_base_qty(qty, unit)
                sub = (qty * unit_cost).quantize(Decimal("0.01"))
                total_cost += sub
                StockInItem.objects.create(
                    shop=shop,
                    stock_in=stock_in,
                    product=prod,
                    unit=unit,
                    quantity=qty,
                    base_quantity=base_qty,
                    unit_cost=unit_cost,
                    subtotal=sub,
                )
                StockMovement.record(
                    shop=shop,
                    product=prod,
                    movement_type="STOCK_IN",
                    delta_qty_base=base_qty,
                    unit=unit,
                    input_qty=qty,
                    reference_id=f"STOCKIN-{stock_in.id}",
                    note=payload.get("note", "Offline kirim"),
                    created_by=user,
                )
            stock_in.total_cost = total_cost
            stock_in.save(update_fields=["total_cost", "sync_version", "updated_at"])
            return stock_in.id

        if op_type == "sale_create":
            customer = _resolve_by_id_or_uuid(Customer, shop, payload.get("customer_id"), payload.get("customer_uuid"))
            if not customer and payload.get("customer_phone"):
                customer, _ = Customer.objects.get_or_create(
                    shop=shop,
                    phone=payload["customer_phone"].strip(),
                    defaults={"full_name": (payload.get("customer_name") or payload["customer_phone"]).strip()},
                )
            payment_type = payload.get("payment_type", "CASH")
            discount = Decimal(str(payload.get("discount_amount", 0)))
            sold_at = parse_datetime(payload["sold_at"]) if payload.get("sold_at") else timezone.now()

            sale = Sale.objects.create(
                shop=shop,
                client_uuid=op_uuid,
                customer=customer,
                payment_type=payment_type,
                discount_amount=discount,
                note=payload.get("note", ""),
                sold_by=user,
                sold_at=sold_at,
            )
            total_amount = Decimal("0")
            total_cost = Decimal("0")
            summaries = []
            for it in payload.get("items", []):
                prod = _resolve_by_id_or_uuid(Product, shop, it.get("product_id"), it.get("product_uuid"))
                if not prod:
                    raise ValueError("Savdo mahsuloti topilmadi")
                unit = _resolve_by_id_or_uuid(Unit, shop, it.get("unit_id"), it.get("unit_uuid")) or prod.base_unit
                qty = Decimal(str(it["quantity"]))
                base_qty = prod.convert_to_base_qty(qty, unit)
                unit_price = Decimal(str(it.get("unit_price", prod.sell_price)))
                sub = (qty * unit_price).quantize(Decimal("0.01"))
                total_amount += sub
                total_cost += (base_qty * prod.cost_price).quantize(Decimal("0.01"))

                SaleItem.objects.create(
                    shop=shop,
                    sale=sale,
                    product=prod,
                    unit=unit,
                    quantity=qty,
                    base_quantity=base_qty,
                    unit_price=unit_price,
                    cost_price_snapshot=prod.cost_price,
                    subtotal=sub,
                )
                StockMovement.record(
                    shop=shop,
                    product=prod,
                    movement_type="SALE",
                    delta_qty_base=-base_qty,
                    unit=unit,
                    input_qty=qty,
                    reference_id=f"SALE-{sale.id}",
                    note="Offline savdo",
                    created_by=user,
                )
                summaries.append(f"{prod.name} ({qty:g} {unit.short_name})")

            net_total = max(Decimal("0"), total_amount - discount)
            if payment_type in ("CASH", "CARD"):
                paid_amount = net_total
                debt_amount = Decimal("0")
            else:
                paid_amount = Decimal(str(payload.get("paid_amount", 0)))
                debt_amount = max(Decimal("0"), net_total - paid_amount)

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
                    note=f"Offline savdo #{sale.id}",
                    created_by=user,
                )

            if debt_amount > 0 and customer:
                due_d = parse_date(payload["due_date"]) if payload.get("due_date") else timezone.localdate()
                debt_uuid = _parse_uuid(payload["debt_client_uuid"]) if payload.get("debt_client_uuid") else None
                create_debt_with_sms_schedule(
                    shop=shop,
                    customer=customer,
                    sale=sale,
                    total_amount=net_total,
                    initial_payment=paid_amount,
                    due_date=due_d,
                    items_summary=", ".join(summaries),
                    note=payload.get("note", ""),
                    created_by=user,
                    client_uuid=debt_uuid,
                )
            return sale.id

        if op_type == "debt_payment_create":
            debt = _resolve_by_id_or_uuid(Debt, shop, payload.get("debt_id"), payload.get("debt_uuid"))
            if not debt:
                raise ValueError("Nasiya topilmadi")
            payment = apply_debt_payment(
                debt=debt,
                amount=Decimal(str(payload["amount"])),
                payment_method=payload.get("payment_method", "CASH"),
                note=payload.get("note", "Offline to'lov"),
                received_by=user,
                client_uuid=op_uuid,
            )
            return payment.id

        if op_type == "expense_create":
            exp = Expense.objects.create(
                shop=shop,
                client_uuid=op_uuid,
                category=payload.get("category", "OTHER"),
                amount=Decimal(str(payload["amount"])),
                payment_method=payload.get("payment_method", "CASH"),
                note=payload.get("note", ""),
                created_by=user,
            )
            CashboxTransaction.objects.create(
                shop=shop,
                direction="OUT",
                source="EXPENSE",
                payment_method=exp.payment_method,
                amount=exp.amount,
                reference_id=f"EXP-{exp.id}",
                note=f"Offline xarajat: {exp.note}",
                created_by=user,
            )
            return exp.id

        if op_type == "attendance_upsert":
            att_date = parse_date(payload["date"]) if payload.get("date") else timezone.localdate()
            check_in = parse_datetime(payload["check_in"]) if payload.get("check_in") else None
            check_out = parse_datetime(payload["check_out"]) if payload.get("check_out") else None
            att, _ = Attendance.objects.update_or_create(
                shop=shop,
                employee=user,
                date=att_date,
                defaults={
                    "check_in": check_in,
                    "check_out": check_out,
                    "status": payload.get("status", "PRESENT"),
                    "late_minutes": int(payload.get("late_minutes", 0)),
                    "worked_hours": Decimal(str(payload.get("worked_hours", 0))),
                    "note": payload.get("note", ""),
                },
            )
            return att.id

        raise ValueError(f"Noma'lum sync operatsiya turi: {op_type}")


class SyncPullView(APIView):
    """
    Returns all changes for the authenticated user's shop where sync_version > since_version.
    Passing since_version=0 performs a full restore (e.g. when the owner switches to a new phone!).
    """
    permission_classes = [IsActiveShopMember]

    def get(self, request):
        shop = request.user.shop
        if not shop:
            return Response({"detail": "Do'kon topilmadi."}, status=400)

        since_version = int(request.query_params.get("since_version", 0))
        ctx = {"request": request}

        def qs_delta(model_cls):
            return model_cls.objects.filter(shop=shop, sync_version__gt=since_version)

        data = {
            "shop": {
                "id": shop.id,
                "name": shop.name,
                "phone": shop.phone,
                "address": shop.address,
                "currency": shop.currency,
                "sms_enabled": shop.sms_enabled,
                "sms_balance": shop.sms_balance,
                "work_start_time": str(shop.work_start_time),
                "work_end_time": str(shop.work_end_time),
            },
            "since_version": since_version,
            "current_sync_version": shop.sync_version,
            "server_time": timezone.now(),
            "units": UnitSerializer(qs_delta(Unit), many=True).data,
            "categories": CategorySerializer(qs_delta(Category), many=True).data,
            "suppliers": SupplierSerializer(qs_delta(Supplier), many=True).data,
            "products": ProductSerializer(
                qs_delta(Product).select_related("category", "base_unit").prefetch_related("unit_conversions__from_unit"),
                many=True,
                context=ctx,
            ).data,
            "customers": CustomerSerializer(qs_delta(Customer), many=True).data,
            "sales": SaleSerializer(
                qs_delta(Sale).select_related("customer", "sold_by").prefetch_related("items__product", "items__unit")[:200],
                many=True,
            ).data,
            "debts": DebtSerializer(
                qs_delta(Debt).select_related("customer").prefetch_related("payments", "scheduled_sms")[:200],
                many=True,
            ).data,
            "expenses": ExpenseSerializer(qs_delta(Expense).select_related("created_by")[:200], many=True).data,
            "attendance": AttendanceSerializer(
                qs_delta(Attendance).select_related("employee", "approved_by")[:200], many=True
            ).data,
            "deleted_uuids": {
                "products": list(Product.objects.filter(shop=shop, is_deleted=True, sync_version__gt=since_version).values_list("client_uuid", flat=True)),
                "customers": list(Customer.objects.filter(shop=shop, is_deleted=True, sync_version__gt=since_version).values_list("client_uuid", flat=True)),
            },
        }
        shop.last_synced_at = timezone.now()
        shop.save(update_fields=["last_synced_at"])
        return Response(data)
