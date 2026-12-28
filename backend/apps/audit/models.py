from django.conf import settings
from django.db import models


class AuditLog(models.Model):
    ACTION_CHOICES = [
        ("CREATE", "Yaratildi"),
        ("UPDATE", "Yangilandi"),
        ("DELETE", "O'chirildi"),
        ("LOGIN", "Kirish"),
        ("SYNC", "Sinxronlash"),
        ("SMS", "SMS"),
        ("BACKUP", "Zaxira nusxa"),
    ]

    shop = models.ForeignKey(
        "shops.Shop",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="audit_logs",
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="audit_logs",
    )
    action = models.CharField(max_length=20, choices=ACTION_CHOICES)
    entity_type = models.CharField(max_length=64)
    entity_id = models.CharField(max_length=64, blank=True, default="")
    summary = models.CharField(max_length=255)
    metadata = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"[{self.action}] {self.entity_type} - {self.summary}"


def log_audit(*, shop=None, user=None, action: str, entity_type: str, entity_id="", summary: str, metadata=None):
    return AuditLog.objects.create(
        shop=shop,
        user=user,
        action=action,
        entity_type=entity_type,
        entity_id=str(entity_id),
        summary=summary[:255],
        metadata=metadata or {},
    )
