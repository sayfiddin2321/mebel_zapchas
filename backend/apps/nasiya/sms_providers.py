import logging
import uuid
import requests
from django.conf import settings

logger = logging.getLogger(__name__)


class SMSDeliveryError(Exception):
    pass


class BaseSMSProvider:
    name = "base"

    def send(self, phone: str, message: str, sender_name: str = "") -> str:
        raise NotImplementedError


class MockSMSProvider(BaseSMSProvider):
    name = "mock"

    def send(self, phone: str, message: str, sender_name: str = "") -> str:
        msg_id = f"mock-{uuid.uuid4().hex[:12]}"
        logger.info("[MOCK SMS] To=%s | From=%s | Msg=%s | ID=%s", phone, sender_name or "MebelPOS", message, msg_id)
        return msg_id


class EskizSMSProvider(BaseSMSProvider):
    """Official Eskiz.uz SMS API provider for Uzbekistan (+998)."""
    name = "eskiz"
    _token_cache = None

    def _get_token(self) -> str:
        if EskizSMSProvider._token_cache:
            return EskizSMSProvider._token_cache
        resp = requests.post(
            "https://notify.eskiz.uz/api/auth/login",
            data={"email": settings.ESKIZ_EMAIL, "password": settings.ESKIZ_PASSWORD},
            timeout=15,
        )
        if resp.status_code != 200:
            raise SMSDeliveryError(f"Eskiz auth failed: {resp.status_code} {resp.text}")
        token = resp.json().get("data", {}).get("token")
        if not token:
            raise SMSDeliveryError("Eskiz auth response missing token")
        EskizSMSProvider._token_cache = token
        return token

    def send(self, phone: str, message: str, sender_name: str = "") -> str:
        clean_phone = "".join(ch for ch in phone if ch.isdigit())
        token = self._get_token()
        resp = requests.post(
            "https://notify.eskiz.uz/api/message/sms/send",
            headers={"Authorization": f"Bearer {token}"},
            data={
                "mobile_phone": clean_phone,
                "message": message,
                "from": sender_name or settings.ESKIZ_FROM or "4546",
            },
            timeout=15,
        )
        if resp.status_code == 401:
            EskizSMSProvider._token_cache = None
            token = self._get_token()
            resp = requests.post(
                "https://notify.eskiz.uz/api/message/sms/send",
                headers={"Authorization": f"Bearer {token}"},
                data={
                    "mobile_phone": clean_phone,
                    "message": message,
                    "from": sender_name or settings.ESKIZ_FROM or "4546",
                },
                timeout=15,
            )
        if resp.status_code not in (200, 201):
            raise SMSDeliveryError(f"Eskiz send failed: {resp.status_code} {resp.text}")
        return str(resp.json().get("id", ""))


class PlayMobileSMSProvider(BaseSMSProvider):
    """PlayMobile SMS API provider for Uzbekistan."""
    name = "playmobile"

    def send(self, phone: str, message: str, sender_name: str = "") -> str:
        clean_phone = "".join(ch for ch in phone if ch.isdigit())
        msg_id = uuid.uuid4().hex[:16]
        payload = {
            "messages": [
                {
                    "recipient": clean_phone,
                    "message-id": msg_id,
                    "sms": {
                        "originator": sender_name or settings.PLAYMOBILE_ORIGINATOR or "3700",
                        "content": {"text": message},
                    },
                }
            ]
        }
        resp = requests.post(
            "https://send.smsxabar.uz/broker-api/send",
            auth=(settings.PLAYMOBILE_USERNAME, settings.PLAYMOBILE_PASSWORD),
            json=payload,
            timeout=15,
        )
        if resp.status_code not in (200, 201, 202):
            raise SMSDeliveryError(f"PlayMobile send failed: {resp.status_code} {resp.text}")
        return msg_id


def get_sms_provider() -> BaseSMSProvider:
    provider = getattr(settings, "SMS_PROVIDER", "mock").lower()
    if provider == "eskiz":
        return EskizSMSProvider()
    if provider == "playmobile":
        return PlayMobileSMSProvider()
    return MockSMSProvider()
