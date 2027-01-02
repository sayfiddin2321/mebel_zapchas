from django.core.management.base import BaseCommand

from apps.inventory.catalog import seed_uzbekistan_catalog


class Command(BaseCommand):
    help = "Umumiy shtrix-kod bazasini to'ldiradi. Qayta ishga tushirish xavfsiz."

    def handle(self, *args, **options):
        res = seed_uzbekistan_catalog()
        self.stdout.write(f"Umumiy baza: {res['created']} ta yangi, jami {res['total']} ta.")
