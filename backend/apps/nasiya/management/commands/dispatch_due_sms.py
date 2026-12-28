from django.core.management.base import BaseCommand
from apps.nasiya.services import dispatch_due_sms_batch


class Command(BaseCommand):
    help = "Navbatdagi nasiya SMS eslatmalarini yuboradi va xatolik bo'lganlarini qayta urinadi."

    def handle(self, *args, **options):
        stats = dispatch_due_sms_batch()
        self.stdout.write(
            self.style.SUCCESS(
                f"SMS Dispatch yakunlandi: processed={stats['processed']}, "
                f"sent={stats['sent']}, failed={stats['failed']}, cancelled={stats['cancelled']}"
            )
        )
