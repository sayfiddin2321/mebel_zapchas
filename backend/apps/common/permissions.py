from rest_framework import permissions


class IsSuperAdmin(permissions.BasePermission):
    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated and request.user.role == "SUPER_ADMIN")


class IsActiveShopMember(permissions.BasePermission):
    message = "Do'kon faol emas yoki foydalanuvchi do'konga biriktirilmagan."

    def has_permission(self, request, view):
        user = request.user
        if not user or not user.is_authenticated:
            return False
        if user.role == "SUPER_ADMIN":
            return True
        return bool(user.shop_id and user.shop and user.shop.is_active)


class IsShopOwnerOrSuperAdmin(permissions.BasePermission):
    message = "Faqat do'kon egasi ushbu amalni bajara oladi."

    def has_permission(self, request, view):
        user = request.user
        if not user or not user.is_authenticated:
            return False
        if user.role == "SUPER_ADMIN":
            return True
        return bool(user.role == "SHOP_OWNER" and user.shop_id and user.shop.is_active)


def make_employee_permission(perm_field: str):
    class EmployeePermission(permissions.BasePermission):
        message = "Sizda ushbu bo'lim uchun ruxsat mavjud emas."

        def has_permission(self, request, view):
            user = request.user
            if not user or not user.is_authenticated:
                return False
            if user.role in ("SUPER_ADMIN", "SHOP_OWNER"):
                return user.role == "SUPER_ADMIN" or (user.shop_id and user.shop.is_active)
            if not (user.shop_id and user.shop.is_active):
                return False
            if request.method in permissions.SAFE_METHODS:
                return True
            return bool(getattr(user, perm_field, False))

    return EmployeePermission
