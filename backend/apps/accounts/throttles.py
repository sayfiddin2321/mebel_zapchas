from rest_framework.throttling import SimpleRateThrottle


class LoginPhoneThrottle(SimpleRateThrottle):
    """Bitta raqamga parol tanlashni cheklaydi."""

    scope = "login_phone"

    def get_cache_key(self, request, view):
        digits = "".join(ch for ch in str(request.data.get("phone") or "") if ch.isdigit())[-9:]
        return self.cache_format % {"scope": self.scope, "ident": digits or self.get_ident(request)}


class LoginIPThrottle(SimpleRateThrottle):
    scope = "login_ip"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}
