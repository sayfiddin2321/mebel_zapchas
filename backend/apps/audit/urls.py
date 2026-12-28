from django.urls import path
from rest_framework import generics, serializers
from apps.audit.models import AuditLog
from apps.common.permissions import IsShopOwnerOrSuperAdmin


class AuditLogSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source="user.full_name", read_only=True, default="Tizim")
    shop_name = serializers.CharField(source="shop.name", read_only=True, default="")

    class Meta:
        model = AuditLog
        fields = [
            "id",
            "shop",
            "shop_name",
            "user",
            "user_name",
            "action",
            "entity_type",
            "entity_id",
            "summary",
            "metadata",
            "created_at",
        ]


class AuditLogListView(generics.ListAPIView):
    serializer_class = AuditLogSerializer
    permission_classes = [IsShopOwnerOrSuperAdmin]
    filterset_fields = ["action", "entity_type"]
    search_fields = ["summary", "entity_type"]

    def get_queryset(self):
        user = self.request.user
        if user.role == "SUPER_ADMIN":
            qs = AuditLog.objects.select_related("user", "shop").all()
            shop_id = self.request.query_params.get("shop_id")
            return qs.filter(shop_id=shop_id) if shop_id else qs
        return AuditLog.objects.select_related("user", "shop").filter(shop_id=user.shop_id)


urlpatterns = [
    path("", AuditLogListView.as_view(), name="audit-list"),
]
