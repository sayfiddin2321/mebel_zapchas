"""
SavdoPOS Telegram Bot fon xizmati (Long-Polling + Rejali hisobotlar + Kunlik backup).
Ishga tushirish: python manage.py run_telegram_bot
"""
import logging
import time

from django.core.management.base import BaseCommand
from django.db import close_old_connections

from apps.telegram_bot.client import get_effective_bot_token, get_me, tg_call
from apps.telegram_bot.handlers import handle_update, run_scheduled_tasks
from apps.telegram_bot.models import TelegramBotSettings

logger = logging.getLogger(__name__)


class Command(BaseCommand):
    help = "SavdoPOS Telegram botini (Do'kon Nazoratchi + Super Admin + Rejali hisobotlar) ishga tushiradi."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true", help="Faqat 1 marta rejali hisobotlarni tekshirib chiqish")

    def handle(self, *args, **options):
        if options.get("once"):
            stats = run_scheduled_tasks()
            self.stdout.write(self.style.SUCCESS(f"Rejali tekshiruv tugadi: {stats}"))
            return

        self.stdout.write(self.style.SUCCESS("SavdoPOS Telegram Bot ishga tushdi..."))
        last_sched = 0.0

        while True:
            try:
                close_old_connections()
                cfg = TelegramBotSettings.get_solo()
                tok = get_effective_bot_token(cfg)
                if not cfg.is_enabled or not tok:
                    time.sleep(10)
                    continue

                if not cfg.bot_username:
                    try:
                        me = get_me(tok)
                        uname = (me.get("username") or "").lstrip("@")
                        if uname:
                            cfg.bot_username = uname
                            cfg.save(update_fields=["bot_username"])
                    except Exception:
                        pass

                # Har 60 soniyada kechki do'kon hisobotlari + ertalabki Super Admin xulosa va backup
                now = time.monotonic()
                if now - last_sched >= 60:
                    last_sched = now
                    try:
                        run_scheduled_tasks()
                    except Exception as exc:
                        logger.warning("Scheduled tasks error: %s", exc)

                updates = tg_call(
                    "getUpdates",
                    {"offset": cfg.last_update_id + 1, "timeout": 20, "allowed_updates": ["message"]},
                    token=tok,
                    timeout=28,
                )
                for upd in updates or []:
                    uid = int(upd.get("update_id") or 0)
                    if uid > cfg.last_update_id:
                        cfg.last_update_id = uid
                        cfg.save(update_fields=["last_update_id"])
                    try:
                        handle_update(upd, token=tok)
                    except Exception as exc:
                        logger.warning("Telegram update %s error: %s", uid, exc)
            except KeyboardInterrupt:
                self.stdout.write("Telegram bot to'xtatildi.")
                break
            except Exception as exc:
                logger.warning("Telegram bot loop error: %s", exc)
                time.sleep(5)
