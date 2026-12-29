from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from apps.nasiya.sms_providers import EskizSMSProvider, SMSDeliveryError, get_sms_provider


class Command(BaseCommand):
    help = "Eskiz.uz / PlayMobile ulanishini tekshiradi va bitta sinov SMS yuboradi."

    def add_arguments(self, parser):
        parser.add_argument("phone", help="Qabul qiluvchi telefon raqami (masalan +998901234567)")
        parser.add_argument(
            "--message",
            default="Bu Eskiz dan test",
            help="SMS matni (Eskiz.uz yangi akkauntida standart: 'Bu Eskiz dan test')",
        )

    def handle(self, *args, **options):
        provider = get_sms_provider()
        self.stdout.write(f"SMS provayder: {provider.name} (from={settings.ESKIZ_FROM})")
        try:
            if isinstance(provider, EskizSMSProvider):
                bal = provider.get_balance()
                self.stdout.write(self.style.SUCCESS(f"Eskiz.uz ulanish OK! Balans: {bal}"))
            msg_id = provider.send(options["phone"], options["message"])
            self.stdout.write(self.style.SUCCESS(f"SMS yuborildi! ID={msg_id}"))
        except SMSDeliveryError as exc:
            raise CommandError(str(exc))
