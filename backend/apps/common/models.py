import uuid
from django.db import connection, models, transaction
from django.db.models import F


def lock_shop(shop_id) -> None:
    """
    Tranzaksiya boshida chaqiriladi: bir do'konning pul va qoldiq amallari navbat bilan bajariladi.
    Aks holda ikki kassir bir vaqtda sotganda biri tovarni, ikkinchisi do'konni qulflab, bir-birini kutib qoladi.
    """
    from apps.shops.models import Shop

    if not connection.features.has_select_for_update:
        # SQLite: birinchi yozuv bazani band qiladi, qolganlar navbat kutadi
        Shop.objects.filter(pk=shop_id).update(sync_version=F("sync_version"))
        return
    Shop.objects.select_for_update(no_key=True).filter(pk=shop_id).values_list("pk", flat=True).first()


class SyncableModel(models.Model):
    client_uuid = models.UUIDField(default=uuid.uuid4, unique=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    is_deleted = models.BooleanField(default=False, db_index=True)
    sync_version = models.BigIntegerField(default=0, db_index=True)

    class Meta:
        abstract = True


class TenantModel(SyncableModel):
    shop = models.ForeignKey(
        "shops.Shop",
        on_delete=models.CASCADE,
        related_name="%(app_label)s_%(class)s_set",
        db_index=True,
    )

    class Meta:
        abstract = True

    def save(self, *args, **kwargs):
        if kwargs.get("update_fields") is not None:
            kwargs["update_fields"] = {*kwargs["update_fields"], "sync_version", "updated_at"}
        if self.shop_id:
            from apps.shops.models import Shop

            with transaction.atomic():
                Shop.objects.filter(pk=self.shop_id).update(sync_version=F("sync_version") + 1)
                new_ver = Shop.objects.filter(pk=self.shop_id).values_list("sync_version", flat=True).first() or 1
                self.sync_version = new_ver
                super().save(*args, **kwargs)
        else:
            super().save(*args, **kwargs)
