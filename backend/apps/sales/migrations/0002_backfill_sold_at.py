from django.db import migrations
from django.db.models import F


def forwards(apps, schema_editor):
    apps.get_model("sales", "Sale").objects.filter(sold_at__isnull=True).update(sold_at=F("created_at"))


class Migration(migrations.Migration):
    dependencies = [("sales", "0001_initial")]
    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
