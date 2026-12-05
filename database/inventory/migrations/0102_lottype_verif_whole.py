from __future__ import annotations

from typing import Any

from django.db import migrations, models


def whole_when_no_scan(apps: Any, schema_editor: Any) -> None:
    """Les types « pris sans scanner au départ » (VPS) se vérifient en entier, comme avant ; les autres (B+) plus."""
    LotType = apps.get_model('inventory', 'LotType')
    LotType.objects.filter(depart_no_scan=True).update(verif_whole=True)


class Migration(migrations.Migration):

    dependencies = [
        ("inventory", "0101_departs"),
    ]

    operations = [
        migrations.AddField(
            model_name="lottype",
            name="verif_whole",
            field=models.BooleanField(default=False),
        ),
        migrations.RunPython(whole_when_no_scan, migrations.RunPython.noop),
    ]
