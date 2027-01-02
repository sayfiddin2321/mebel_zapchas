from django.urls import path

from apps.telegram_bot.views import (
    AdminTelegramConfigView,
    AdminTelegramRunScheduledView,
    AdminTelegramSendBackupView,
    AdminTelegramSendSummaryView,
    AdminTelegramTestView,
    ShopTelegramSettingsView,
    ShopTelegramTestView,
    ShopTelegramUnlinkView,
    TelegramWebhookView,
)

urlpatterns = [
    path("admin-config/", AdminTelegramConfigView.as_view(), name="tg-admin-config"),
    path("admin-config/test/", AdminTelegramTestView.as_view(), name="tg-admin-test"),
    path("admin-config/send-summary/", AdminTelegramSendSummaryView.as_view(), name="tg-admin-summary"),
    path("admin-config/send-backup/", AdminTelegramSendBackupView.as_view(), name="tg-admin-backup"),
    path("admin-config/run-scheduled/", AdminTelegramRunScheduledView.as_view(), name="tg-admin-scheduled"),
    path("shop-settings/", ShopTelegramSettingsView.as_view(), name="tg-shop-settings"),
    path("shop-settings/test/", ShopTelegramTestView.as_view(), name="tg-shop-test"),
    path("shop-settings/unlink/", ShopTelegramUnlinkView.as_view(), name="tg-shop-unlink"),
    path("webhook/<str:secret>/", TelegramWebhookView.as_view(), name="tg-webhook"),
]
