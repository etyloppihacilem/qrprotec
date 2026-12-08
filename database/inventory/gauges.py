"""Jauges de pression (ItemType.gauge, Hippolyte, 2026-12-08) : bouteilles d'O2.

A la vérif, scanner une bouteille ouvre une jauge virtuelle (cadran vert / jaune / rouge comme le manometre de la
bouteille) : le secouriste y place l'aiguille et valide. La pression relevee est gardee sur l'item (Items.gauge_level)
et sur la vérif (VerifItem.gauge_level).

Verdict (Items.gauge_replace, refresh) : une bouteille a remplacer compte comme un perime (Items.needs_replacement),
sans etre jetee (services.discardable) : elle est remplacee quand une bouteille bonne arrive dans le lot, puis part
au remplissage.

- dans le rouge : toujours a remplacer (RED) ;
- dans le jaune, sans regle : a remplacer (YELLOW), toutes doivent etre dans le vert ;
- regle d'un lot (LotType.gauge_rules {type: N}, sur le lot ou un de ses lots parents, la plus proche) : dans ce lot et
  ses sous-lots, on garde les meilleures bouteilles (autant que le contenu attendu en demande) ; parmi elles, au
  moins N dans le vert, les autres peuvent etre dans le jaune. Il en manque : les plus vides des jaunes gardees sont
  a remplacer (GREEN_MIN, « remplacez la bouteille la plus vide »). Une jaune en plus de ce qui est attendu est a
  sortir (EXTRA).
Une bouteille jamais relevee compte comme bonne (dans le vert) tant qu'on ne l'a pas relevee.
"""

from __future__ import annotations

from collections import defaultdict
from typing import TYPE_CHECKING

from django.db.models import Q
from django.utils import timezone

from .models import ItemStatus, Items, ItemType, Lots

if TYPE_CHECKING:
    from collections.abc import Iterable
    from datetime import datetime


class GaugeVerdict:
    """Valeurs de Items.gauge_replace ('' : bonne)."""
    RED = 'red'
    YELLOW = 'yellow'
    GREEN_MIN = 'green'
    EXTRA = 'extra'


GAUGE_UNIT = 'bar'


def zone(item_type: ItemType, level: int | None) -> str:
    """'red', 'yellow' ou 'green' d'une pression sur le cadran du type ('' : jamais relevee)."""
    if level is None:
        return ''
    if level < item_type.gauge_red:
        return 'red'
    if level < item_type.gauge_yellow:
        return 'yellow'
    return 'green'


def parse_level(item_type: ItemType, value: object) -> int:
    """Pression envoyee par un front (bar, entier ou nombre a virgule), bornee au cadran du type."""
    try:
        level = round(float(str(value).replace(',', '.')))
    except (TypeError, ValueError):
        raise ValueError('Pression attendue (nombre de bar)') from None
    if level < 0 or level > item_type.gauge_max:
        raise ValueError(f'Pression hors du cadran (0 à {item_type.gauge_max} {GAUGE_UNIT})')
    return level


def rule_for(lot: Lots | None, type_id: str, parents: dict[str, Lots | None] | None = None
             ) -> tuple[Lots | None, int | None]:
    """Lot dont la regle s'applique a une bouteille de ce type rangee dans `lot` (le plus proche, lui compris) et
    son minimum dans le vert ; (None, None) sans regle."""
    seen: set[str] = set()
    while lot is not None and lot.id not in seen:
        seen.add(lot.id)
        rules = lot.lot_type.gauge_rules or {}
        if type_id in rules:
            return lot, int(rules[type_id])
        lot = parents[lot.id] if parents is not None else lot.parent
    return None, None


def _required(lot_ids: Iterable[str], lots: dict[str, Lots], type_id: str) -> int:
    from .services import lot_requirements
    return sum(row.required for lot_id in lot_ids for row in lot_requirements(lots[lot_id])
               if row.item_type_id == type_id)


def refresh(overrides: dict[str, str | None] | None = None, instances: Iterable[Items] = ()) -> list[Items]:
    """Recalcule le verdict de toutes les bouteilles (items a jauge presents, et ceux de `overrides`).

    overrides : {iid: id du lot ou None (stock)} ou compter une bouteille au lieu de son lot actuel (bouteilles
    scannees pendant une vérif, pas encore rangees). instances : items deja charges dont le verdict est aussi mis a
    jour en memoire. Renvoie les items dont le verdict a change (enregistre)."""
    overrides = overrides or {}
    type_ids = set(ItemType.objects.filter(gauge=True).values_list('type', flat=True))
    if not type_ids:
        return []
    items = list(Items.objects.select_related('pack__item_type')
                 .filter(Q(status=ItemStatus.ACTIVE) | Q(iid__in=list(overrides)), pack__item_type_id__in=type_ids))
    if not items:
        return []
    lots = {lot.id: lot for lot in Lots.objects.select_related('lot_type').filter(active=True)}
    parents: dict[str, Lots | None] = {lot_id: lots.get(lot.parent_id or '') for lot_id, lot in lots.items()}
    children: defaultdict[str, list[str]] = defaultdict(list)
    for lot in lots.values():
        if lot.parent_id in lots:
            children[lot.parent_id].append(lot.id)

    def subtree(lot_id: str) -> list[str]:
        result, todo = [], [lot_id]
        while todo:
            current = todo.pop()
            if current not in result:
                result.append(current)
                todo.extend(children[current])
        return result

    # bouteilles regroupees par portee : (lot de la regle, type) ou, sans regle, (lot ou se trouve la bouteille, type)
    scopes: defaultdict[tuple[str, str, str], list[Items]] = defaultdict(list)
    minimum: dict[tuple[str, str, str], int | None] = {}
    for item in items:
        where = overrides[item.iid] if item.iid in overrides else item.location_id
        lot = lots.get(where or '')
        rule_lot, rule = rule_for(lot, item.pack.item_type_id, parents)
        key = ('rule', rule_lot.id, item.pack.item_type_id) if rule_lot else ('lot', where or '', item.pack.item_type_id)
        scopes[key].append(item)
        minimum[key] = rule

    verdicts: dict[str, str] = {}
    for key, bottles in scopes.items():
        rule = minimum[key]
        item_type = bottles[0].pack.item_type

        def level(item: Items) -> int:
            # jamais relevee : comptee bonne (pleine) jusqu'a son premier releve
            return item_type.gauge_max if item.gauge_level is None else item.gauge_level
        good = []
        for item in bottles:
            if zone(item_type, item.gauge_level) == 'red':
                verdicts[item.iid] = GaugeVerdict.RED
            elif rule is None and zone(item_type, item.gauge_level) == 'yellow':
                verdicts[item.iid] = GaugeVerdict.YELLOW
            else:
                verdicts[item.iid] = ''
                good.append(item)
        if rule is None:
            continue
        good.sort(key=lambda item: (-level(item), item.iid))
        wanted = _required(subtree(key[1]), lots, key[2])
        kept = good[:wanted] if wanted else good
        for item in good[len(kept):]:
            if zone(item_type, level(item)) == 'yellow':
                verdicts[item.iid] = GaugeVerdict.EXTRA  # jaune en plus de ce qui est attendu : a sortir
        greens = sum(1 for item in kept if zone(item_type, level(item)) == 'green')
        yellows = [item for item in kept if zone(item_type, level(item)) == 'yellow']
        for item in yellows[::-1][:max(0, rule - greens)]:
            verdicts[item.iid] = GaugeVerdict.GREEN_MIN  # les plus vides d'abord

    changed = [item for item in items if item.gauge_replace != verdicts.get(item.iid, '')]
    for item in changed:
        item.gauge_replace = verdicts.get(item.iid, '')
        Items.objects.filter(iid=item.iid).update(gauge_replace=item.gauge_replace)
    for instance in instances:
        if instance.iid in verdicts:
            instance.gauge_replace = verdicts[instance.iid]
    return changed


def record(item: Items, level: int, identity: str, at: datetime | None = None) -> None:
    """Pression relevee sur une bouteille (sans recalculer les verdicts : voir refresh)."""
    item.gauge_level = level
    item.gauge_at = at or timezone.now()
    item.gauge_by = identity[:64]
    Items.objects.filter(iid=item.iid).update(gauge_level=level, gauge_at=item.gauge_at, gauge_by=item.gauge_by)


def advice(item: Items, lot: Lots | None = None) -> str:
    """Ce qu'il faut faire d'une bouteille a remplacer (message des fronts) ; '' si elle est bonne. lot : ou elle est
    comptee (bouteille scannee pendant une vérif, pas encore rangee), par defaut son lot."""
    verdict = item.gauge_replace
    if not verdict:
        return ''
    item_type = item.pack.item_type
    name = item_type.name
    level = f'{item.gauge_level} {GAUGE_UNIT}'
    if verdict == GaugeVerdict.RED:
        return f'{name} dans le rouge ({level}) : presque vide, à remplacer par une bouteille pleine.'
    if verdict == GaugeVerdict.YELLOW:
        return f'{name} dans le jaune ({level}) : à remplacer par une bouteille dans le vert.'
    if verdict == GaugeVerdict.EXTRA:
        return f'{name} dans le jaune ({level}) en plus de ce qui est attendu : à sortir et faire remplir.'
    lot = lot or item.location
    rule_lot, rule = rule_for(lot, item_type.type) if lot is not None else (None, None)
    where = f' dans {rule_lot.name}' if rule_lot is not None else ''
    count = f'{rule} bouteille{"s" if (rule or 0) > 1 else ""}' if rule else 'une bouteille'
    return (f'Il faut au moins {count} dans le vert{where} : remplacez la plus vide, '
            f'{name} ({level}), par une bouteille dans le vert.')
