"""Telegram Bot API bilan yengil va ishonchli aloqa moduli."""
from __future__ import annotations

import logging
import os
import sys
import threading

import requests

logger = logging.getLogger(__name__)


def _is_testing() -> bool:
    return "test" in sys.argv or bool(os.getenv("PYTEST_CURRENT_TEST"))


def get_effective_bot_token(cfg=None) -> str:
    if cfg is None:
        from apps.telegram_bot.models import TelegramBotSettings

        cfg = TelegramBotSettings.get_solo()
    token = (cfg.bot_token or "").strip()
    if token:
        return token
    return (os.getenv("TELEGRAM_BOT_TOKEN") or os.getenv("BACKUP_TELEGRAM_BOT_TOKEN") or "").strip()


def get_effective_admin_chats(cfg=None) -> list[str]:
    if cfg is None:
        from apps.telegram_bot.models import TelegramBotSettings

        cfg = TelegramBotSettings.get_solo()
    chats = cfg.parsed_admin_chats()
    if chats:
        return chats
    env_chat = (os.getenv("TELEGRAM_ADMIN_CHAT_ID") or os.getenv("BACKUP_TELEGRAM_CHAT_ID") or "").strip()
    return [c.strip() for c in env_chat.split(",") if c.strip()]


def tg_call(method: str, payload: dict | None = None, *, files=None, token: str | None = None, timeout: int = 15) -> dict:
    tok = (token or get_effective_bot_token()).strip()
    if not tok:
        raise RuntimeError("Telegram bot tokeni kiritilmagan.")
    url = f"https://api.telegram.org/bot{tok}/{method}"
    try:
        if files:
            res = requests.post(url, data=payload or {}, files=files, timeout=timeout)
        else:
            res = requests.post(url, json=payload or {}, timeout=timeout)
    except requests.RequestException as exc:
        # requests xatosi matnida bot tokenli manzil bor: log va chatga chiqib ketmasin
        raise RuntimeError(f"Telegram bilan aloqa yo'q ({type(exc).__name__})") from None
    try:
        data = res.json()
    except Exception:
        data = {"ok": False, "description": res.text[:200]}
    if not res.ok or not data.get("ok"):
        raise RuntimeError(f"Telegram API xatosi ({res.status_code}): {data.get('description', 'Noma`lum xato')}")
    return data.get("result")


def get_me(token: str | None = None) -> dict:
    return tg_call("getMe", token=token, timeout=10)


def send_message(
    chat_id: str | int,
    text: str,
    *,
    reply_markup: dict | None = None,
    parse_mode: str = "HTML",
    token: str | None = None,
) -> dict:
    # Telegram 4096 belgilik cheklovi — uzun xabarlarni bo'lib yuboramiz
    chunks = [text[i : i + 3900] for i in range(0, len(text), 3900)] or [""]
    last = None
    for idx, chunk in enumerate(chunks):
        payload: dict = {
            "chat_id": str(chat_id),
            "text": chunk,
            "parse_mode": parse_mode,
            "disable_web_page_preview": True,
        }
        if reply_markup and idx == len(chunks) - 1:
            payload["reply_markup"] = reply_markup
        last = tg_call("sendMessage", payload, token=token, timeout=12)
    return last


def send_document(
    chat_id: str | int,
    filename: str,
    content_bytes: bytes,
    *,
    caption: str = "",
    token: str | None = None,
) -> dict:
    return tg_call(
        "sendDocument",
        payload={"chat_id": str(chat_id), "caption": caption[:1000], "parse_mode": "HTML"},
        files={"document": (filename, content_bytes, "application/gzip")},
        token=token,
        timeout=45,
    )


def download_file(file_id: str, *, token: str | None = None) -> tuple[bytes, str]:
    tok = (token or get_effective_bot_token()).strip()
    info = tg_call("getFile", {"file_id": file_id}, token=tok, timeout=12)
    file_path = info.get("file_path") or ""
    if not file_path:
        raise RuntimeError("Telegram fayl manzili topilmadi")
    url = f"https://api.telegram.org/file/bot{tok}/{file_path}"
    try:
        res = requests.get(url, timeout=25)
        res.raise_for_status()
    except requests.RequestException as exc:
        raise RuntimeError(f"Telegramdan fayl yuklanmadi ({type(exc).__name__})") from None
    mime = "audio/ogg"
    if file_path.endswith(".mp3"):
        mime = "audio/mpeg"
    elif file_path.endswith((".m4a", ".mp4")):
        mime = "audio/mp4"
    elif file_path.endswith(".wav"):
        mime = "audio/wav"
    return res.content, mime


def send_async(chat_ids: list[str], text: str, *, reply_markup: dict | None = None) -> None:
    """POS tezligini sekinlashtirmasdan fonda Telegram xabari yuborish."""
    if not chat_ids or _is_testing():
        return
    try:
        from apps.telegram_bot.models import TelegramBotSettings

        cfg = TelegramBotSettings.get_solo()
        if not cfg.is_enabled:
            return
        tok = get_effective_bot_token(cfg)
        if not tok:
            return
    except Exception:
        return

    def _worker():
        for cid in chat_ids:
            try:
                send_message(cid, text, reply_markup=reply_markup, token=tok)
            except Exception as exc:
                logger.warning("Telegram send_async failed for chat %s: %s", cid, exc)

    threading.Thread(target=_worker, daemon=True).start()
