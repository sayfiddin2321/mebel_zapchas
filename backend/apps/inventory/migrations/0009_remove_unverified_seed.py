"""
Eski boshlang'ich ro'yxat olib tashlanadi: 52 tadan 20 tasining nazorat raqami xato, ayrimlarida nom boshqa tovarniki edi.
Faqat kodi ham, nomi ham aynan shu ro'yxatdagi yozuvlar o'chadi. O'rniga seed_catalog soliq tasnifidagi kodlarni qo'shadi.
"""
from django.db import migrations

OLD_SEED = [
    ["4600494600123", "Oleyna Kungaboqar Yog'i 1 L"],
    ["4600605025120", "Sloboda Kungaboqar Yog'i 1 L"],
    ["4600680004318", "Nescafe Classic 95 g"],
    ["4601780001015", "Makfa Spagetti 450 g"],
    ["4601780001053", "Makfa Makaron Spiral 450 g"],
    ["4606272031215", "KitKat 40 g"],
    ["4607001770015", "Greenfield Qora Choy 25 pak"],
    ["4607010730017", "Rollton Tovuqli Lapsha 60 g"],
    ["4607010730024", "Rollton Mol Go'shtli Lapsha 60 g"],
    ["4607065581325", "Lays Pishloqli 140 g"],
    ["4607065581349", "Lays Smetana va Ko'kat 140 g"],
    ["4780004520018", "Nestle Pure Life 1.5 L"],
    ["4780005490013", "Chortoq Mineral Suv 0.5 L"],
    ["4780005490020", "Chortoq Mineral Suv 1 L"],
    ["4780015050016", "Pepsi 0.5 L"],
    ["4780015050030", "Pepsi 1.5 L"],
    ["4780015050108", "7Up 1.5 L"],
    ["4780015050122", "Mirinda Apelsin 1.5 L"],
    ["4780015050252", "Lipton Ice Tea Limon 1 L"],
    ["4780025310018", "Hydrolife Gazsiz 0.5 L"],
    ["4780025310032", "Hydrolife Gazsiz 1.5 L"],
    ["4780025310056", "Hydrolife Gazlangan 1.5 L"],
    ["4820022862384", "Ahmad Tea Qora Choy 100 g"],
    ["5000159407236", "Mars 50 g"],
    ["5000159459228", "Snickers Super 80 g"],
    ["5000159459280", "Twix 55 g"],
    ["5000159461122", "Snickers 50 g"],
    ["5000159461344", "Bounty Trio 82.5 g"],
    ["5053990138722", "Pringles Original 165 g"],
    ["5449000000439", "Coca-Cola 1.5 L"],
    ["5449000011527", "Fanta Apelsin 1 L"],
    ["5449000014535", "Sprite 1 L"],
    ["5449000054227", "Coca-Cola 1 L"],
    ["5449000131805", "Coca-Cola Zero 0.5 L"],
    ["6920354814143", "Colgate Tish Pastasi 100 ml"],
    ["7613035040823", "Nescafe Gold 95 g"],
    ["7622210449283", "Oreo Pechenye 95 g"],
    ["7622210601988", "Alpen Gold Sutli 85 g"],
    ["7622210602008", "Alpen Gold Yong'oqli 85 g"],
    ["7622300336738", "Milka Sutli 90 g"],
    ["8000500023976", "Raffaello 150 g"],
    ["8000500310427", "Nutella 350 g"],
    ["8001090205933", "Blend-a-med 100 ml"],
    ["8001090524676", "Fairy Limon 450 ml"],
    ["8001090609731", "Head & Shoulders Shampun 400 ml"],
    ["8001090672582", "Ariel Avtomat 3 kg"],
    ["8001090944627", "Pantene Shampun 400 ml"],
    ["8711000517635", "Jacobs Monarch 95 g"],
    ["8712561477291", "Dove Sovun 100 g"],
    ["9000101325065", "Persil Avtomat 3 kg"],
    ["9002490100070", "Red Bull 250 ml"],
]


def remove_old_seed(apps, schema_editor):
    catalog = apps.get_model("inventory", "GlobalCatalogProduct")
    for barcode, name in OLD_SEED:
        catalog.objects.filter(barcode=barcode, name=name, source="ADMIN").delete()


class Migration(migrations.Migration):
    dependencies = [("inventory", "0008_shared_catalog")]
    operations = [migrations.RunPython(remove_old_seed, migrations.RunPython.noop)]
