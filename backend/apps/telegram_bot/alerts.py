"""Real-vaqt xodim nazorati (o'g'irlik/xatoga qarshi) va Super Admin Telegram signallari."""
from __future__ import annotations

import logging
from decimal import Decimal

from django.core.cache import cache
from django.utils import timezone

from apps.telegram_bot.client import get_effective_admin_chats, send_async
from apps.telegram_bot.models import ShopTelegramSettings
from apps.telegram_bot.reports import esc, fmt_uzs

logger = logging.getLogger(__name__)


def _shop_chats(shop, flag: str) -> tuple[ShopTelegramSettings | None, list[str]]:
    if not shop:
        return None, []
    try:
        cfg = ShopTelegramSettings.objects.filter(shop=shop, is_enabled=True).first()
        if not cfg or not getattr(cfg, flag, False):
            return None, []
        chats = cfg.parsed_chat_ids()
        return cfg, chats
    except Exception:
        return None, []


def notify_sale_alerts(sale) -> None:
    """Katta chegirma va mahsulot minimal qoldiqdan tushganda darhol do'kon egasiga xabar."""
    try:
        shop = sale.shop
        cfg = ShopTelegramSettings.objects.filter(shop=shop, is_enabled=True).first()
        if not cfg:
            return
        chats = cfg.parsed_chat_ids()
        if not chats:
            return

        # 1) Katta chegirma nazorati
        if cfg.alert_discounts and sale.discount_amount and sale.discount_amount > 0:
            gross = sale.total_amount or Decimal("1")
            pct = float((sale.discount_amount / gross) * 100) if gross > 0 else 0.0
            if pct >= float(cfg.discount_threshold_pct or 5) or sale.discount_amount >= Decimal("50000"):
                seller = sale.sold_by.full_name if sale.sold_by else "Xodim"
                net = (sale.total_amount or Decimal("0")) - (sale.discount_amount or Decimal("0"))
                msg = (
                    f"⚠️ <b>Katta chegirma berildi!</b>\n"
                    f"🏪 Do'kon: <b>{esc(shop.name)}</b>\n"
                    f"👤 Sotuvchi: <b>{esc(seller)}</b>\n"
                    f"🧾 Chek: <code>#{sale.id}</code>\n"
                    f"🏷 Chegirma: <b>{fmt_uzs(sale.discount_amount)}</b> ({pct:.1f}%)\n"
                    f"💵 Yakuniy summa: <b>{fmt_uzs(net)}</b>"
                )
                send_async(chats, msg)

        # 2) Tugab qolayotgan tovarlar (kuniga 1 marta har bir tovar uchun — spam bo'lmaydi)
        if cfg.alert_low_stock:
            today = timezone.localdate().isoformat()
            low_lines = []
            for item in sale.items.select_related("product__base_unit"):
                prod = item.product
                if prod and prod.stock_qty <= prod.min_stock:
                    ckey = f"tg-low:{shop.id}:{prod.id}:{today}"
                    if cache.add(ckey, 1, 24 * 3600):
                        unit = prod.base_unit.short_name if prod.base_unit else ""
                        low_lines.append(f"  • <b>{esc(prod.name)}</b>: {prod.stock_qty:g} {esc(unit)} (min: {prod.min_stock:g})")
            if low_lines:
                msg = (
                    f"📉 <b>Tovar tugab qolyapti!</b>\n"
                    f"🏪 Do'kon: <b>{esc(shop.name)}</b>\n\n"
                    + "\n".join(low_lines)
                )
                send_async(chats, msg)
    except Exception:
        logger.debug("notify_sale_alerts skipped", exc_info=True)


def notify_return_alert(sale_return) -> None:
    """Chek qaytarilganda (vozvrat) darhol do'kon egasiga ogohlantirish."""
    try:
        _, chats = _shop_chats(sale_return.shop, "alert_returns")
        if not chats:
            return
        actor = sale_return.created_by.full_name if sale_return.created_by else "Xodim"
        items_text = "\n".join(
            f"  • {esc(i.sale_item.product.name)} × {i.quantity:g}"
            for i in sale_return.items.select_related("sale_item__product")[:10]
        )
        msg = (
            f"🚨 <b>VOZVRAT (Chek qaytarildi)!</b>\n"
            f"🏪 Do'kon: <b>{esc(sale_return.shop.name)}</b>\n"
            f"👤 Xodim: <b>{esc(actor)}</b>\n"
            f"🧾 Chek: <code>#{sale_return.sale_id}</code>\n"
            f"💸 Qaytarilgan summa: <b>{fmt_uzs(sale_return.amount)}</b>"
            + (f"\n📝 Sabab: {esc(sale_return.reason)}" if sale_return.reason else "")
            + (f"\n\n📦 Tovarlar:\n{items_text}" if items_text else "")
        )
        send_async(chats, msg)
    except Exception:
        logger.debug("notify_return_alert skipped", exc_info=True)


def notify_cash_out_alert(shop, user, amount, payment_method: str, note: str = "", kind: str = "Xarajat") -> None:
    """Kassadan pul olinganda yoki xarajat qilinganda darhol xabar."""
    try:
        _, chats = _shop_chats(shop, "alert_cash_out")
        if not chats:
            return
        actor = user.full_name if user else "Xodim"
        method_lbl = "Naqd kassa" if payment_method == "CASH" else "Karta / Hisob"
        msg = (
            f"💸 <b>{esc(kind)} — Kassadan pul chiqdi!</b>\n"
            f"🏪 Do'kon: <b>{esc(shop.name)}</b>\n"
            f"👤 Xodim: <b>{esc(actor)}</b>\n"
            f"💵 Summa: <b>{fmt_uzs(amount)}</b> ({method_lbl})"
            + (f"\n📝 Izoh: {esc(note)}" if note else "")
        )
        send_async(chats, msg)
    except Exception:
        logger.debug("notify_cash_out_alert skipped", exc_info=True)


def notify_write_off_alert(movement) -> None:
    """Ombordan tovar hisobdan chiqarilganda darhol xabar."""
    try:
        _, chats = _shop_chats(movement.shop, "alert_write_off")
        if not chats:
            return
        actor = movement.created_by.full_name if movement.created_by else "Xodim"
        unit = movement.unit.short_name if movement.unit else (movement.product.base_unit.short_name if movement.product.base_unit else "")
        qty = abs(getattr(movement, "input_qty", None) or getattr(movement, "delta_qty_base", 0))
        msg = (
            f"📦 <b>Ombordan hisobdan chiqarildi!</b>\n"
            f"🏪 Do'kon: <b>{esc(movement.shop.name)}</b>\n"
            f"👤 Xodim: <b>{esc(actor)}</b>\n"
            f"📌 Tovar: <b>{esc(movement.product.name)}</b>\n"
            f"➖ Miqdor: <b>{qty:g} {esc(unit)}</b> (qoldi: {movement.product.stock_qty:g})"
            + (f"\n📝 Izoh: {esc(movement.note)}" if movement.note else "")
        )
        send_async(chats, msg)
    except Exception:
        logger.debug("notify_write_off_alert skipped", exc_info=True)


def notify_admin_new_shop(shop, owner_name: str = "", owner_phone: str = "") -> None:
    """Yangi do'kon yaratilganda Super Admin Telegramiga xabar."""
    try:
        chats = get_effective_admin_chats()
        if not chats:
            return
        msg = (
            f"🆕 <b>Yangi do'kon ulandi!</b>\n"
            f"🏪 Nomi: <b>{esc(shop.name)}</b> ({esc(shop.shop_type)})\n"
            f"👤 Egasi: <b>{esc(owner_name)}</b> ({esc(owner_phone or shop.phone)})\n"
            f"📅 Obuna: {shop.subscription_expires_at.strftime('%d.%m.%Y') if shop.subscription_expires_at else 'Cheksiz'}"
        )
        send_async(chats, msg)
    except Exception:
        logger.debug("notify_admin_new_shop skipped", exc_info=True)


def notify_admin_payment(payment) -> None:
    """Obuna to'lovi qabul qilinganda Super Admin Telegramiga xabar."""
    try:
        chats = get_effective_admin_chats()
        if not chats:
            return
        msg = (
            f"💵 <b>Obuna to'lovi qabul qilindi!</b>\n"
            f"🏪 Do'kon: <b>{esc(payment.shop.name)}</b>\n"
            f"💰 Summa: <b>{fmt_uzs(payment.amount)}</b>\n"
            f"📅 Amal qilish muddati: <b>{payment.valid_until.strftime('%d.%m.%Y')}</b>"
            + (f"\n📝 Izoh: {esc(payment.note)}" if payment.note else "")
        )
        send_async(chats, msg)
    except Exception:
        logger.debug("notify_admin_payment skipped", exc_info=True)
