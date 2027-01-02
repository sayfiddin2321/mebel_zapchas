"""Telegram bot uchun chiroyli, aniq o'zbekcha hisobotlar va baza zaxira generatori."""
from __future__ import annotations

import gzip
import html
import io
import os
import subprocess
from datetime import date, timedelta
from decimal import Decimal

from django.conf import settings
from django.core.management import call_command
from django.db.models import F
from django.utils import timezone

from apps.ai_assistant.models import AIProviderKey
from apps.inventory.models import Product
from apps.nasiya.models import Debt
from apps.reports.services import cashbox_summary, period_totals
from apps.shops.models import Shop, SubscriptionPayment


def fmt_uzs(val) -> str:
    try:
        n = round(float(val or 0))
    except Exception:
        n = 0
    return f"{n:,}".replace(",", " ") + " so'm"


def esc(text) -> str:
    return html.escape(str(text or ""), quote=False)


def build_shop_daily_report(shop: Shop, day: date | None = None) -> str:
    day = day or timezone.localdate()
    p = period_totals(shop, day, day)
    cb = cashbox_summary(shop)
    low_count = Product.objects.filter(shop=shop, is_deleted=False, stock_qty__lte=F("min_stock")).count()
    exp_limit = day + timedelta(days=3)
    exp_count = Product.objects.filter(
        shop=shop, is_deleted=False, stock_qty__gt=0, expiry_date__isnull=False, expiry_date__lte=exp_limit
    ).count()

    lines = [
        f"📊 <b>{esc(shop.name)} — Kunlik hisobot</b>",
        f"📅 Sana: <b>{day.strftime('%d.%m.%Y')}</b>",
        "",
        f"🛒 <b>Savdo:</b> {fmt_uzs(p['net_sales'])} ({p['sales_count']} ta chek)",
        f"  • Naqd: {fmt_uzs(p['sales_cash'])}",
        f"  • Karta: {fmt_uzs(p['sales_card'])}",
        f"  • Nasiya: {fmt_uzs(p['nasiya_issued'])}",
    ]
    if p["discounts"] > 0:
        lines.append(f"  • Chegirmalar: {fmt_uzs(p['discounts'])}")
    if p["returns_count"] > 0:
        lines.append(f"  • Vozvratlar: {fmt_uzs(p['returns_total'])} ({p['returns_count']} ta)")
    if p["nasiya_collected"] > 0:
        lines.append(f"💳 <b>Qarz to'lovlari:</b> +{fmt_uzs(p['nasiya_collected'])}")
    if p["expenses_total"] > 0 or p["salaries_total"] > 0:
        lines.append(f"💸 <b>Xarajat + Oylik:</b> {fmt_uzs(p['expenses_total'] + p['salaries_total'])}")
    if p["stock_in_count"] > 0:
        lines.append(f"📥 <b>Kirim:</b> {fmt_uzs(p['stock_in_total'])} ({p['stock_in_count']} ta)")

    lines.extend([
        "",
        f"💰 <b>SOF FOYDA:</b> <b>{fmt_uzs(p['net_profit'])}</b>",
        "",
        f"🏦 <b>Kassadagi joriy qoldiq:</b>",
        f"  • Naqd: {fmt_uzs(cb['cash'])}",
        f"  • Karta: {fmt_uzs(cb['card'])}",
        f"  • Jami: <b>{fmt_uzs(cb['total'])}</b>",
    ])

    warnings = []
    if low_count > 0:
        warnings.append(f"⚠️ Kam qolgan tovarlar: <b>{low_count} ta</b> (/kam)")
    if exp_count > 0:
        warnings.append(f"⏳ Muddati 3 kunda tugaydi: <b>{exp_count} ta</b> (/kam)")
    if warnings:
        lines.append("")
        lines.extend(warnings)

    return "\n".join(lines)


def build_shop_low_stock_report(shop: Shop) -> str:
    today = timezone.localdate()
    exp_limit = today + timedelta(days=3)
    lows = list(
        Product.objects.filter(shop=shop, is_deleted=False, stock_qty__lte=F("min_stock"))
        .select_related("base_unit")
        .order_by("stock_qty")[:20]
    )
    expiring = list(
        Product.objects.filter(
            shop=shop, is_deleted=False, stock_qty__gt=0, expiry_date__isnull=False, expiry_date__lte=exp_limit
        )
        .select_related("base_unit")
        .order_by("expiry_date")[:15]
    )

    lines = [f"📦 <b>{esc(shop.name)} — Ombor signallari</b>"]
    if lows:
        lines.append(f"\n⚠️ <b>Kam qolgan tovarlar ({len(lows)} ta):</b>")
        for idx, p in enumerate(lows, 1):
            unit = p.base_unit.short_name if p.base_unit else ""
            loc = f" [{esc(p.warehouse_location)}]" if p.warehouse_location else ""
            lines.append(f"{idx}. {esc(p.name)}{loc} — <b>{p.stock_qty:g} {esc(unit)}</b> (min: {p.min_stock:g})")
    else:
        lines.append("\n✅ Kam qolgan tovar yo'q.")

    if expiring:
        lines.append(f"\n⏳ <b>Yaroqlilik muddati 3 kunda tugaydi ({len(expiring)} ta):</b>")
        for idx, p in enumerate(expiring, 1):
            unit = p.base_unit.short_name if p.base_unit else ""
            tag = "🔴 O'TGAN" if p.expiry_date < today else p.expiry_date.strftime("%d.%m.%Y")
            lines.append(f"{idx}. {esc(p.name)} — {p.stock_qty:g} {esc(unit)} ({tag})")

    return "\n".join(lines)


def build_shop_debtors_report(shop: Shop) -> str:
    today = timezone.localdate()
    debts = list(
        Debt.objects.filter(shop=shop, is_deleted=False, status__in=["OPEN", "PARTIAL", "OVERDUE"])
        .select_related("customer")
        .order_by("due_date")[:20]
    )
    if not debts:
        return f"💳 <b>{esc(shop.name)}</b>\n\n✅ Faol qarzdorlar yo'q!"

    total_rem = sum((d.remaining_amount for d in debts), Decimal("0"))
    lines = [
        f"💳 <b>{esc(shop.name)} — Faol qarzdorlar</b>",
        f"Jami (top {len(debts)}): <b>{fmt_uzs(total_rem)}</b>\n",
    ]
    for idx, d in enumerate(debts, 1):
        overdue = d.due_date < today
        mark = "🔴" if overdue else "🟡" if d.due_date <= today + timedelta(days=3) else "🟢"
        cname = d.customer.full_name if d.customer else "Mijoz"
        cphone = d.customer.phone if d.customer else ""
        lines.append(
            f"{mark} {idx}. <b>{esc(cname)}</b> ({esc(cphone)})\n"
            f"    Qarz: <b>{fmt_uzs(d.remaining_amount)}</b> · Muddat: {d.due_date.strftime('%d.%m.%Y')}"
        )
    return "\n".join(lines)


def build_admin_morning_summary() -> str:
    today = timezone.localdate()
    now = timezone.now()
    since_24h = now - timedelta(hours=24)
    soon_limit = today + timedelta(days=3)

    total_shops = Shop.objects.count()
    active_shops = Shop.objects.filter(is_active=True).count()
    new_shops = list(Shop.objects.filter(created_at__gte=since_24h).order_by("-created_at")[:10])
    expiring_soon = list(
        Shop.objects.filter(
            is_active=True,
            subscription_expires_at__isnull=False,
            subscription_expires_at__gte=today,
            subscription_expires_at__lte=soon_limit,
        ).order_by("subscription_expires_at")[:20]
    )
    expired = list(
        Shop.objects.filter(
            is_active=True,
            subscription_expires_at__isnull=False,
            subscription_expires_at__lt=today,
        ).order_by("subscription_expires_at")[:15]
    )

    recent_pays = list(SubscriptionPayment.objects.filter(paid_at__gte=since_24h).select_related("shop")[:15])
    recent_pay_sum = sum((p.amount for p in recent_pays), Decimal("0"))

    # AI kalitlar holati
    ai_rows = list(AIProviderKey.objects.all())
    ai_active = [r for r in ai_rows if r.is_active]
    ai_cooldown = [r for r in ai_active if r.cooldown_until and r.cooldown_until > now]
    ai_healthy = [r for r in ai_active if not (r.cooldown_until and r.cooldown_until > now)]
    ai_today = sum((r.today_requests if r.today_date == today else 0) for r in ai_rows)

    lines = [
        "🏢 <b>SavdoPOS — Super Admin Ertalabki Xulosa</b>",
        f"📅 Sana: <b>{today.strftime('%d.%m.%Y')}</b>",
        "",
        f"🏪 Do'konlar: <b>{active_shops}</b> faol / {total_shops} jami",
        f"🆕 Oxirgi 24 soatda yangi do'konlar: <b>{len(new_shops)} ta</b>",
        f"💵 Oxirgi 24 soatda to'lovlar: <b>{fmt_uzs(recent_pay_sum)}</b> ({len(recent_pays)} ta)",
        "",
        f"🤖 <b>AI kalitlar havzasi:</b> {len(ai_healthy)} sog'lom / {len(ai_cooldown)} tanaffusda / {len(ai_rows)} jami",
        f"  • Bugungi AI so'rovlar: <b>{ai_today} ta</b>",
    ]

    if expiring_soon:
        lines.append(f"\n⏰ <b>Obunasi 3 kunda tugaydigan do'konlar ({len(expiring_soon)} ta):</b>")
        for s in expiring_soon:
            days_left = (s.subscription_expires_at - today).days
            tag = "BUGUN!" if days_left == 0 else f"{days_left} kun qoldi"
            lines.append(f"  • <b>{esc(s.name)}</b> ({esc(s.phone)}) — {s.subscription_expires_at.strftime('%d.%m.%Y')} ({tag})")
    else:
        lines.append("\n✅ Yaqin 3 kunda obunasi tugaydigan do'kon yo'q.")

    if expired:
        lines.append(f"\n🔴 <b>Muddati o'tgan faol do'konlar ({len(expired)} ta):</b>")
        for s in expired[:10]:
            lines.append(f"  • <b>{esc(s.name)}</b> ({esc(s.phone)}) — {s.subscription_expires_at.strftime('%d.%m.%Y')}")

    if new_shops:
        lines.append("\n🆕 <b>Yangi qo'shilganlar:</b>")
        for s in new_shops[:5]:
            lines.append(f"  • {esc(s.name)} ({esc(s.phone)})")

    return "\n".join(lines)


def build_database_backup_bytes() -> tuple[str, bytes]:
    """PostgreSQL bo'lsa pg_dump (.sql.gz), aks holda Django dumpdata (.json.gz) qaytaradi."""
    stamp = timezone.localdate().isoformat()
    db_cfg = settings.DATABASES.get("default", {})
    engine = db_cfg.get("ENGINE", "")

    if "postgresql" in engine:
        try:
            env = os.environ.copy()
            if db_cfg.get("PASSWORD"):
                env["PGPASSWORD"] = str(db_cfg["PASSWORD"])
            # AI kalitlari va bot tokeni Telegramga chiqmasin (tiklangandan keyin Super Admin'da qayta kiritiladi)
            cmd = ["pg_dump", "--no-owner", "--no-acl"]
            cmd += [f"--exclude-table-data={t}" for t in ("ai_assistant_aiproviderkey", "telegram_bot_telegrambotsettings")]
            if db_cfg.get("HOST"):
                cmd += ["-h", str(db_cfg["HOST"])]
            if db_cfg.get("PORT"):
                cmd += ["-p", str(db_cfg["PORT"])]
            if db_cfg.get("USER"):
                cmd += ["-U", str(db_cfg["USER"])]
            cmd.append(str(db_cfg.get("NAME", "mebelpos")))
            proc = subprocess.run(cmd, capture_output=True, env=env, timeout=120, check=True)
            return f"savdopos_db_{stamp}.sql.gz", gzip.compress(proc.stdout)
        except Exception:
            pass

    buf = io.StringIO()
    call_command(
        "dumpdata",
        exclude=["contenttypes", "auth.permission", "sessions", "inventory.GlobalCatalogProduct", "ai_assistant.AIProviderKey", "telegram_bot.TelegramBotSettings"],
        stdout=buf,
    )
    return f"savdopos_backup_{stamp}.json.gz", gzip.compress(buf.getvalue().encode("utf-8"))
