from datetime import timedelta
from decimal import Decimal
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.accounts.models import User
from apps.hr.models import EmployeeProfile
from apps.inventory.models import Category, Product, ProductUnitConversion, StockMovement, Supplier, Unit
from apps.nasiya.services import create_debt_with_sms_schedule
from apps.sales.models import Customer
from apps.shops.models import AppRelease, Plan, Shop, SubscriptionPayment


class Command(BaseCommand):
    help = "Demo ma'lumotlarni yaratadi: Super Admin, tariflar, 2 ta mebel zapchast do'koni, mahsulotlar va nasiya."

    def handle(self, *args, **options):
        if not settings.DEBUG:
            raise CommandError("Demo loginlarning paroli hammaga ma'lum. Faqat DEBUG=True muhitda ishlating.")
        # 1. Super Admin
        superadmin, _ = User.objects.get_or_create(
            phone="+998900000001",
            defaults={
                "full_name": "Super Admin",
                "role": "SUPER_ADMIN",
                "is_staff": True,
                "is_superuser": True,
            },
        )
        superadmin.set_password("admin123")
        superadmin.save()

        # 2. Plans
        plan_start, _ = Plan.objects.get_or_create(
            name="Start",
            defaults={"description": "Kichik zapchast do'konlari uchun", "price_monthly": 150000, "price_yearly": 1500000, "max_employees": 3, "monthly_sms_limit": 300},
        )
        plan_pro, _ = Plan.objects.get_or_create(
            name="Pro",
            defaults={"description": "O'rta va katta do'konlar uchun", "price_monthly": 300000, "price_yearly": 3000000, "max_employees": 10, "monthly_sms_limit": 1000},
        )
        Plan.objects.get_or_create(
            name="Biznes",
            defaults={"description": "Yirik ulgurji omborlar uchun", "price_monthly": 550000, "price_yearly": 5500000, "max_employees": 30, "monthly_sms_limit": 3000},
        )

        # 3. Shop 1: Toshkent Furnitura
        shop1, _ = Shop.objects.get_or_create(
            name="Toshkent Mebel Furnitura",
            defaults={
                "phone": "+998901112233",
                "address": "Toshkent, Chilonzor, Mebel bozori 14-do'kon",
                "plan": plan_pro,
                "sms_balance": 950,
                "subscription_expires_at": timezone.localdate() + timedelta(days=28),
            },
        )
        owner1, _ = User.objects.get_or_create(
            phone="+998901112233",
            defaults={
                "full_name": "Akmal Karimov",
                "role": "SHOP_OWNER",
                "shop": shop1,
                "can_sell": True,
                "can_stock_in": True,
                "can_manage_products": True,
                "can_manage_nasiya": True,
                "can_manage_expenses": True,
                "can_view_reports": True,
                "can_view_cost_price": True,
            },
        )
        owner1.set_password("owner123")
        owner1.save()

        emp1, _ = User.objects.get_or_create(
            phone="+998901112244",
            defaults={
                "full_name": "Jasur Toshmatov",
                "role": "EMPLOYEE",
                "shop": shop1,
                "can_sell": True,
                "can_stock_in": True,
                "can_manage_nasiya": True,
                "can_view_cost_price": False,
            },
        )
        emp1.set_password("emp123")
        emp1.save()
        EmployeeProfile.objects.get_or_create(
            user=emp1,
            defaults={"shop": shop1, "position": "Sotuvchi", "salary_type": "MONTHLY", "base_salary": Decimal("4500000")},
        )

        # Default units for Shop 1
        units_map = {}
        for name, short in [("Dona", "dona"), ("Kilogramm", "kg"), ("Pachka", "pachka"), ("Quti", "quti"), ("Metr", "m"), ("Litr", "l")]:
            u, _ = Unit.objects.get_or_create(shop=shop1, short_name=short, defaults={"name": name, "is_default": True})
            units_map[short] = u

        cat_petlya, _ = Category.objects.get_or_create(shop=shop1, name="Petlyalar")
        cat_shurup, _ = Category.objects.get_or_create(shop=shop1, name="Shurup va mixlar")
        cat_kromka, _ = Category.objects.get_or_create(shop=shop1, name="Kromka va kley")
        Supplier.objects.get_or_create(shop=shop1, name="GTV Furnitura Optom", defaults={"phone": "+998712001122"})

        p1, _ = Product.objects.get_or_create(
            shop=shop1,
            barcode="478001000001",
            defaults={
                "name": "Petlya GTV dovodchik (nakladnoy)",
                "category": cat_petlya,
                "base_unit": units_map["dona"],
                "cost_price": Decimal("8500"),
                "sell_price": Decimal("12000"),
                "stock_qty": Decimal("450"),
                "min_stock": Decimal("50"),
                "warehouse_location": "A-01",
            },
        )
        ProductUnitConversion.objects.get_or_create(
            product=p1,
            from_unit=units_map["pachka"],
            defaults={"shop": shop1, "multiplier_to_base": Decimal("50"), "sell_price_override": Decimal("575000")},
        )

        Product.objects.get_or_create(
            shop=shop1,
            barcode="478001000002",
            defaults={
                "name": "Samorez 4x16 (sariq)",
                "category": cat_shurup,
                "base_unit": units_map["kg"],
                "cost_price": Decimal("32000"),
                "sell_price": Decimal("42000"),
                "stock_qty": Decimal("85"),
                "min_stock": Decimal("20"),
                "warehouse_location": "B-03",
            },
        )
        Product.objects.get_or_create(
            shop=shop1,
            barcode="478001000003",
            defaults={
                "name": "PVC Kromka 22x0.4mm Oq",
                "category": cat_kromka,
                "base_unit": units_map["m"],
                "cost_price": Decimal("1200"),
                "sell_price": Decimal("1800"),
                "stock_qty": Decimal("1200"),
                "min_stock": Decimal("200"),
                "warehouse_location": "2-qator",
            },
        )
        Product.objects.get_or_create(
            shop=shop1,
            barcode="478001000004",
            defaults={
                "name": "Blum Petlya Clip-Top (Avstriya)",
                "category": cat_petlya,
                "base_unit": units_map["dona"],
                "price_currency": "USD",
                "cost_price_usd": Decimal("1.40"),
                "sell_price_usd": Decimal("2.10"),
                "wholesale_price_usd": Decimal("1.85"),
                "cost_price": Decimal("18060"),
                "sell_price": Decimal("27090"),
                "wholesale_price": Decimal("23865"),
                "stock_qty": Decimal("200"),
                "min_stock": Decimal("30"),
                "warehouse_location": "A-02",
            },
        )

        for product in Product.objects.filter(shop=shop1, stock_movements__isnull=True):
            StockMovement.objects.create(
                shop=shop1, product=product, movement_type="INITIAL", delta_qty_base=product.stock_qty, input_qty=product.stock_qty, note="Demo qoldiq"
            )

        # Sample customer + Nasiya with 5 SMS scheduled
        cust1, _ = Customer.objects.get_or_create(
            shop=shop1,
            phone="+998935554433",
            defaults={"full_name": "Usta Rustam Mebelchi", "address": "Chilonzor 9-kvartal"},
        )
        if not cust1.debts.exists():
            create_debt_with_sms_schedule(
                shop=shop1,
                customer=cust1,
                total_amount=Decimal("1800000"),
                initial_payment=Decimal("500000"),
                due_date=timezone.localdate() + timedelta(days=5),
                items_summary="Petlya GTV (100 dona), Samorez 4x16 (10 kg)",
                created_by=owner1,
            )

        # 4. Shop 2: Samarqand Mebel Zapchast
        shop2, _ = Shop.objects.get_or_create(
            name="Samarqand Zapchast Markazi",
            defaults={
                "phone": "+998915556677",
                "address": "Samarqand, Registon ko'chasi 45",
                "plan": plan_start,
                "sms_balance": 280,
                "subscription_expires_at": timezone.localdate() + timedelta(days=15),
            },
        )
        owner2, _ = User.objects.get_or_create(
            phone="+998915556677",
            defaults={
                "full_name": "Dilshod Rahimov",
                "role": "SHOP_OWNER",
                "shop": shop2,
                "can_sell": True,
                "can_stock_in": True,
                "can_manage_products": True,
                "can_manage_nasiya": True,
                "can_manage_expenses": True,
                "can_view_reports": True,
                "can_view_cost_price": True,
            },
        )
        owner2.set_password("owner123")
        owner2.save()
        for name, short in [("Dona", "dona"), ("Kilogramm", "kg"), ("Pachka", "pachka"), ("Quti", "quti"), ("Metr", "m"), ("Litr", "l")]:
            Unit.objects.get_or_create(shop=shop2, short_name=short, defaults={"name": name, "is_default": True})

        if not SubscriptionPayment.objects.exists():
            SubscriptionPayment.objects.create(
                shop=shop1,
                plan=plan_pro,
                amount=Decimal("300000"),
                billing_period="MONTHLY",
                valid_until=timezone.localdate() + timedelta(days=28),
                note="Oylik obuna to'lovi",
            )
            SubscriptionPayment.objects.create(
                shop=shop2,
                plan=plan_start,
                amount=Decimal("150000"),
                billing_period="MONTHLY",
                valid_until=timezone.localdate() + timedelta(days=15),
                note="Oylik obuna to'lovi",
            )

        AppRelease.objects.get_or_create(
            version_code=1,
            defaults={
                "version_name": "1.0.0",
                "changelog": "Dastlabki reliz: Offline savdo, ombor, nasiya + 5-SMS, xodimlar davomat va oylik.",
                "force_update": False,
                "is_active": True,
            },
        )

        self.stdout.write(self.style.SUCCESS("Demo ma'lumotlar muvaffaqiyatli yaratildi!"))
        self.stdout.write("  Super Admin: +998900000001 / admin123")
        self.stdout.write("  Shop 1 Owner: +998901112233 / owner123")
        self.stdout.write("  Shop 1 Employee: +998901112244 / emp123")
        self.stdout.write("  Shop 2 Owner: +998915556677 / owner123")
