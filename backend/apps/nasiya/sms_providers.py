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
        logger.info("[MOCK SMS] To=%s | From=%s | Msg=%s | ID=%s", phone, sender_name or "SavdoPOS", message, msg_id)
        return msg_id


class EskizSMSProvider(BaseSMSProvider):
    """Official Eskiz.uz SMS API provider for Uzbekistan (+998)."""
    name = "eskiz"
    _token_cache = None

    def _get_token(self) -> str:
        if EskizSMSProvider._token_cache:
            return EskizSMSProvider._token_cache
        if not settings.ESKIZ_EMAIL or not settings.ESKIZ_PASSWORD:
            raise SMSDeliveryError("ESKIZ_EMAIL va ESKIZ_PASSWORD deploy/.env faylida kiritilmagan.")
        resp = requests.post(
            "https://notify.eskiz.uz/api/auth/login",
            data={"email": settings.ESKIZ_EMAIL, "password": settings.ESKIZ_PASSWORD},
            timeout=15,
        )
        if resp.status_code != 200:
            raise SMSDeliveryError(f"Eskiz login xatosi: {resp.status_code} {resp.text}")
        token = resp.json().get("data", {}).get("token")
        if not token:
            raise SMSDeliveryError("Eskiz javobida token topilmadi.")
        EskizSMSProvider._token_cache = token
        return token

    def get_balance(self) -> dict:
        token = self._get_token()
        resp = requests.get(
            "https://notify.eskiz.uz/api/user/get-limit",
            headers={"Authorization": f"Bearer {token}"},
            timeout=15,
        )
        if resp.status_code == 401:
            EskizSMSProvider._token_cache = None
            token = self._get_token()
            resp = requests.get(
                "https://notify.eskiz.uz/api/user/get-limit",
                headers={"Authorization": f"Bearer {token}"},
                timeout=15,
            )
        if resp.status_code != 200:
            raise SMSDeliveryError(f"Eskiz balans tekshirish xatosi: {resp.status_code} {resp.text}")
        return resp.json()

    def send(self, phone: str, message: str, sender_name: str = "") -> str:
        clean_phone = "".join(ch for ch in phone if ch.isdigit())
        if len(clean_phone) == 9:
            clean_phone = "998" + clean_phone
        token = self._get_token()
        payload = {
            "mobile_phone": clean_phone,
            "message": message,
            "from": (sender_name or settings.ESKIZ_FROM or "4546").strip(),
        }
        resp = requests.post(
            "https://notify.eskiz.uz/api/message/sms/send",
            headers={"Authorization": f"Bearer {token}"},
            data=payload,
            timeout=15,
        )
        if resp.status_code == 401:
            EskizSMSProvider._token_cache = None
            token = self._get_token()
            resp = requests.post(
                "https://notify.eskiz.uz/api/message/sms/send",
                headers={"Authorization": f"Bearer {token}"},
                data=payload,
                timeout=15,
            )
        if resp.status_code not in (200, 201):
            raise SMSDeliveryError(f"Eskiz yuborish xatosi: {resp.status_code} {resp.text}")
        body = resp.json()
        if str(body.get("status", "")).lower() == "error":
            raise SMSDeliveryError(f"Eskiz xatosi: {body.get('message') or body}")
        return str(body.get("id", ""))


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
