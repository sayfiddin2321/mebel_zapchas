from django.conf import settings
from django.db import models


class SyncOperationLog(models.Model):
    """
    Guarantees strict idempotency for offline mobile operations.
    Even if a phone loses connection right after pushing and retries the exact same batch,
    the server checks client_uuid and skips duplicate execution!
    """
    shop = models.ForeignKey("shops.Shop", on_delete=models.CASCADE, related_name="sync_logs")
    client_uuid = models.UUIDField(db_index=True)
    entity_type = models.CharField(max_length=40)
    server_id = models.CharField(max_length=64, blank=True, default="")
    device_id = models.CharField(max_length=128, blank=True, default="")
    status = models.CharField(max_length=20, default="APPLIED")
    error_message = models.TextField(blank=True, default="")
    processed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)
    processed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = [("shop", "client_uuid")]
        ordering = ["-processed_at"]
