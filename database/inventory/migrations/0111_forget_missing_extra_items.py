"""Items hors definition deja disparus avant l'oubli a la vérif (PR #427) : oublies de leur lot.

Depuis la PR #427, un item hors definition absent a la vérif de son lot est disparu d'office et quitte le lot
(location vide). Ceux qui etaient deja disparus avant restaient rattaches a leur lot et listes « disparu » dans sa
fiche (Autopiqueur à glycémie de l'armoire 2 du VPS, type archive) jusqu'a la prochaine vérif de ce lot. Cette
migration les oublie tout de suite, avec la meme regle que services._outside_definition, et une ligne REMOVE du
journal par lot comme services._forget_extra. Retrouves plus tard au scan, ils reviennent comme tout item disparu.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from typing import TYPE_CHECKING, Any

from django.db import migrations
from django.utils import timezone

if TYPE_CHECKING:
    from django.apps.registry import Apps
    from django.db.backends.base.schema import BaseDatabaseSchemaEditor


def forget_missing_extra(apps: Apps, schema_editor: BaseDatabaseSchemaEditor) -> None:
    Items = apps.get_model('inventory', 'Items')
    ItemType = apps.get_model('inventory', 'ItemType')
    LotType = apps.get_model('inventory', 'LotType')
    LotContent = apps.get_model('inventory', 'LotContent')
    LotRequirements = apps.get_model('inventory', 'LotRequirements')
    Operation = apps.get_model('inventory', 'Operation')

    by_lot: defaultdict[str, list[Any]] = defaultdict(list)
    for item in (Items.objects.select_related('pack__item_type', 'location__lot_type')
                 .filter(status='missing', location__isnull=False, location__lot_type__storage=False)
                 .order_by('iid')):
        by_lot[item.location_id].append(item)
    if not by_lot:
        return

    carried = set(LotType.objects.filter(referentiel=True, rangements__isnull=False).values_list('type', flat=True))
    subtypes: defaultdict[str, set[str]] = defaultdict(set)
    for code, group_id in ItemType.objects.filter(group__isnull=False).values_list('type', 'group_id'):
        subtypes[group_id].add(code)

    now = timezone.now()
    forgotten: list[Any] = []
    for lot_items in by_lot.values():
        lot = lot_items[0].location
        if lot.lot_type_id in carried:
            continue  # referentiel porte par ses sacs : le lot n'attend rien, pas de hors definition
        own = {row.item_type_id: row for row in LotContent.objects.filter(lot_id=lot.id)}
        expected: set[str] = set()
        for row in LotRequirements.objects.filter(lot_type_id=lot.lot_type_id):
            custom = own.pop(row.item_type_id, None)
            if row.quantity + (custom.extra - custom.removed if custom else 0) > 0:
                expected.add(row.item_type_id)
        expected |= {type_id for type_id, custom in own.items() if custom.extra > 0}
        if not expected:
            continue  # lot sans aucun attendu : pas de hors definition
        expected |= {code for type_id in expected for code in subtypes[type_id]}
        outside = [item for item in lot_items if item.pack.item_type_id not in expected]
        if not outside:
            continue
        counts = Counter(item.pack.item_type.name for item in outside)
        summary = ', '.join(f'{count} × {name}' for name, count in sorted(counts.items()))
        Operation.objects.create(
            at=now, by='', kind='remove', lot=lot, lot_name=lot.name,
            summary=f'{summary} (hors définition, disparu : oublié du lot)'[:255],
            details={'count': len(outside), 'items': [item.iid for item in outside][:500], 'forgotten_extra': True},
        )
        forgotten += outside
    for item in forgotten:
        item.location = None
    Items.objects.bulk_update(forgotten, ['location'])


class Migration(migrations.Migration):

    dependencies = [
        ("inventory", "0110_transfer_min_value"),
    ]

    operations = [
        migrations.RunPython(forget_missing_extra, migrations.RunPython.noop),
    ]
