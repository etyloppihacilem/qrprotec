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
from typing import TYPE_CHECKING, Any

from django.db.models import Q
from django.utils import timezone

from .models import ItemStatus, Items, ItemType, Lots, default_gauge_zones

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
# couleurs possibles d'une zone du cadran (ItemType.gauge_zones) et ce qu'elles valent pour le verdict : le blanc d'un
# cadran (au-dessus du vert, bouteille pleine) compte comme le vert, l'orange comme le jaune
GAUGE_STATE = {'red': 'red', 'orange': 'yellow', 'yellow': 'yellow', 'green': 'green', 'white': 'green'}
MAX_ZONES = 8
MAX_TICKS = 24


def zones(item_type: ItemType) -> list[dict[str, Any]]:
    """Zones du cadran du type, dans l'ordre depuis 0 (par defaut rouge / jaune / vert)."""
    value = item_type.gauge_zones
    if isinstance(value, list) and value:
        return value
    return default_gauge_zones()


def zone_color(item_type: ItemType, level: int | None) -> str:
    """Couleur de la zone ou tombe une pression ('' : jamais relevee)."""
    if level is None:
        return ''
    found = zones(item_type)
    for entry in found:
        if level < int(entry['to']):
            return str(entry['color'])
    return str(found[-1]['color'])


def zone(item_type: ItemType, level: int | None) -> str:
    """'red', 'yellow' ou 'green' d'une pression sur le cadran du type ('' : jamais relevee)."""
    color = zone_color(item_type, level)
    return GAUGE_STATE.get(color, 'green') if color else ''


def parse_zones(value: object) -> list[dict[str, Any]]:
    """Zones envoyees par le poste : [{"to": bar, "color": couleur}], fins strictement croissantes depuis 0."""
    if not isinstance(value, list) or not value:
        raise ValueError('gauge_zones : liste de zones [{"to": bar, "color": couleur}] attendue')
    if len(value) > MAX_ZONES:
        raise ValueError(f'Jauge : {MAX_ZONES} zones au plus')
    result: list[dict[str, Any]] = []
    previous = 0
    for entry in value:
        if not isinstance(entry, dict) or entry.get('color') not in GAUGE_STATE:
            raise ValueError('Jauge : couleur de zone inconnue (' + ', '.join(GAUGE_STATE) + ')')
        raw = entry.get('to')
        try:
            if isinstance(raw, bool) or not isinstance(raw, (int, float, str)):
                raise TypeError
            end = int(raw)
        except (TypeError, ValueError):
            raise ValueError('Jauge : fin de zone attendue (bar)') from None
        if end <= previous or end > 1000:
            raise ValueError('Jauge : chaque zone doit finir après la précédente (entre 1 et 1000 bar)')
        result.append({'to': end, 'color': entry['color']})
        previous = end
    return result


def parse_ticks(value: object, maximum: int) -> list[int]:
    """Graduations chiffrees choisies (bar), de 0 au maximum du cadran, triees sans doublons ; [] : automatiques."""
    if value in (None, ''):
        return []
    if isinstance(value, str):
        value = [part for part in value.replace(';', ' ').replace(',', ' ').split() if part]
    if not isinstance(value, list):
        raise ValueError('gauge_ticks : liste de graduations (bar) attendue')
    try:
        ticks = sorted({int(tick) for tick in value})
    except (TypeError, ValueError):
        raise ValueError('Jauge : graduations en nombres entiers de bar') from None
    if len(ticks) > MAX_TICKS:
        raise ValueError(f'Jauge : {MAX_TICKS} graduations au plus')
    if ticks and (ticks[0] < 0 or ticks[-1] > maximum):
        raise ValueError(f'Jauge : graduations entre 0 et {maximum} bar (maximum du cadran)')
    return ticks


def parse_level(item_type: ItemType, value: object) -> int:
    """Pression envoyee par un front (bar, entier ou nombre a virgule), bornee au cadran du type."""
    try:
        level = round(float(str(value).replace(',', '.')))
    except (TypeError, ValueError):
        raise ValueError('Pression attendue (nombre de bar)') from None
    if level < 0 or level > item_type.gauge_max:
        raise ValueError(f'Pression hors du cadran (0 à {item_type.gauge_max} {GAUGE_UNIT})')
    return level


def rule_for(lot: Lots | None, item_type: ItemType, parents: dict[str, Lots | None] | None = None
             ) -> tuple[Lots | None, int | None, str]:
    """Lot dont la regle s'applique a une bouteille de ce type rangee dans `lot` (le plus proche, lui compris), son
    minimum dans le vert et le type de la regle : celui de la bouteille, ou son type parent (« O2 » en unites, chaque
    marque de bouteille etant un sous-type avec son propre cadran). (None, None, '') sans regle."""
    keys = [item_type.type] + ([item_type.group_id] if item_type.group_id else [])
    seen: set[str] = set()
    while lot is not None and lot.id not in seen:
        seen.add(lot.id)
        rules = lot.lot_type.gauge_rules or {}
        for key in keys:
            if key in rules:
                return lot, int(rules[key]), key
        lot = parents[lot.id] if parents is not None else lot.parent
    return None, None, ''


def remaining_liters(item_type: ItemType, level: int | None) -> int | None:
    """Gaz restant (L) d'une bouteille : pression × volume en eau (approximation des gaz parfaits, sans reserve de
    securite) ; None sans volume ou sans releve."""
    if level is None or not item_type.gauge_volume:
        return None
    return round(level * item_type.gauge_volume)


def _required(lot_ids: Iterable[str], lots: dict[str, Lots], type_id: str) -> int:
    from .services import lot_requirements
    return sum(row.required for lot_id in lot_ids for row in lot_requirements(lots[lot_id])
               if row.item_type_id == type_id)


def refresh(overrides: dict[str, str | None] | None = None, instances: Iterable[Items] = ()) -> list[Items]:
    """Recalcule le verdict de toutes les bouteilles (items a jauge presents, et ceux de `overrides`).

    overrides : {iid: id du lot ou None (stock)} ou compter une bouteille au lieu de son lot actuel (bouteilles
    scannees pendant une vérif, pas encore rangees). instances : items deja charges dont le verdict est aussi mis a
    jour en memoire. Renvoie les items dont le verdict a change (enregistre)."""
    from .services import gas_units
    overrides = overrides or {}
    type_ids = set(ItemType.objects.filter(gauge=True).values_list('type', flat=True))
    if not type_ids:
        return []
    items = list(Items.objects.select_related('pack__item_type__group')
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
        rule_lot, rule, rule_type = rule_for(lot, item.pack.item_type, parents)
        key = ('rule', rule_lot.id, rule_type) if rule_lot else ('lot', where or '', item.pack.item_type_id)
        scopes[key].append(item)
        minimum[key] = rule

    verdicts: dict[str, str] = {}
    def bottle_zone(item: Items) -> str:
        # jamais relevee : comptee bonne (dans le vert) jusqu'a son premier releve
        return zone(item.pack.item_type, item.gauge_level) or 'green'

    for key, bottles in scopes.items():
        rule = minimum[key]
        # « la plus vide » : en litres de gaz restant si le volume de chaque bouteille est connu, sinon en part du
        # cadran (bouteilles de marques differentes, sous-types d'un type parent)
        by_liters = all(item.pack.item_type.gauge_volume for item in bottles)

        def fullness(item: Items) -> float:
            item_type = item.pack.item_type
            if item.gauge_level is None:
                return float('inf')
            if by_liters:
                return item.gauge_level * item_type.gauge_volume
            return item.gauge_level / max(1, item_type.gauge_max)

        good = []
        for item in bottles:
            if bottle_zone(item) == 'red':
                verdicts[item.iid] = GaugeVerdict.RED
            elif rule is None and bottle_zone(item) == 'yellow':
                verdicts[item.iid] = GaugeVerdict.YELLOW
            else:
                verdicts[item.iid] = ''
                good.append(item)
        if rule is None:
            continue
        good.sort(key=lambda item: (-fullness(item), item.iid))
        # bouteilles gardees : les meilleures, autant que le contenu attendu en demande (en unites du type parent si
        # la regle est sur lui : chaque bouteille en remplit `fills`)
        wanted = _required(subtree(key[1]), lots, key[2])
        kept: list[Items] = []
        filled = 0
        for item in good:
            if wanted and filled >= wanted:
                break
            kept.append(item)
            if item.pack.item_type_id == key[2]:
                filled += 1
            else:  # O2 en unites : gaz restant de la bouteille (sa contenance tant qu'elle n'est pas relevee)
                gas = gas_units(item)
                filled += item.pack.item_type.fills if gas is None else gas
        for item in good[len(kept):]:
            if bottle_zone(item) == 'yellow':
                verdicts[item.iid] = GaugeVerdict.EXTRA  # jaune en plus de ce qui est attendu : a sortir
        greens = sum(1 for item in kept if bottle_zone(item) == 'green')
        yellows = [item for item in kept if bottle_zone(item) == 'yellow']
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
    rule_lot, rule, _ = rule_for(lot, item_type) if lot is not None else (None, None, '')
    where = f' dans {rule_lot.name}' if rule_lot is not None else ''
    count = f'{rule} bouteille{"s" if (rule or 0) > 1 else ""}' if rule else 'une bouteille'
    return (f'Il faut au moins {count} dans le vert{where} : remplacez la plus vide, '
            f'{name} ({level}), par une bouteille dans le vert.')
