"""SavdoPOS Telegram Bot buyruqlari, ovozli/matnli AI suhbat va rejali hisobotlar."""
from __future__ import annotations

import logging
from datetime import timedelta

from django.db.models import Q
from django.utils import timezone

from apps.accounts.models import User
from apps.ai_assistant.services import answer_report_question, use_ai_quota
from apps.inventory.models import Product
from apps.telegram_bot.client import (
    download_file,
    get_effective_admin_chats,
    get_effective_bot_token,
    send_document,
    send_message,
)
from apps.telegram_bot.models import ShopTelegramSettings, TelegramBotSettings
from apps.telegram_bot.reports import (
    build_admin_morning_summary,
    build_database_backup_bytes,
    build_shop_daily_report,
    build_shop_debtors_report,
    build_shop_low_stock_report,
    esc,
)

logger = logging.getLogger(__name__)

SHOP_KEYBOARD = {
    "keyboard": [
        [{"text": "📊 Bugungi hisobot"}, {"text": "📦 Kam qolganlar"}],
        [{"text": "💳 Qarzdorlar"}, {"text": "🤖 AI yordamchi"}],
    ],
    "resize_keyboard": True,
}

ADMIN_KEYBOARD = {
    "keyboard": [
        [{"text": "🏢 Biznes xulosa"}, {"text": "💾 Baza zaxirasi"}],
    ],
    "resize_keyboard": True,
}


def _find_shop_by_chat(chat_id: str) -> ShopTelegramSettings | None:
    cid = str(chat_id).strip()
    if not cid:
        return None
    for row in ShopTelegramSettings.objects.select_related("shop").filter(Q(chat_id__contains=cid), is_enabled=True, shop__is_active=True):
        if cid in row.parsed_chat_ids():
            return row
    return None


def _is_admin_chat(chat_id: str, cfg: TelegramBotSettings | None = None) -> bool:
    return str(chat_id).strip() in get_effective_admin_chats(cfg)


def _reply(chat_id: str, text: str, reply_markup: dict | None = None, token: str | None = None) -> str:
    send_message(chat_id, text, reply_markup=reply_markup, token=token)
    return text


def _broadcast(chats: list[str], send) -> bool:
    """
    Har bir chatga alohida yuboradi. Bittasi botni bloklagan bo'lsa qolganlari olaveradi va
    "yuborildi" belgisi qo'yiladi, aks holda hisobot har daqiqada qayta-qayta kelardi.
    """
    sent = 0
    for cid in chats:
        try:
            send(cid)
            sent += 1
        except Exception as exc:
            logger.warning("Telegram chat %s ga yuborilmadi: %s", cid, exc)
    return sent > 0


def handle_update(update: dict, *, token: str | None = None) -> str | None:
    """Bitta Telegram update obyektini qayta ishlaydi (Webhook va Long-Polling uchun yagona mantiq)."""
    msg = update.get("message") or update.get("edited_message")
    if not msg:
        return None

    chat = msg.get("chat") or {}
    chat_id = str(chat.get("id") or "").strip()
    if not chat_id:
        return None

    text = (msg.get("text") or "").strip()
    voice = msg.get("voice") or msg.get("audio")
    cfg = TelegramBotSettings.get_solo()
    tok = token or get_effective_bot_token(cfg)

    # 1) /start deep-link orqali 1 bosishda ulash (shop_<token> yoki admin_<secret>)
    if text.startswith("/start"):
        parts = text.split(maxsplit=1)
        payload = parts[1].strip() if len(parts) > 1 else ""
        if payload.startswith("shop_"):
            link_tok = payload[5:]
            shop_cfg = ShopTelegramSettings.objects.select_related("shop").filter(link_token=link_tok).first()
            if not shop_cfg:
                return _reply(chat_id, "❌ Ulash havolasi eskirgan yoki noto'g'ri. Do'kon sozlamalaridan yangi havolani oching.", token=tok)
            existing = shop_cfg.parsed_chat_ids()
            if chat_id not in existing:
                existing.append(chat_id)
                shop_cfg.chat_id = ", ".join(existing)
                shop_cfg.is_enabled = True
                shop_cfg.save(update_fields=["chat_id", "is_enabled", "updated_at"])
            return _reply(
                chat_id,
                f"✅ <b>{esc(shop_cfg.shop.name)}</b> do'koni Telegramga muvaffaqiyatli ulandi!\n\n"
                f"Endi sizga:\n"
                f"• Har kecha soat <b>{shop_cfg.daily_report_hour:02d}:00</b> da kunlik hisobot\n"
                f"• Vozvrat, katta chegirma va kassadan pul chiqishi haqida <b>darhol signal</b>\n"
                f"• Tugab qolayotgan tovarlar haqida ogohlantirish kelib turadi.\n\n"
                f"🎤 Istalgan payt matn yoki ovoz yuborib AI dan so'rang: <i>«Bugun qancha foyda bo'ldi?»</i>",
                reply_markup=SHOP_KEYBOARD,
                token=tok,
            )

        if payload.startswith("admin_"):
            secret = payload[6:]
            if secret != cfg.admin_link_secret:
                return _reply(chat_id, "❌ Super Admin havolasi noto'g'ri.", token=tok)
            admins = cfg.parsed_admin_chats()
            if chat_id not in admins:
                admins.append(chat_id)
                cfg.admin_chat_ids = ", ".join(admins)
                cfg.save(update_fields=["admin_chat_ids", "updated_at"])
            return _reply(
                chat_id,
                "✅ <b>SavdoPOS Super Admin Boshqaruv Boti ulandi!</b>\n\n"
                f"Har kuni soat <b>{cfg.admin_morning_hour:02d}:00</b> da obunasi tugayotgan do'konlar, to'lovlar, AI holati va baza zaxirasi kelib turadi.",
                reply_markup=ADMIN_KEYBOARD,
                token=tok,
            )

        # Oddiy /start
        if _is_admin_chat(chat_id, cfg):
            return _reply(chat_id, "👋 SavdoPOS Super Admin boti tayyor!", reply_markup=ADMIN_KEYBOARD, token=tok)
        linked = _find_shop_by_chat(chat_id)
        if linked:
            return _reply(
                chat_id,
                f"👋 <b>{esc(linked.shop.name)}</b> — Cho'ntak Nazoratchi tayyor! Tugmalardan tanlang yoki AI ga savol yuboring.",
                reply_markup=SHOP_KEYBOARD,
                token=tok,
            )
        return _reply(
            chat_id,
            f"👋 <b>SavdoPOS Bot</b>ga xush kelibsiz!\n\n"
            f"Do'koningizni ulash uchun SavdoPOS ilovasida <b>Sozlamalar → Telegram Nazoratchi</b> bo'limidagi ulash tugmasini bosing.\n"
            f"Sizning Chat ID: <code>{chat_id}</code>",
            token=tok,
        )

    # 2) Super Admin buyruqlari
    is_admin = _is_admin_chat(chat_id, cfg)
    if is_admin and text in ("/admin", "🏢 Biznes xulosa", "/xulosa"):
        return _reply(chat_id, build_admin_morning_summary(), reply_markup=ADMIN_KEYBOARD, token=tok)

    if is_admin and text in ("/backup", "💾 Baza zaxirasi"):
        _reply(chat_id, "⏳ Baza zaxirasi tayyorlanmoqda...", reply_markup=ADMIN_KEYBOARD, token=tok)
        try:
            fname, raw = build_database_backup_bytes()
            send_document(
                chat_id,
                fname,
                raw,
                caption=f"💾 <b>SavdoPOS Baza Zaxirasi</b> ({timezone.localdate().strftime('%d.%m.%Y')})",
                token=tok,
            )
            return fname
        except Exception as exc:
            return _reply(chat_id, f"❌ Zaxira olishda xatolik: {esc(exc)}", reply_markup=ADMIN_KEYBOARD, token=tok)

    # 3) Do'kon egasi buyruqlari va AI suhbat
    shop_cfg = _find_shop_by_chat(chat_id)
    if not shop_cfg:
        if is_admin:
            return _reply(chat_id, build_admin_morning_summary(), reply_markup=ADMIN_KEYBOARD, token=tok)
        return _reply(
            chat_id,
            f"ℹ️ Bu Telegram hali hech qaysi do'konga ulanmagan.\n"
            f"SavdoPOS ilovasida <b>Sozlamalar → Telegram Nazoratchi</b> orqali ulang (Chat ID: <code>{chat_id}</code>).",
            token=tok,
        )

    shop = shop_cfg.shop
    if text in ("/bugun", "📊 Bugungi hisobot"):
        return _reply(chat_id, build_shop_daily_report(shop), reply_markup=SHOP_KEYBOARD, token=tok)
    if text in ("/kam", "📦 Kam qolganlar"):
        return _reply(chat_id, build_shop_low_stock_report(shop), reply_markup=SHOP_KEYBOARD, token=tok)
    if text in ("/qarz", "💳 Qarzdorlar"):
        return _reply(chat_id, build_shop_debtors_report(shop), reply_markup=SHOP_KEYBOARD, token=tok)
    if text in ("/ai", "🤖 AI yordamchi"):
        return _reply(
            chat_id,
            "🤖 <b>Telegramda AI Hisobot Suhbat</b>\n\n"
            "Menga oddiy <b>matn</b> yoki <b>ovozli xabar (golos)</b> yuboring, masalan:\n"
            "• <i>Bugun qancha foyda bo'ldi, kim qarz to'ladi?</i>\n"
            "• <i>Shu hafta eng ko'p qaysi tovar sotildi?</i>\n"
            "• <i>Kassada qancha pul bor va qancha xarajat qilindi?</i>",
            reply_markup=SHOP_KEYBOARD,
            token=tok,
        )

    # 4) Matn yoki Ovozli xabar -> AI Report Q&A
    if not shop_cfg.allow_ai_chat or not shop.ai_enabled:
        return _reply(chat_id, "ℹ️ Bu do'kon uchun Telegram AI suhbati o'chirilgan.", reply_markup=SHOP_KEYBOARD, token=tok)

    owner = User.objects.filter(shop=shop, role="SHOP_OWNER", is_active=True).first() or User.objects.filter(shop=shop, is_active=True).first()
    if not owner:
        return _reply(chat_id, "❌ Do'kon egasi topilmadi.", reply_markup=SHOP_KEYBOARD, token=tok)

    if not text and not (voice and voice.get("file_id")):
        return None
    if not use_ai_quota(shop):
        return _reply(chat_id, "ℹ️ Bugungi AI so'rovlari tugadi. Tugmalardagi hisobotlar ishlayveradi.", reply_markup=SHOP_KEYBOARD, token=tok)

    audio_bytes = None
    audio_mime = "audio/ogg"
    if voice and voice.get("file_id"):
        try:
            audio_bytes, audio_mime = download_file(voice["file_id"], token=tok)
        except Exception as exc:
            return _reply(chat_id, f"❌ Ovozni yuklab bo'lmadi: {esc(exc)}", reply_markup=SHOP_KEYBOARD, token=tok)

    try:
        res = answer_report_question(
            shop,
            owner,
            question=text,
            audio_bytes=audio_bytes,
            audio_mime=audio_mime,
        )
        ans = res.get("answer") or "Javob topilmadi."
        q_echo = res.get("question") or text
        highlights = res.get("highlights") or []
        parts = []
        if audio_bytes and q_echo:
            parts.append(f"🎤 <i>{esc(q_echo)}</i>\n")
        parts.append(f"🤖 {esc(ans)}")
        if highlights:
            parts.append("\n" + "\n".join(f"• {esc(h)}" for h in highlights[:5]))
        return _reply(chat_id, "\n".join(parts), reply_markup=SHOP_KEYBOARD, token=tok)
    except Exception as exc:
        logger.warning("Telegram AI answer failed: %s", exc)
        return _reply(chat_id, f"⚠️ AI javob bera olmadi: {esc(exc)}", reply_markup=SHOP_KEYBOARD, token=tok)


def run_scheduled_tasks(*, force_shop_reports: bool = False, force_admin: bool = False) -> dict:
    """Har daqiqa chaqiriladi: kechki do'kon hisobotlari, 3-kunlik muddat signali va Super Admin ertalabki xulosa + backup."""
    cfg = TelegramBotSettings.get_solo()
    tok = get_effective_bot_token(cfg)
    if not cfg.is_enabled or not tok:
        return {"skipped": True, "reason": "Bot o'chirilgan yoki token yo'q"}

    now_local = timezone.localtime(timezone.now())
    today = now_local.date()
    hour = now_local.hour
    stats = {"shop_reports_sent": 0, "expiry_alerts_sent": 0, "admin_summary_sent": 0, "backup_sent": 0}

    # 1) Do'konlarning kechki hisoboti (har do'kon o'z soatida, default 22:00)
    for sc in ShopTelegramSettings.objects.select_related("shop").filter(is_enabled=True, shop__is_active=True):
        chats = sc.parsed_chat_ids()
        if not chats:
            continue
        if sc.daily_report_enabled and (force_shop_reports or (hour >= sc.daily_report_hour and sc.last_daily_report_date != today)):
            try:
                report_text = build_shop_daily_report(sc.shop, today)
                if _broadcast(chats, lambda cid: send_message(cid, report_text, reply_markup=SHOP_KEYBOARD, token=tok)):
                    sc.last_daily_report_date = today
                    sc.save(update_fields=["last_daily_report_date"])
                    stats["shop_reports_sent"] += 1
            except Exception as exc:
                logger.warning("Scheduled shop report failed for %s: %s", sc.shop_id, exc)

        # 2) Yaroqlilik muddati 3 kunda tugaydigan mahsulotlar (ertalab 09:00 dan keyin 1 marta)
        if sc.alert_low_stock and hour >= 9 and sc.last_expiry_alert_date != today:
            exp_limit = today + timedelta(days=3)
            exp_qs = Product.objects.filter(
                shop=sc.shop,
                is_deleted=False,
                stock_qty__gt=0,
                expiry_date__isnull=False,
                expiry_date__lte=exp_limit,
            ).select_related("base_unit").order_by("expiry_date")[:15]
            exp_list = list(exp_qs)
            if exp_list:
                try:
                    lines = [f"⏳ <b>{esc(sc.shop.name)} — Yaroqlilik muddati ogohlantirishi!</b>\n"]
                    for idx, p in enumerate(exp_list, 1):
                        unit = p.base_unit.short_name if p.base_unit else ""
                        tag = "🔴 MUDDATI O'TGAN" if p.expiry_date < today else p.expiry_date.strftime("%d.%m.%Y")
                        lines.append(f"{idx}. <b>{esc(p.name)}</b> — {p.stock_qty:g} {esc(unit)} ({tag})")
                    text = "\n".join(lines)
                    if _broadcast(chats, lambda cid: send_message(cid, text, reply_markup=SHOP_KEYBOARD, token=tok)):
                        sc.last_expiry_alert_date = today
                        sc.save(update_fields=["last_expiry_alert_date"])
                        stats["expiry_alerts_sent"] += 1
                except Exception as exc:
                    logger.warning("Expiry alert failed for %s: %s", sc.shop_id, exc)

    # 3) Super Admin ertalabki xulosa + kunlik backup
    admin_chats = get_effective_admin_chats(cfg)
    if admin_chats and (force_admin or (hour >= cfg.admin_morning_hour and cfg.last_admin_summary_date != today)):
        try:
            summary_text = build_admin_morning_summary()
            if _broadcast(admin_chats, lambda cid: send_message(cid, summary_text, reply_markup=ADMIN_KEYBOARD, token=tok)):
                cfg.last_admin_summary_date = today
                cfg.save(update_fields=["last_admin_summary_date"])
                stats["admin_summary_sent"] += 1
        except Exception as exc:
            logger.warning("Admin morning summary failed: %s", exc)

    if admin_chats and cfg.send_daily_backup and (force_admin or (hour >= cfg.admin_morning_hour and cfg.last_backup_date != today)):
        try:
            fname, raw = build_database_backup_bytes()
            caption = f"💾 <b>SavdoPOS Kunlik Avtomatik Zaxira</b> ({today.strftime('%d.%m.%Y')})"
            if _broadcast(admin_chats, lambda cid: send_document(cid, fname, raw, caption=caption, token=tok)):
                cfg.last_backup_date = today
                cfg.save(update_fields=["last_backup_date"])
                stats["backup_sent"] += 1
        except Exception as exc:
            logger.warning("Admin daily backup failed: %s", exc)

    return stats
