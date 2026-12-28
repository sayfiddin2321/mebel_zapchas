from rest_framework import permissions

BLOCKED_MESSAGE = "Do'kon faol emas yoki foydalanuvchi do'konga biriktirilmagan."
EXPIRED_MESSAGE = "Obuna muddati tugagan. Ma'lumotlarni ko'rish mumkin, yangi amallar uchun obunani uzaytiring."


def user_can(user, perm_field: str) -> bool:
    return user.role in ("SUPER_ADMIN", "SHOP_OWNER") or bool(getattr(user, perm_field, False))


class IsSuperAdmin(permissions.BasePermission):
    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated and request.user.role == "SUPER_ADMIN")


class IsActiveShopMember(permissions.BasePermission):
    """Faol do'kon a'zosi. Obuna tugagan bo'lsa faqat o'qishga ruxsat beriladi."""

    message = BLOCKED_MESSAGE

    def has_permission(self, request, view):
        user = request.user
        if not user or not user.is_authenticated:
            return False
        if user.role == "SUPER_ADMIN":
            return True
        if not (user.shop_id and user.shop.is_active):
            return False
        if request.method not in permissions.SAFE_METHODS and user.shop.is_subscription_expired:
            self.message = EXPIRED_MESSAGE
            return False
        return True


class IsShopOwnerOrSuperAdmin(IsActiveShopMember):
    def has_permission(self, request, view):
        if not super().has_permission(request, view):
            return False
        self.message = "Faqat do'kon egasi ushbu amalni bajara oladi."
        return request.user.role in ("SUPER_ADMIN", "SHOP_OWNER")


def make_employee_permission(perm_field: str, restrict_read: bool = False):
    """restrict_read=True bo'lsa, ruxsatsiz xodim ma'lumotni ko'ra ham olmaydi."""

    class EmployeePermission(IsActiveShopMember):
        def has_permission(self, request, view):
            if not super().has_permission(request, view):
                return False
            self.message = "Sizda ushbu bo'lim uchun ruxsat mavjud emas."
            if request.method in permissions.SAFE_METHODS and not restrict_read:
                return True
            return user_can(request.user, perm_field)

    return EmployeePermission
