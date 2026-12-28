from django.conf import settings
from django.db import models
from apps.common.models import TenantModel


class EmployeeProfile(TenantModel):
    SALARY_TYPE_CHOICES = [
        ("MONTHLY", "Belgilangan oylik"),
        ("DAILY", "Kunbay"),
        ("HOURLY", "Soatbay"),
    ]

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="employee_profile")
    position = models.CharField(max_length=100, default="Sotuvchi")
    salary_type = models.CharField(max_length=16, choices=SALARY_TYPE_CHOICES, default="MONTHLY")
    base_salary = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    work_start_time = models.TimeField(default="09:00:00")
    work_end_time = models.TimeField(default="18:00:00")
    hired_date = models.DateField(null=True, blank=True)

    def __str__(self):
        return f"{self.user.full_name} - {self.position}"


class Attendance(TenantModel):
    STATUS_CHOICES = [
        ("PRESENT", "Kelgan"),
        ("LATE", "Kechikkan"),
        ("ABSENT", "Kelmagan"),
    ]

    employee = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="attendances")
    date = models.DateField(db_index=True)
    check_in = models.DateTimeField(null=True, blank=True)
    check_out = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default="PRESENT")
    late_minutes = models.PositiveIntegerField(default=0)
    worked_hours = models.DecimalField(max_digits=6, decimal_places=2, default=0)
    is_approved = models.BooleanField(default=False)
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="approved_attendances"
    )
    note = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        ordering = ["-date", "-created_at"]
        unique_together = [("shop", "employee", "date")]


class PayrollTransaction(TenantModel):
    TX_TYPE_CHOICES = [
        ("ADVANCE", "Avans"),
        ("BONUS", "Bonus / Mukofot"),
        ("FINE", "Jarima / Ushlanma"),
        ("SALARY_PAYMENT", "Oylik to'lovi"),
    ]

    employee = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="payroll_transactions")
    tx_type = models.CharField(max_length=20, choices=TX_TYPE_CHOICES)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    year = models.PositiveIntegerField()
    month = models.PositiveIntegerField()
    note = models.CharField(max_length=255, blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="created_payroll_txs"
    )

    class Meta:
        ordering = ["-created_at"]
