from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import exception_handler


class BusinessError(ValueError):
    """Foydalanuvchiga ko'rsatiladigan biznes-qoida xatosi (HTTP 400)."""


def api_exception_handler(exc, context):
    if isinstance(exc, BusinessError):
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return exception_handler(exc, context)
