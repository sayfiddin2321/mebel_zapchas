from django.db import IntegrityError, models, transaction
from rest_framework import serializers, viewsets

from apps.audit.models import log_audit
from apps.common.permissions import IsActiveShopMember


class TenantModelViewSet(viewsets.ModelViewSet):
    permission_classes = [IsActiveShopMember]

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        if user.role == "SUPER_ADMIN":
            shop_id = self.request.query_params.get("shop_id")
            if shop_id:
                return qs.filter(shop_id=shop_id, is_deleted=False)
            return qs.filter(is_deleted=False)
        return qs.filter(shop_id=user.shop_id, is_deleted=False)

    def _check_tenant(self, data, shop_id):
        """Boshqa do'kon obyektiga (kategoriya, mijoz, xodim...) bog'lashni taqiqlaydi."""
        for field, value in data.items():
            if isinstance(value, models.Model) and getattr(value, "shop_id", shop_id) != shop_id:
                raise serializers.ValidationError({field: "Obyekt topilmadi."})

    def perform_create(self, serializer):
        shop = self.request.user.shop
        if not shop:
            raise serializers.ValidationError({"detail": "Foydalanuvchi do'konga biriktirilmagan."})
        self._check_tenant(serializer.validated_data, shop.id)
        try:
            with transaction.atomic():
                serializer.save(shop=shop)
        except IntegrityError:
            raise serializers.ValidationError({"detail": "Bunday yozuv allaqachon mavjud."})

    def perform_update(self, serializer):
        self._check_tenant(serializer.validated_data, serializer.instance.shop_id)
        serializer.save()

    def perform_destroy(self, instance):
        # Soft-delete so offline mobile devices learn about deletion during sync pull
        instance.is_deleted = True
        instance.save()
        log_audit(
            shop=instance.shop,
            user=self.request.user,
            action="DELETE",
            entity_type=instance.__class__.__name__,
            entity_id=instance.pk,
            summary=f"O'chirildi: {instance}",
        )
