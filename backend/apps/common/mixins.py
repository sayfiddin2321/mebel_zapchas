from rest_framework import viewsets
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

    def perform_create(self, serializer):
        user = self.request.user
        if user.role == "SUPER_ADMIN" and "shop" in serializer.validated_data:
            serializer.save()
        else:
            serializer.save(shop=user.shop)

    def perform_destroy(self, instance):
        # Soft-delete so offline mobile devices learn about deletion during sync pull
        instance.is_deleted = True
        instance.save()
