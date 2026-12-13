"""Historique recent d'un lot ou d'un item pour le front web (gestion et admin) : bouton « Historique récent » des
fiches.

Deux vues :
- les operations du journal (vérifs, réassorts, scellés, signalements...) d'un lot et de ses sous-lots, ou celles qui
  ont touche un item ;
- les entrees et sorties de materiel (ItemMovement, items comptes, receptions) : d'un lot et de ses sous-lots, ou du
  stock pour un type d'item.

Noms courts seulement (prenom, jamais de nom de famille sur le web), sans le detail technique des operations.
"""

from __future__ import annotations

from collections import Counter
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from django.db.models import Q
from django.utils import timezone

from .idendity import anonymized, identity_name
from .models import (ABSENCE_KINDS, CountKind, CountMovement, ItemMovement, Items, ItemType, Lots, MovementKind,
                     Operation, OperationChange, OperationKind)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable
    from datetime import datetime

OPERATIONS_PAGE = 40
MAX_FLOW_ROWS = 300
FLOW_DAYS = (30, 90, 365)  # « Plus ancien » : fenetre suivante
GROUP_MINUTES = 10  # mouvements d'un meme geste (meme personne, meme sens) regroupes sur une ligne

# Sorties qui ne sont pas un deplacement : ce que l'item est devenu
OUT_LABELS: dict[str, str] = {
    MovementKind.USED: 'Utilisé',
    MovementKind.DISCARDED: 'Jeté (périmé)',
    MovementKind.REPLACED: 'Remplacé (périmé)',
    MovementKind.DELETED: 'Supprimé',
    MovementKind.OUT: 'Sorti sans lot',
}
COUNT_LABELS: dict[str, str] = {
    CountKind.COUNT: 'Compté à la main',
    CountKind.USED: 'Utilisé',
    CountKind.REFILL: 'Réassort',
    CountKind.RECEPTION: 'Reçu',
}
# Operations sans interet sur une fiche (connexion)
HIDDEN_KINDS = (OperationKind.LOGIN,)


def lot_tree_ids(lot: Lots) -> list[str]:
    """Le lot et tous ses sous-lots, archives compris (l'historique d'un sous-lot archive reste celui du lot)."""
    by_parent: dict[str, list[str]] = {}
    for lot_id, parent_id in Lots.objects.filter(parent__isnull=False).values_list('id', 'parent_id'):
        by_parent.setdefault(parent_id, []).append(lot_id)
    result: list[str] = []
    pending = [lot.id]
    while pending:
        current = pending.pop()
        if current not in result:
            result.append(current)
            pending.extend(by_parent.get(current, []))
    return result


def _iso(value: datetime) -> str:
    return value.isoformat().replace('+00:00', 'Z')


def _name(identity: str, names: dict[str, str]) -> str:
    if identity not in names:
        names[identity] = identity_name(identity) if identity else ''
    return names[identity]


def operation_row(operation: Operation, names: dict[str, str], own_lot: str | None = None) -> dict[str, Any]:
    """Ligne du journal pour le web : quoi, ou (si ce n'est pas le lot de la fiche), qui, quand, annulee ou non."""
    details = operation.details if isinstance(operation.details, dict) else {}
    complete = details.get('complete')
    return {
        'id': operation.id,
        'at': _iso(operation.at),
        'kind': operation.kind,
        'label': operation.get_kind_display(),
        'summary': operation.summary,
        'lot': operation.lot_id if operation.lot_id != own_lot else None,
        'lot_name': operation.lot_name if operation.lot_id != own_lot else '',
        'by': _name(operation.by, names),
        'complete': complete if isinstance(complete, bool) else None,
        'cancelled': operation.cancelled_by_id is not None,
    }


def lot_operations(lot: Lots, before: int | None = None) -> dict[str, Any]:
    """Operations du journal sur le lot et ses sous-lots, de la plus recente, par pages (before : id de la derniere
    ligne recue)."""
    queryset = (Operation.objects.filter(lot_id__in=lot_tree_ids(lot)).exclude(kind__in=HIDDEN_KINDS)
                .order_by('-at', '-id'))
    if before is not None:
        last = Operation.objects.filter(id=before).first()
        if last is not None:
            queryset = queryset.filter(Q(at__lt=last.at) | Q(at=last.at, id__lt=last.id))
    rows = list(queryset[:OPERATIONS_PAGE + 1])
    names: dict[str, str] = {}
    with anonymized():
        operations = [operation_row(row, names, lot.id) for row in rows[:OPERATIONS_PAGE]]
    return {'operations': operations, 'more': len(rows) > OPERATIONS_PAGE}


class _Flows:
    """Entrees et sorties d'un ensemble de lieux (`inside` : lots, None = le stock sans rangement), regroupees par
    geste : meme sens, meme quoi, meme autre lieu, meme personne, meme vérif ou a quelques minutes pres."""

    def __init__(self, inside: Callable[[str | None], bool], lot_names: dict[str, str], root: str | None = None) -> None:
        self.inside = inside
        self.lot_names = lot_names
        self.root = root  # lot de la fiche : ses sous-lots sont nommes sur les lignes, pas lui
        self.groups: dict[tuple[Any, ...], dict[str, Any]] = {}
        self.types: dict[tuple[Any, ...], Counter[str]] = {}

    def origin(self, lot_id: str | None) -> str:
        return f"de {self.lot_names.get(lot_id, '?')}" if lot_id else 'du stock'

    def target(self, lot_id: str | None) -> str:
        return f"vers {self.lot_names.get(lot_id, '?')}" if lot_id else 'vers le stock'

    def add(self, at: datetime, direction: str, label: str, by: str, type_name: str, count: int = 1,
            other: str | None = None, verif: int | None = None, here: str | None = None) -> None:
        """`other` : l'autre lieu (d'ou ca vient, ou ca va) ; `here` : le lieu de l'ensemble concerne (sous-lot,
        rangement du stock)."""
        moment = verif if verif is not None else int(at.timestamp() // (GROUP_MINUTES * 60))
        key = (direction, label, other, here, by, moment)
        group = self.groups.get(key)
        if group is None:
            group = self.groups[key] = {'at': at, 'direction': direction, 'label': label, 'by': by,
                                        'other': other, 'here': here}
            self.types[key] = Counter()
        group['at'] = max(group['at'], at)
        self.types[key][type_name] += count

    def movement(self, row: ItemMovement, type_name: str) -> None:
        source, target = self.inside(row.from_lot_id), self.inside(row.to_lot_id)
        if row.kind in (MovementKind.MOVE, MovementKind.RESTORED):
            if source == target:
                return  # deplacement a l'interieur (d'un sous-lot a l'autre) ou sans rapport
            if target:
                label = 'Restauré' if row.kind == MovementKind.RESTORED else f'Arrivé {self.origin(row.from_lot_id)}'
                self.add(row.at, 'in', label, row.by, type_name, other=row.from_lot_id, verif=row.verif_id,
                         here=row.to_lot_id)
            else:
                self.add(row.at, 'out', f'Parti {self.target(row.to_lot_id)}', row.by, type_name,
                         other=row.to_lot_id, verif=row.verif_id, here=row.from_lot_id)
            return
        if not source:
            return
        if row.kind == MovementKind.REPLACED and row.to_lot_id and not target:
            # perime sorti du lot a la verif et range ailleurs : un depart comme un autre
            self.add(row.at, 'out', f'Remplacé, parti {self.target(row.to_lot_id)}', row.by, type_name,
                     other=row.to_lot_id, verif=row.verif_id, here=row.from_lot_id)
            return
        self.add(row.at, 'out', OUT_LABELS.get(row.kind, row.get_kind_display()), row.by, type_name,
                 verif=row.verif_id, here=row.from_lot_id)

    def rows(self, names: dict[str, str]) -> list[dict[str, Any]]:
        missing = {group['here'] for group in self.groups.values() if group['here'] and group['here'] not in self.lot_names}
        if missing:
            self.lot_names.update(_lot_names(missing))
        result = []
        for key, group in self.groups.items():
            counts = self.types[key]
            result.append({
                'at': _iso(group['at']), 'direction': group['direction'], 'label': group['label'],
                'by': _name(group['by'], names), 'count': sum(counts.values()),
                'types': [{'name': name, 'count': count} for name, count in sorted(counts.items())],
                'lot': group['other'],
                # sous-lot ou rangement concerne (pas le lot de la fiche lui-meme)
                'where': self.lot_names.get(group['here'], '') if group['here'] and group['here'] != self.root else '',
            })
        result.sort(key=lambda row: row['at'], reverse=True)
        return result[:MAX_FLOW_ROWS]


def _days(value: int | None) -> int:
    return value if value in FLOW_DAYS else FLOW_DAYS[0]


def _next_days(days: int) -> int | None:
    later = [value for value in FLOW_DAYS if value > days]
    return later[0] if later else None


def _first_places(items: list[Items]) -> dict[str, str | None]:
    """Lieu d'arrivee de chaque item : depart de son premier deplacement, sinon son lieu actuel."""
    first: dict[str, str | None] = {item.iid: item.location_id for item in items}
    seen: set[str] = set()
    for iid, from_lot in (ItemMovement.objects.filter(item_id__in=list(first), kind=MovementKind.MOVE)
                          .order_by('at', 'id').values_list('item_id', 'from_lot_id')):
        if iid not in seen:
            seen.add(iid)
            first[iid] = from_lot
    return first


def _receptions(flows: _Flows, items: Iterable[Items]) -> None:
    items = list(items)
    first = _first_places(items)
    for item in items:
        if flows.inside(first[item.iid]):
            flows.add(item.added, 'in', 'Reçu (nouvelle étiquette)', item.added_by, item.pack.item_type.name,
                      here=first[item.iid])


def _counted(flows: _Flows, rows: Iterable[CountMovement]) -> None:
    for row in rows:
        if row.delta:
            flows.add(row.at, 'in' if row.delta > 0 else 'out', COUNT_LABELS.get(row.kind, row.get_kind_display()),
                      row.by, row.item_type.name, abs(row.delta), verif=row.verif_id, here=row.lot_id)


def _lot_names(ids: Iterable[str | None]) -> dict[str, str]:
    wanted = {lot_id for lot_id in ids if lot_id}
    return dict(Lots.objects.filter(id__in=wanted).values_list('id', 'name'))


def lot_flows(lot: Lots, days: int | None = None) -> dict[str, Any]:
    """Entrees et sorties de materiel du lot et de ses sous-lots sur les `days` derniers jours."""
    days = _days(days)
    since = timezone.now() - timedelta(days=days)
    ids = set(lot_tree_ids(lot))
    movements = list(ItemMovement.objects.filter(Q(from_lot_id__in=ids) | Q(to_lot_id__in=ids), at__gte=since)
                     .exclude(kind__in=ABSENCE_KINDS, cancelled__isnull=False)
                     .select_related('item_type').order_by('at', 'id'))
    added = list(Items.objects.filter(added__gte=since).filter(
        Q(location_id__in=ids) | Q(iid__in=[row.item_id for row in movements])).select_related('pack__item_type'))
    counted = list(CountMovement.objects.filter(lot_id__in=ids, at__gte=since).select_related('item_type'))
    names_of_lots = _lot_names([row.from_lot_id for row in movements] + [row.to_lot_id for row in movements])
    flows = _Flows(lambda lot_id: lot_id in ids, names_of_lots, lot.id)
    for row in movements:
        flows.movement(row, row.item_type.name)
    _receptions(flows, added)
    _counted(flows, counted)
    names: dict[str, str] = {}
    with anonymized():
        rows = flows.rows(names)
    return {'flows': rows, 'days': days, 'next_days': _next_days(days)}


def _stock_ids() -> set[str]:
    return set(Lots.objects.filter(lot_type__storage=True).values_list('id', flat=True))


def type_stock_flows(item_type: ItemType, days: int | None = None) -> dict[str, Any]:
    """Entrees et sorties du stock (sans rangement ou dans un rangement) pour un type d'item (ses sous-types
    compris pour un type parent), sur les `days` derniers jours."""
    days = _days(days)
    since = timezone.now() - timedelta(days=days)
    types = [item_type.type] + list(ItemType.objects.filter(group=item_type).values_list('type', flat=True))
    stock = _stock_ids()

    def inside(lot_id: str | None) -> bool:
        return lot_id is None or lot_id in stock

    movements = list(ItemMovement.objects.filter(item_type_id__in=types, at__gte=since)
                     .exclude(kind__in=ABSENCE_KINDS, cancelled__isnull=False)
                     .select_related('item_type').order_by('at', 'id'))
    added = list(Items.objects.filter(pack__item_type_id__in=types, added__gte=since).select_related('pack__item_type'))
    counted = list(CountMovement.objects.filter(item_type_id__in=types, lot__isnull=True, at__gte=since)
                   .select_related('item_type'))
    names_of_lots = _lot_names([row.from_lot_id for row in movements] + [row.to_lot_id for row in movements])
    flows = _Flows(inside, names_of_lots)
    for row in movements:
        flows.movement(row, row.item_type.name)
    _receptions(flows, added)
    _counted(flows, counted)
    names: dict[str, str] = {}
    with anonymized():
        rows = flows.rows(names)
    return {'flows': rows, 'days': days, 'next_days': _next_days(days), 'type': item_type.type,
            'type_name': item_type.name}


def item_events(item: Items) -> dict[str, Any]:
    """Tout ce qui est arrive a un item : ses deplacements et sorties, et les operations du journal qui l'ont
    modifie (vérifs, révisions, désactivation, signalements...), du plus recent au plus ancien."""
    names: dict[str, str] = {}
    events: list[dict[str, Any]] = []
    movements = list(ItemMovement.objects.filter(item=item).order_by('-at', '-id')[:100])
    lot_names = _lot_names([row.from_lot_id for row in movements] + [row.to_lot_id for row in movements])

    def place(lot_id: str | None) -> str:
        return lot_names.get(lot_id, '?') if lot_id else 'Stock'

    batches = set(OperationChange.objects.filter(table=Items._meta.db_table, row=item.iid)
                  .values_list('batch', flat=True).distinct())
    operations = list(Operation.objects.filter(batch__in=batches).exclude(kind__in=HIDDEN_KINDS)
                      .order_by('-at', '-id')[:100]) if batches else []
    with anonymized():
        for row in movements:
            if row.kind in (MovementKind.MOVE, MovementKind.RESTORED):
                text = f'{place(row.from_lot_id)} → {place(row.to_lot_id)}'
                label = 'Restauré' if row.kind == MovementKind.RESTORED else 'Déplacé'
            else:
                label = OUT_LABELS.get(row.kind, row.get_kind_display())
                text = (f'de {place(row.from_lot_id)}' if row.from_lot_id else '') + (
                    f' vers {place(row.to_lot_id)}' if row.to_lot_id else '')  # absence : depuis son lot
            cancelled = row.cancelled is not None
            events.append({'at': _iso(row.at), 'kind': 'movement', 'label': label, 'summary': text.strip(),
                           'by': _name(row.by, names), 'cancelled': cancelled,
                           'note': 'retrouvé ensuite' if cancelled else ''})
        for operation in operations:
            events.append({**operation_row(operation, names), 'kind': operation.kind})
        events.append({'at': _iso(item.added), 'kind': 'added', 'label': 'Ajouté', 'summary': '',
                       'by': _name(item.added_by, names), 'cancelled': False})
    events.sort(key=lambda row: row['at'], reverse=True)
    return {'events': events}
