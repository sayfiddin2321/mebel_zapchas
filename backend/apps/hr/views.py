from datetime import datetime
from decimal import Decimal
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.common.mixins import TenantModelViewSet
from apps.common.permissions import IsActiveShopMember, IsShopOwnerOrSuperAdmin
from apps.hr.models import Attendance, EmployeeProfile, PayrollTransaction
from apps.sales.models import CashboxTransaction


class EmployeeProfileSerializer(serializers.ModelSerializer):
    full_name = serializers.CharField(source="user.full_name", read_only=True)
    phone = serializers.CharField(source="user.phone", read_only=True)

    class Meta:
        model = EmployeeProfile
        fields = [
            "id",
            "client_uuid",
            "user",
            "full_name",
            "phone",
            "position",
            "salary_type",
            "base_salary",
            "work_start_time",
            "work_end_time",
            "hired_date",
        ]


class AttendanceSerializer(serializers.ModelSerializer):
    employee_name = serializers.CharField(source="employee.full_name", read_only=True)
    approved_by_name = serializers.CharField(source="approved_by.full_name", read_only=True, default="")

    class Meta:
        model = Attendance
        fields = [
            "id",
            "client_uuid",
            "employee",
            "employee_name",
            "date",
            "check_in",
            "check_out",
            "status",
            "late_minutes",
            "worked_hours",
            "is_approved",
            "approved_by_name",
            "note",
        ]


class PayrollTransactionSerializer(serializers.ModelSerializer):
    employee_name = serializers.CharField(source="employee.full_name", read_only=True)
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, default="")

    class Meta:
        model = PayrollTransaction
        fields = [
            "id",
            "client_uuid",
            "employee",
            "employee_name",
            "tx_type",
            "amount",
            "year",
            "month",
            "note",
            "created_by_name",
            "created_at",
        ]

    @transaction.atomic
    def create(self, validated_data):
        request = self.context.get("request")
        shop = validated_data.get("shop") or request.user.shop
        user = request.user if request and request.user.is_authenticated else None
        tx = PayrollTransaction.objects.create(created_by=user, **validated_data)
        if tx.tx_type in ("ADVANCE", "SALARY_PAYMENT"):
            CashboxTransaction.objects.create(
                shop=shop,
                direction="OUT",
                source="SALARY",
                payment_method="CASH",
                amount=tx.amount,
                reference_id=f"PAY-{tx.id}",
                note=f"{tx.employee.full_name} - {tx.get_tx_type_display()} ({tx.month}/{tx.year})",
                created_by=user,
            )
        return tx


class EmployeeProfileViewSet(TenantModelViewSet):
    queryset = EmployeeProfile.objects.select_related("user")
    serializer_class = EmployeeProfileSerializer
    permission_classes = [IsShopOwnerOrSuperAdmin]


class AttendanceViewSet(TenantModelViewSet):
    queryset = Attendance.objects.select_related("employee", "approved_by")
    serializer_class = AttendanceSerializer
    permission_classes = [IsActiveShopMember]
    filterset_fields = ["employee", "date", "status", "is_approved"]

    def get_queryset(self):
        qs = super().get_queryset()
        if self.request.user.role == "EMPLOYEE":
            return qs.filter(employee=self.request.user)
        return qs

    @action(detail=False, methods=["post"], url_path="check-in")
    def check_in(self, request):
        user = request.user
        shop = user.shop
        today = timezone.localdate()
        now = timezone.localtime()

        profile = EmployeeProfile.objects.filter(user=user, shop=shop).first()
        expected_start = profile.work_start_time if profile else shop.work_start_time
        expected_dt = timezone.make_aware(datetime.combine(today, expected_start))
        late_mins = max(0, int((now - expected_dt).total_seconds() // 60))
        att_status = "LATE" if late_mins > 5 else "PRESENT"

        att, created = Attendance.objects.get_or_create(
            shop=shop,
            employee=user,
            date=today,
            defaults={
                "check_in": now,
                "status": att_status,
                "late_minutes": late_mins,
                "note": request.data.get("note", ""),
            },
        )
        if not created and not att.check_in:
            att.check_in = now
            att.status = att_status
            att.late_minutes = late_mins
            att.save()
        return Response(AttendanceSerializer(att).data, status=status.HTTP_200_OK)

    @action(detail=False, methods=["post"], url_path="check-out")
    def check_out(self, request):
        user = request.user
        shop = user.shop
        today = timezone.localdate()
        now = timezone.localtime()
        att = Attendance.objects.filter(shop=shop, employee=user, date=today).first()
        if not att:
            return Response({"detail": "Bugun uchun kelish (check-in) qayd etilmagan."}, status=400)
        att.check_out = now
        if att.check_in:
            hours = Decimal(str(round((now - att.check_in).total_seconds() / 3600, 2)))
            att.worked_hours = max(Decimal("0"), hours)
        att.save()
        return Response(AttendanceSerializer(att).data)

    @action(detail=True, methods=["post"], url_path="approve")
    def approve(self, request, pk=None):
        if request.user.role not in ("SHOP_OWNER", "SUPER_ADMIN"):
            return Response({"detail": "Faqat do'kon egasi davomatni tasdiqlashi mumkin."}, status=403)
        att = self.get_object()
        att.is_approved = True
        att.approved_by = request.user
        att.save()
        return Response(AttendanceSerializer(att).data)


class PayrollTransactionViewSet(TenantModelViewSet):
    queryset = PayrollTransaction.objects.select_related("employee", "created_by")
    serializer_class = PayrollTransactionSerializer
    permission_classes = [IsActiveShopMember]
    filterset_fields = ["employee", "tx_type", "year", "month"]

    def get_queryset(self):
        qs = super().get_queryset()
        if self.request.user.role == "EMPLOYEE":
            return qs.filter(employee=self.request.user)
        return qs

    def create(self, request, *args, **kwargs):
        if request.user.role not in ("SHOP_OWNER", "SUPER_ADMIN"):
            return Response({"detail": "Faqat do'kon egasi oylik/avans kiritishi mumkin."}, status=403)
        return super().create(request, *args, **kwargs)


class PayrollSummaryView(APIView):
    permission_classes = [IsActiveShopMember]

    def get(self, request):
        now = timezone.localdate()
        year = int(request.query_params.get("year", now.year))
        month = int(request.query_params.get("month", now.month))

        user = request.user
        if user.role == "EMPLOYEE":
            employees = User.objects.filter(pk=user.pk)
        else:
            employees = User.objects.filter(shop=user.shop, is_active=True)

        summary = []
        for emp in employees:
            profile = EmployeeProfile.objects.filter(user=emp, is_deleted=False).first()
            atts = Attendance.objects.filter(
                shop=emp.shop, employee=emp, date__year=year, date__month=month, is_deleted=False
            )
            days_present = atts.filter(status__in=["PRESENT", "LATE"]).count()
            days_absent = atts.filter(status="ABSENT").count()
            late_days = atts.filter(status="LATE").count()
            total_hours = atts.aggregate(s=Sum("worked_hours"))["s"] or Decimal("0")

            base_salary = profile.base_salary if profile else Decimal("0")
            salary_type = profile.salary_type if profile else "MONTHLY"

            if salary_type == "DAILY":
                earned = base_salary * days_present
            elif salary_type == "HOURLY":
                earned = (base_salary * total_hours).quantize(Decimal("0.01"))
            else:
                earned = base_salary

            txs = PayrollTransaction.objects.filter(
                shop=emp.shop, employee=emp, year=year, month=month, is_deleted=False
            )
            advances = txs.filter(tx_type="ADVANCE").aggregate(s=Sum("amount"))["s"] or Decimal("0")
            bonuses = txs.filter(tx_type="BONUS").aggregate(s=Sum("amount"))["s"] or Decimal("0")
            fines = txs.filter(tx_type="FINE").aggregate(s=Sum("amount"))["s"] or Decimal("0")
            paid = txs.filter(tx_type="SALARY_PAYMENT").aggregate(s=Sum("amount"))["s"] or Decimal("0")

            remaining = earned + bonuses - fines - advances - paid
            summary.append(
                {
                    "employee_id": emp.id,
                    "full_name": emp.full_name,
                    "phone": emp.phone,
                    "position": profile.position if profile else emp.get_role_display(),
                    "salary_type": salary_type,
                    "base_salary": float(base_salary),
                    "days_present": days_present,
                    "days_absent": days_absent,
                    "late_days": late_days,
                    "worked_hours": float(total_hours),
                    "earned": float(earned),
                    "bonuses": float(bonuses),
                    "fines": float(fines),
                    "advances": float(advances),
                    "paid": float(paid),
                    "remaining_salary": float(remaining),
                }
            )

        return Response({"year": year, "month": month, "employees": summary})
