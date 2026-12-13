# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          forecast.py
#       -\-    _|__
#        |\___/  . \        Created on 02 Oct. 2026 at 09:30
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Previsions de stock : peremptions a venir, consommation, commandes et echanges suggeres.

Modele :
- la consommation d'un type dans un lot est la moyenne des utilisations (premieres absences non annulees du journal
  des mouvements) sur la periode d'historique. Le stock (hors lot et rangements) consomme ce que ses lots consomment
  (il les reassortit) plus ce qui en sort directement ;
- chaque lieu est simule en « premier perime, premier utilise » : a chaque utilisation prevue, l'item valide le plus
  ancien est pris. Un item qui atteint sa date sans avoir ete pris est perdu ;
- reassort : chaque item qu'un lot utilise ou perd est remplace aussitot par l'item valide le plus ancien du stock,
  qui vit ensuite dans le lot jusqu'a son tour, et peut y perimer si le lot consomme peu (simulate_network) ;
- echanges suggeres : optimum global d'un flot max a cout min, verifie par la simulation du reassort
  (plan_transfers) ;
- les items non confirmes (manques a la derniere verif) ne comptent pas : ils sont deja comptes comme utilises, et
  ils reviennent dans les calculs s'ils sont retrouves.

Les temps sont en jours depuis aujourd'hui (flottants). Un item est utilisable tant que t < limite, la limite etant le
lendemain de sa date de peremption.
"""

from __future__ import annotations

import calendar
import heapq
import math
from bisect import bisect_left
from collections import defaultdict
from datetime import date, timedelta
from typing import TYPE_CHECKING, Any

from django.db.models import Min
from django.utils import timezone

from . import order_size
from .mincostflow import INFINITE, MinCostFlow
from .models import (
    ItemMovement, ItemStatus, Items, ItemType, Lots, MovementKind, ServerSettings, Verifs, qrprotec_setting,
)

if TYPE_CHECKING:
    from datetime import datetime

DAYS_PER_MONTH = 30.44
INFINITY = math.inf
MAX_DEMANDS = 20000  # garde-fou : nombre d'utilisations simulees par lieu
TRANSFER_MARGIN_DAYS = 14  # un echange doit permettre d'utiliser l'item au moins 2 semaines avant sa date

Fate = tuple[str, float | None]  # ('used', instant), ('lost', limite) ou ('kept', None)
Unit = tuple[str, int]  # un item des echanges : (lieu d'origine, indice dans ce lieu)
Move = tuple[str, Unit, str]  # (lieu de depart, item, lieu d'arrivee)


def add_months(day: date, months: int) -> date:
    """Meme jour, `months` mois plus tard (dernier jour du mois si ce jour n'existe pas)."""
    month = day.month - 1 + months
    year = day.year + month // 12
    month = month % 12 + 1
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def first_of_month(day: date, months: int = 0) -> date:
    month = day.month - 1 + months
    return date(day.year + month // 12, month % 12 + 1, 1)


def demand_times(rate: float, horizon: int) -> list[float]:
    """Instants des utilisations pour un debit constant (items par jour) jusqu'a l'horizon."""
    if rate <= 0:
        return []
    count = min(int(horizon * rate), MAX_DEMANDS)
    return [(k + 1) / rate for k in range(count)]


def simulate(limits: list[float], demands: list[float], horizon: int) -> Any:
    """Premier perime, premier utilise. `limits` et `demands` sont tries.

    Retourne (sorts, ruptures) : pour chaque item, ('used', t), ('lost', limite) ou ('kept', None), et la liste des
    instants ou une utilisation n'a trouve aucun item valide.
    """
    fates = [None] * len(limits)
    shortages = []
    position = 0
    for when in demands:
        while position < len(limits) and limits[position] <= when:
            fates[position] = ('lost', limits[position])
            position += 1
        if position < len(limits):
            fates[position] = ('used', when)
            position += 1
        else:
            shortages.append(when)
    for index in range(position, len(limits)):
        fates[index] = ('lost', limits[index]) if limits[index] <= horizon else ('kept', None)
    return fates, shortages


def used_if_arrives(limits: list[float], demands: list[float], limit: float, arrival: int) -> bool:
    """Un item de limite `limit` arrive a l'instant `arrival` dans un lieu (items `limits` tries, deja presents) :
    est-il utilise avant sa peremption ?"""
    position = 0
    for when in demands:
        if when >= limit:
            return False
        while position < len(limits) and limits[position] <= when:
            position += 1
        if arrival <= when and (position >= len(limits) or limit <= limits[position]):
            return True
        position += 1
    return False


def latest_arrival(limits: list[float], demands: list[float], limit: float) -> int | None:
    """Dernier jour (depuis aujourd'hui) ou l'item peut encore arriver et etre utilise a temps, ou None."""
    if not used_if_arrives(limits, demands, limit, 0):
        return None
    low, high = 0, max(0, int(limit))
    while low < high:
        middle = (low + high + 1) // 2
        if used_if_arrives(limits, demands, limit, middle):
            low = middle
        else:
            high = middle - 1
    return low


def lost_count(limits: list[float], demands: list[float], horizon: int) -> int:
    fates, _ = simulate(sorted(limits), demands, horizon)
    return sum(1 for fate, when in fates if fate == 'lost' and when > 0)


def simulate_network(held: dict[str, list[float]], lot_rates: dict[str, float], stock_rate: float, horizon: int
                     ) -> tuple[dict[str, list[Fate]], list[Fate], list[float]]:
    """Tous les lieux d'un type ensemble, avec le reassort des lots par le stock.

    Chaque lieu prend son item valide le plus ancien a chaque utilisation. Chaque item qu'un lot utilise ou perd est
    remplace aussitot par l'item valide le plus ancien du stock, qui vit ensuite dans le lot (il peut y perimer si le
    lot consomme peu). Un lot vide prend directement dans le stock. `held` : limites triees par lieu ('stock' et lots),
    `lot_rates` : debit de chaque lot, `stock_rate` : ce qui sort directement du stock.

    Retourne (sorts, sorties du stock, ruptures) : `sorts[lieu][i]` est la sorte finale du i-eme item de `held[lieu]`
    (('used', t), ('lost', limite) ou ('kept', None), ou qu'il soit a ce moment), `sorties[i]` dit quand le i-eme item
    du stock en sort (('used', t) qu'il soit utilise ou parti dans un lot, ('lost', limite) ou ('kept', None)), et les
    ruptures sont les instants ou une utilisation ou un reassort n'a trouve aucun item valide.
    """
    origins: list[tuple[str, int]] = []
    limits: list[float] = []
    fates: list[Fate | None] = []
    stock: list[tuple[float, int]] = []
    in_lot: defaultdict[str, list[tuple[float, int]]] = defaultdict(list)
    exits: dict[int, Fate] = {}
    events: list[tuple[float, int, str, int]] = []  # (instant, 0 = peremption dans un lot / 1 = utilisation, lieu, item)
    for place, place_limits in held.items():
        for index, limit in enumerate(place_limits):
            unit = len(limits)
            origins.append((place, index))
            limits.append(limit)
            fates.append(None)
            if place == 'stock':
                stock.append((limit, unit))
            else:
                in_lot[place].append((limit, unit))
                if limit <= horizon:
                    events.append((max(limit, 0.0), 0, place, unit))
    heapq.heapify(stock)
    for queue in in_lot.values():
        heapq.heapify(queue)
    for place, rate in lot_rates.items():
        events += [(when, 1, place, -1) for when in demand_times(rate, horizon)]
    events += [(when, 1, 'stock', -1) for when in demand_times(stock_rate, horizon)]
    heapq.heapify(events)
    shortages: list[float] = []

    def from_stock(when: float) -> int | None:
        """Item valide le plus ancien du stock a l'instant `when` (sorti du stock), en perdant les perimes."""
        while stock:
            limit, unit = heapq.heappop(stock)
            if limit > when:
                exits[unit] = ('used', when)
                return unit
            fates[unit] = exits[unit] = ('lost', limit)
        return None

    def refill(place: str, when: float) -> None:
        unit = from_stock(when)
        if unit is None:
            shortages.append(when)
            return
        heapq.heappush(in_lot[place], (limits[unit], unit))
        if limits[unit] <= horizon:
            heapq.heappush(events, (limits[unit], 0, place, unit))

    while events:
        when, kind, place, unit = heapq.heappop(events)
        if kind == 0:  # un item atteint sa date dans un lot : perdu, remplace depuis le stock
            if fates[unit] is None:
                fates[unit] = ('lost', limits[unit])
                refill(place, when)
            continue
        if place == 'stock':
            unit = from_stock(when)
            if unit is None:
                shortages.append(when)
            else:
                fates[unit] = ('used', when)
            continue
        queue = in_lot[place]
        while queue and (fates[queue[0][1]] is not None or queue[0][0] <= when):
            heapq.heappop(queue)
        if queue:
            fates[heapq.heappop(queue)[1]] = ('used', when)
            refill(place, when)
            continue
        unit = from_stock(when)  # lot vide : pris directement dans le stock
        if unit is None:
            shortages.append(when)
        else:
            fates[unit] = ('used', when)

    result: dict[str, list[Fate]] = {place: [] for place in held}
    stock_exits: list[Fate] = []
    for unit, (place, _) in enumerate(origins):
        fate = fates[unit]
        if fate is None:
            fate = ('lost', limits[unit]) if limits[unit] <= horizon else ('kept', None)
        result[place].append(fate)
        if place == 'stock':
            stock_exits.append(exits.get(unit, fate))
    return result, stock_exits, sorted(shortages)


def losses(fates: dict[str, list[Fate]]) -> int:
    """Items perdus d'ici l'horizon (hors deja perimes)."""
    return sum(1 for place_fates in fates.values() for kind, when in place_fates if kind == 'lost' and when > 0)


def present_at(fate: tuple[str, float | None], limit: float, when: int | float) -> bool:
    """L'item est-il encore la (non utilise, non perime) a l'instant `when` ?"""
    kind, at = fate
    if limit <= when:
        return False
    return kind == 'kept' or at > when


class Places:
    """Lieux de la simulation : 'stock' (hors lot et rangements) ou l'id d'un lot actif qui n'est pas un rangement."""

    def __init__(self) -> None:
        self.lots = {lot.id: lot for lot in Lots.objects.select_related('lot_type')}
        self._sealed: dict[str, bool] = {}

    def of(self, lot_id: str | None) -> str | None:
        """Lieu d'un item range dans `lot_id`, ou None si ce lot n'est plus actif."""
        if lot_id is None:
            return 'stock'
        lot = self.lots.get(lot_id)
        if lot is None or not lot.active:
            return None
        return 'stock' if lot.lot_type.storage else lot_id

    def chain(self, lot_id: str) -> list[Lots]:
        chain = []
        seen = set()
        lot = self.lots.get(lot_id)
        while lot is not None and lot.id not in seen:
            chain.append(lot)
            seen.add(lot.id)
            lot = self.lots.get(lot.parent_id)
        return chain

    def sealed(self, place: str) -> bool:
        """Le lieu est-il (ou est-il range dans) un lot scelle ?"""
        if place == 'stock':
            return False
        if place not in self._sealed:
            self._sealed[place] = any(lot.is_sealed for lot in self.chain(place))
        return self._sealed[place]

    def lot_place(self, lot_id: str | None) -> dict[str, Any]:
        """Ou est un item : {id, name, path} de son lot ou de son rangement (le stock sans rangement : id None)."""
        lot = self.lots.get(lot_id) if lot_id else None
        if lot is None or lot.is_stock:
            return {'id': None, 'name': 'Stock', 'path': 'Stock'}
        chain = self.chain(lot.id)
        return {'id': lot.id, 'name': lot.name,
                'path': ' › '.join(other.name for other in reversed(chain) if not other.is_stock or other is lot)}

    def describe(self, place: str) -> dict[str, Any]:
        if place == 'stock':
            return {'id': None, 'name': 'Stock', 'path': 'Stock', 'sealed': False}
        chain = self.chain(place)
        # le lot Stock n'existe que pour la base : pas dans le chemin affiche
        return {'id': place, 'name': chain[0].name,
                'path': ' › '.join(lot.name for lot in reversed(chain) if not lot.is_stock or lot is chain[0]),
                'sealed': self.sealed(place)}


def consumption(places: Places, since: datetime, now: datetime) -> tuple[dict[tuple[str, str], float], float]:
    """({(lieu, type): items par jour}, jours d'historique) d'apres les utilisations non annulees du journal."""
    first = Verifs.objects.aggregate(first=Min('datetime'))['first']
    start = max(since, first) if first else now
    days = max(30.0, (now - start).total_seconds() / 86400)
    counts: defaultdict[tuple[str, str], int] = defaultdict(int)
    used = ItemMovement.objects.filter(kind=MovementKind.USED, cancelled__isnull=True, at__gte=since)
    for row in used.values('from_lot_id', 'item_type_id'):
        place = places.of(row['from_lot_id'])
        if place is not None:
            counts[(place, row['item_type_id'])] += 1
    return {key: count / days for key, count in counts.items()}, days


def forecast(months: int = 6, lead_days: int | None = None, history_months: float | None = None, weekly: bool = False
            ) -> dict[str, Any]:
    """Previsions par type d'item et echanges suggeres, sur `months` mois. weekly : les types a commander ont aussi
    leur projection semaine par semaine (`weekly`, detail d'une recommandation de commande, voir order_explain)."""
    if lead_days is None:
        lead_days = qrprotec_setting('ORDER_LEAD_DAYS')
    if history_months is None:
        history_months = qrprotec_setting('FORECAST_HISTORY_MONTHS')
    now = timezone.now()
    today = timezone.localdate()
    end = add_months(today, months)
    horizon = (end - today).days
    places = Places()
    rates, history_days = consumption(places, now - timedelta(days=history_months * DAYS_PER_MONTH), now)

    # items presents, par type et par lieu
    units: defaultdict[str, defaultdict[str, list[tuple[float, Items]]]] = defaultdict(lambda: defaultdict(list))  # type -> lieu -> [(limite, item)]
    unconfirmed: defaultdict[str, int] = defaultdict(int)
    for item in Items.objects.select_related('pack').filter(status=ItemStatus.ACTIVE):
        place = places.of(item.location_id)
        if place is None:
            continue
        type_id = item.pack.item_type_id
        if item.missed_verifs > 0:
            unconfirmed[type_id] += 1
            continue
        peremption = item.pack.peremption
        limit = INFINITY if peremption is None else float((peremption - today).days + 1)
        units[type_id][place].append((limit, item))

    month_starts = [today] + [first_of_month(today, k) for k in range(1, months + 1)]
    points = [add_months(today, k) for k in range(months + 1)]
    types = []
    transfers: list[dict[str, Any]] = []
    # echanges qui evitent de jeter moins que le seuil des reglages du serveur : pas proposes, seulement comptes
    hidden: list[dict[str, Any]] = []
    min_value = float(ServerSettings.get().transfer_min_value)
    item_types = list(ItemType.objects.filter(archived=False).order_by('name'))
    _add_unit_groups(item_types, units, rates, unconfirmed)
    costs = order_size.load(today)  # frais de port, prix, duree de vie : quantite a commander
    counted_types = [item_type for item_type in item_types if item_type.counted]
    if counted_types:
        from . import counted as counted_items
        estimates = counted_items.stock_estimates([item_type.type for item_type in counted_types])
        _, stock_out = counted_items.rates(*counted_items.history())
    for item_type in item_types:
        if item_type.counted:
            types.append(_counted_forecast(item_type, estimates.get(item_type.type), stock_out.get(item_type.type, 0.0),
                                           today, horizon, month_starts, points, lead_days, weekly,
                                           costs.get(item_type.type)))
            continue
        if not item_type.physical:
            continue  # item sans etiquette : ni stock ni commande
        by_place: dict[str, list[tuple[float, Items]]] = units.get(item_type.type, {})
        for held in by_place.values():
            held.sort(key=lambda unit: (unit[0], unit[1].iid))
        row = _type_forecast(item_type, by_place, rates, places, today, horizon, month_starts, points, lead_days,
                             unconfirmed[item_type.type], weekly, _type_costs(item_type, item_types, costs))
        if item_type.is_unit_group:
            _unit_order(row, item_type, item_types)
        types.append(row)
        if item_type.perissable:
            found = _transfers(item_type, by_place, rates, places, today, horizon)
            price = (costs[item_type.type].price if item_type.type in costs else None)
            saved = found[0]['saved'] if found else 0
            if found and price is not None and saved * price < min_value:
                hidden.append({'type': item_type.type, 'name': item_type.name, 'saved': saved,
                               'value': round(saved * price, 2)})
                continue
            for suggestion in found:
                suggestion['value'] = round(saved * price, 2) if price is not None else None
            transfers += found
    _merge_group_orders(types, item_types, today)

    return {
        'today': today,
        'months': months,
        'lead_days': lead_days,
        'history_months': history_months,
        'history_days': round(history_days),
        'types': types,
        'transfers': _group_transfers(transfers),
        # types dont les echanges valent moins que le seuil (ServerSettings.transfer_min_value) : non proposes
        'transfers_hidden': hidden,
        'transfers_min_value': min_value,
        # rangements du stock (tournee des echanges du web : ce qui part au stock se pose dans l'un d'eux)
        'storages': [places.lot_place(lot.id) for lot in places.lots.values()
                     if lot.active and lot.lot_type.storage and not lot.is_stock] if transfers else [],
    }


def _add_unit_groups(item_types: list[ItemType], units: defaultdict[str, defaultdict[str, list[tuple[float, Items]]]],
                     rates: dict[tuple[str, str], float], unconfirmed: defaultdict[str, int]) -> None:
    """Type a unites (« Sérum phy », mL) : ses sous-types prevus ensemble, en unites. Chaque item d'un sous-type
    compte pour ses unites (un flacon de 50 mL : 50 unites de meme peremption), sa consommation aussi."""
    groups = {item_type.type for item_type in item_types if item_type.is_unit_group}
    for item_type in item_types:
        if item_type.group_id not in groups:
            continue
        fills = max(1, item_type.fills)
        for place, held in units.get(item_type.type, {}).items():
            units[item_type.group_id][place].extend(unit for unit in held for _ in range(fills))
        for (place, type_id), rate in list(rates.items()):
            if type_id == item_type.type:
                rates[(place, item_type.group_id)] = rates.get((place, item_type.group_id), 0.0) + rate * fills
        unconfirmed[item_type.group_id] += unconfirmed[item_type.type] * fills


def _unit_order(row: dict[str, Any], item_type: ItemType, item_types: list[ItemType]) -> None:
    """Commande d'un type a unites : en items de son sous-type par defaut (sinon celui qui en remplit le plus),
    arrondie a sa taille de paquet. La quantite en unites reste dans `units`."""
    row['unit'] = item_type.unit
    row['is_group'] = True
    order = row['order']
    subtypes = [other for other in item_types if other.group_id == item_type.type]
    if order is None or not subtypes:
        return
    subtype = next((other for other in subtypes if other.type == item_type.default_subtype_id),
                   max(subtypes, key=lambda other: other.fills))
    count = math.ceil(order['quantity'] / max(1, subtype.fills))
    pack = max(1, subtype.default_pack_size)
    order.update({'units': order['quantity'], 'quantity': math.ceil(count / pack) * pack,
                  'subtype': subtype.type, 'subtype_name': subtype.name})


def _merge_group_orders(types: list[dict[str, Any]], item_types: list[ItemType], today: date) -> None:
    """Un parent (« O2 médical ») et ses sous-types (la bouteille d'une marque) ont chacun leur minimum : chacun
    avait sa commande, et la meme bouteille etait commandee deux fois (Hippolyte, 2026-12-09). La commande du parent
    se fait en items de son sous-type commande (_unit_order) et celles des sous-types y comptent deja : une seule
    commande par sous-type, la plus grosse des deux, a la date limite la plus proche. `notes` dit pourquoi."""
    rows = {row['type']: row for row in types}
    by_id = {item_type.type: item_type for item_type in item_types}
    for parent in item_types:
        parent_row = rows.get(parent.type)
        if not parent.is_unit_group or parent_row is None or not parent_row['order'] \
                or not parent_row['order'].get('subtype'):
            continue
        parent_order = parent_row['order']
        ordered = [(item_type, rows[item_type.type]) for item_type in item_types
                   if item_type.group_id == parent.type and item_type.type in rows and rows[item_type.type]['order']]
        if not ordered:
            continue

        def fills(item_type: ItemType) -> int:
            return max(1, item_type.fills) if parent.unit else 1

        chosen = by_id[parent_order['subtype']]
        others = [(item_type, row) for item_type, row in ordered if item_type.type != chosen.type]
        same = next((row for item_type, row in ordered if item_type.type == chosen.type), None)
        # les commandes des autres sous-types arrivent dans le parent : il en faut d'autant moins du sous-type commande
        brought = sum(row['order']['quantity'] * fills(item_type) for item_type, row in others)
        pack = max(1, chosen.default_pack_size)
        count = math.ceil(math.ceil(max(0, parent_order['units'] - brought) / fills(chosen)) / pack) * pack
        for _, row in others:  # elles comptent pour le parent : avant sa date limite
            _pull_order(row['order'], parent_order['before'], today)
            row['order'].setdefault('notes', []).append(f'Compte aussi pour le minimum de {parent.name}.')
        if others:
            names = ', '.join(row['name'] for _, row in others)
            parent_order.setdefault('notes', []).append(
                f"{'La commande' if len(others) == 1 else 'Les commandes'} de {names} "
                f"{'compte' if len(others) == 1 else 'comptent'} dans {parent.name} : "
                + (f'il ne reste que {count} × {chosen.name} à commander.' if count else 'rien de plus à commander.'))
        if same is not None and same['order']['quantity'] >= count:
            # la commande du sous-type suffit aussi pour le parent : c'est elle qui reste
            if count:
                _pull_order(same['order'], parent_order['before'], today)
                same['order'].setdefault('notes', []).append(f'Couvre aussi le minimum de {parent.name}.')
            parent_row['order'] = None
            parent_row['order_with'] = {'type': same['type'], 'name': same['name']}
        elif same is not None:
            # celle du parent est plus grosse : elle couvre aussi le minimum du sous-type
            _pull_order(parent_order, same['order']['before'], today)
            parent_order.update({'quantity': count, 'units': count * fills(chosen) + brought})
            parent_order.setdefault('notes', []).append(
                f"Couvre aussi le minimum de {chosen.name} ({same['order']['quantity']} à commander pour lui seul).")
            same['order'] = None
            same['order_with'] = {'type': parent_row['type'], 'name': parent_row['name']}
        elif count:
            parent_order.update({'quantity': count, 'units': count * fills(chosen) + brought})
        else:
            parent_row['order'] = None
            parent_row['order_with'] = {'type': others[0][1]['type'], 'name': others[0][1]['name']}


def _pull_order(order: dict[str, Any], before: date, today: date) -> None:
    """Avance la date limite d'une commande a `before` si elle est plus proche."""
    if before < order['before']:
        order['before'] = before
        order['urgent'] = before <= today


def _counted_forecast(item_type: ItemType, estimate: int | None, per_day: float, today: date, horizon: int,
                      month_starts: list[date], points: list[date], lead_days: int, weekly: bool,
                      costs: order_size.Costs | None) -> dict[str, Any]:
    """Previsions d'un item compte (counted.py) : pas de peremption, le stock estime baisse au rythme de ce qui en
    sort pour reassortir les lots (comptes aux vérifs)."""
    stock_now = estimate or 0
    minimum = item_type.min_quantity

    def point(day: date) -> dict[str, Any]:
        left = max(0, stock_now - math.floor(per_day * (day - today).days))
        return {'date': day, 'stock': left, 'lots': 0, 'stock_static': stock_now, 'lots_static': 0, 'expiring': 0,
                'lost': 0, 'shortage': max(0, math.floor(per_day * (day - today).days) - stock_now)}

    below = None
    if minimum > 0:
        below = 0.0 if stock_now < minimum else (stock_now - minimum) / per_day if per_day > 0 else None
    order = None
    if below is not None and below <= horizon:
        below_day = today + timedelta(days=int(below))
        rate_month = per_day * DAYS_PER_MONTH
        size = order_size.choose(costs, rate_month, minimum, False)
        left = max(0, stock_now - math.floor(per_day * below))
        pack = max(1, item_type.default_pack_size)
        quantity = math.ceil(max(1, minimum + math.ceil(size['months'] * rate_month) - left) / pack) * pack
        deadline = max(today, below_day - timedelta(days=lead_days))
        order = {'quantity': quantity, 'before': deadline, 'urgent': deadline <= today, 'below_min': below_day,
                 'cover_months': size['months'], 'size_why': size['why'], 'size_options': size['options']}
    return {
        'type': item_type.type, 'name': item_type.name, 'min_quantity': minimum, 'perissable': False,
        'pack_size': item_type.default_pack_size, 'per_month': round(per_day * DAYS_PER_MONTH, 2),
        'stock_per_month': 0.0, 'lots_consumption': [], 'stock_now': stock_now, 'lots_now': 0, 'expired_now': 0,
        'unconfirmed': 0, 'points': [point(day) for day in points],
        'calendar': [{'start': start, 'expiring': {'stock': 0, 'lots': 0, 'sealed': 0},
                      'lost': {'stock': 0, 'lots': 0, 'sealed': 0}} for start in month_starts[:-1]],
        'below_min': today + timedelta(days=int(below)) if below is not None and below <= horizon else None,
        'order': order, 'batches': [], 'counted': True, 'never_counted': estimate is None,
        'weekly': [point(today + timedelta(days=7 * week)) for week in range(horizon // 7 + 1)]
        if weekly and order else None,
    }


def _type_costs(item_type: ItemType, item_types: list[ItemType], costs: dict[str, order_size.Costs]
               ) -> order_size.Costs | None:
    """Achats d'un type ; type a unites (serum phy en mL) : ceux de son sous-type commande (par defaut, sinon celui
    qui en remplit le plus), prix ramene a l'unite."""
    if not item_type.is_unit_group:
        return costs.get(item_type.type)
    subtypes = [other for other in item_types if other.group_id == item_type.type]
    if not subtypes:
        return None
    subtype = next((other for other in subtypes if other.type == item_type.default_subtype_id),
                   max(subtypes, key=lambda other: other.fills))
    found = costs.get(subtype.type)
    if found is None:
        return None
    fills = max(1, subtype.fills) if item_type.unit else 1
    return order_size.Costs(found.shipping, found.supplier, found.price / fills if found.price is not None else None,
                            found.shelf_days)


def _lot_rates(rates: dict[tuple[str, str], float], type_id: str, places: Places) -> dict[str, float]:
    return {place: rate for (place, rate_type), rate in rates.items() if rate_type == type_id and place != 'stock'}


def _type_forecast(item_type: ItemType, by_place: defaultdict[str, list[tuple[float, Items]]], rates: dict[tuple[str, str], float], places: Places, today: date, horizon: int, month_starts: list[date], points: list[date], lead_days: int, unconfirmed: int,
                   weekly: bool = False, costs: order_size.Costs | None = None) -> dict[str, Any]:
    type_id = item_type.type
    lot_rates = _lot_rates(rates, type_id, places)
    stock_rate = rates.get(('stock', type_id), 0.0) + sum(lot_rates.values())

    # tous les lieux ensemble : chaque lot consomme ses propres items, ce qu'il utilise ou perd est remplace depuis le
    # stock (simulate_network) ; un item du stock parti dans un lot peut encore y perimer
    held_limits = {place: [limit for limit, _ in held] for place, held in by_place.items()}
    final, stock_fates, shortages = simulate_network(held_limits, lot_rates, rates.get(('stock', type_id), 0.0),
                                                     horizon)
    lot_units = [(limit, fate, place) for place, limits in held_limits.items() if place != 'stock'
                 for limit, fate in zip(limits, final[place])]  # (limite, sort, lieu)
    stock_limits = held_limits.get('stock', [])
    stock_final = final.get('stock', [])  # sort de chaque item du stock, ou qu'il finisse ; stock_fates : sa sortie

    stock_now = sum(1 for limit in stock_limits if limit > 0)
    lots_now = sum(1 for limit, _, _ in lot_units if limit > 0)
    expired_now = sum(1 for limit in stock_limits if limit <= 0) + sum(1 for limit, _, _ in lot_units if limit <= 0)

    def in_window(value: float, start: float, stop: float) -> bool:
        return start < value <= stop

    def point(day: date) -> dict[str, Any]:
        when = (day - today).days
        stock = sum(1 for limit, fate in zip(stock_limits, stock_fates) if present_at(fate, limit, when))
        missing = sum(1 for at in shortages if at <= when)
        return {
            'date': day,
            'stock': stock,
            'lots': max(0, lots_now - missing),
            'stock_static': sum(1 for limit in stock_limits if limit > when),
            'lots_static': sum(1 for limit, _, _ in lot_units if limit > when),
            'expiring': sum(1 for limit in stock_limits if in_window(limit, 0, when))
                        + sum(1 for limit, _, _ in lot_units if in_window(limit, 0, when)),
            'lost': sum(1 for fate in stock_final if fate[0] == 'lost' and in_window(fate[1], 0, when))
                    + sum(1 for _, fate, _ in lot_units if fate[0] == 'lost' and in_window(fate[1], 0, when)),
            'shortage': missing,
        }

    projection = [point(day) for day in points]

    calendar_months = []
    for index in range(len(month_starts) - 1):
        start = (month_starts[index] - today).days
        stop = (month_starts[index + 1] - today).days
        expiring = {'stock': 0, 'lots': 0, 'sealed': 0}
        lost = {'stock': 0, 'lots': 0, 'sealed': 0}
        for limit, fate in zip(stock_limits, stock_final):
            if start < limit <= stop:
                expiring['stock'] += 1
                if fate[0] == 'lost':
                    lost['stock'] += 1
        for limit, fate, place in lot_units:
            if start < limit <= stop:
                key = 'sealed' if places.sealed(place) else 'lots'
                expiring[key] += 1
                if fate[0] == 'lost':
                    lost[key] += 1
        calendar_months.append({'start': month_starts[index], 'expiring': expiring, 'lost': lost})

    # passage sous le minimum et commande suggeree
    below = None
    minimum = item_type.min_quantity
    if minimum > 0:
        departures = sorted(
            max(fate[1], 0.0) for limit, fate in zip(stock_limits, stock_fates) if limit > 0 and fate[0] != 'kept'
        )
        count = stock_now
        if count < minimum:
            below = 0.0
        else:
            for when in departures:
                count -= 1
                if count < minimum:
                    below = when
                    break
    order = None
    if below is not None and below <= horizon:
        below_day = today + timedelta(days=int(below))
        rate_month = stock_rate * DAYS_PER_MONTH
        left = sum(1 for limit, fate in zip(stock_limits, stock_fates) if present_at(fate, limit, below))
        # minimum + N mois de consommation (order_size : le moins cher entre port, perimes et stock qui dort)
        size = order_size.choose(costs, rate_month, minimum, item_type.perissable)
        quantity = max(1, minimum + math.ceil(size['months'] * rate_month) - left)
        pack = 1 if item_type.is_unit_group else max(1, item_type.default_pack_size)  # type a unites : voir _unit_order
        quantity = math.ceil(quantity / pack) * pack
        deadline = max(today, below_day - timedelta(days=lead_days))
        order = {'quantity': quantity, 'before': deadline, 'urgent': deadline <= today, 'below_min': below_day,
                 'cover_months': size['months'], 'size_why': size['why'], 'size_options': size['options']}

    lots = [
        {**places.describe(place), 'per_month': round(rate * DAYS_PER_MONTH, 2)}
        for place, rate in sorted(lot_rates.items(), key=lambda pair: -pair[1])
    ]
    batches: defaultdict[tuple[date | None, str], dict[str, int]] = defaultdict(lambda: {'count': 0, 'used': 0, 'lost': 0})
    for place, held in by_place.items():
        for (limit, item), fate in zip(held, final[place]):
            batch = batches[(item.pack.peremption, place)]
            batch['count'] += 1
            if fate[0] in ('used', 'lost') and limit > 0:
                batch[fate[0]] += 1
    detail = [
        {'peremption': peremption, **places.describe(place), **values}
        for (peremption, place), values in sorted(
            batches.items(), key=lambda pair: (pair[0][0] or date.max, places.describe(pair[0][1])['path'])
        )
    ]

    return {
        'type': type_id,
        'name': item_type.name,
        'min_quantity': minimum,
        'perissable': item_type.perissable,
        'pack_size': item_type.default_pack_size,
        'per_month': round(stock_rate * DAYS_PER_MONTH, 2),
        'stock_per_month': round(rates.get(('stock', type_id), 0.0) * DAYS_PER_MONTH, 2),
        'lots_consumption': lots,
        'stock_now': stock_now,
        'lots_now': lots_now,
        'expired_now': expired_now,
        'unconfirmed': unconfirmed,
        'points': projection,
        'calendar': calendar_months,
        'below_min': today + timedelta(days=int(below)) if below is not None and below <= horizon else None,
        'order': order,
        'batches': detail,
        # detail d'une recommandation de commande : semaine par semaine jusqu'a l'horizon
        'weekly': [point(today + timedelta(days=7 * week)) for week in range(horizon // 7 + 1)]
        if weekly and order else None,
    }


def _place_demands(held: dict[str, list[float]], lot_rates: dict[str, float], stock_rate: float, horizon: int,
                   waiting: bool) -> dict[str, list[float]]:
    """Utilisations a venir de chaque lieu (triees), pour un modele par lieu : un lot utilise les siens, et chaque
    utilisation d'un lot est remplacee depuis le stock, qui sert donc aussi celles de ses lots.

    waiting=False : l'item du stock compte comme utilise des qu'il part dans le lot (l'ancien modele).
    waiting=True : il attend son tour dans le lot, apres les N items qui y sont deja ; seules les utilisations du lot
    au-dela des N premieres comptent pour le stock."""
    demands: dict[str, list[float]] = {}
    stock = demand_times(stock_rate, horizon) if waiting else demand_times(stock_rate + sum(lot_rates.values()), horizon)
    for place in set(held) | set(lot_rates):
        if place != 'stock':
            demands[place] = demand_times(lot_rates.get(place, 0.0), horizon)
            if waiting:
                stock += demands[place][len(held.get(place, [])):]
    demands['stock'] = sorted(stock)
    return demands


def plan_transfers(held: dict[str, list[float]], lot_rates: dict[str, float], stock_rate: float, horizon: int,
                   sealed: set[str]) -> list[list[Move]]:
    """Echanges qui evitent le plus de pertes, avec le moins de deplacements possible.

    `held` : limites triees par lieu. Retourne des cycles de deplacements (lieu, item, lieu d'arrivee), l'item etant
    (lieu d'origine, indice dans held) : chaque cycle garde le meme nombre d'items dans chaque lieu (A -> B et B -> A
    pour un echange simple, A -> B -> C -> A parfois).

    Le reassort tel qu'il se fait (le stock donne toujours son plus ancien, qui vit ensuite dans le lot jusqu'a son
    tour) ne rentre pas dans un flot. Le flot donne donc l'optimum global (_flow_transfers) de deux modeles par lieu
    (_place_demands : l'item du stock compte comme utilise des qu'il part dans un lot, ou seulement a son tour dans le
    lot), et chaque proposition est jugee par simulate_network, qui simule le reassort : les cycles qui n'y evitent
    aucune perte sont retires. L'ancien calcul echange par echange (_swap_transfers) reste en concurrence. On garde
    la proposition qui perd le moins dans la simulation, puis celle qui deplace le moins d'items.
    """

    def lost_with(chosen: list[list[Move]]) -> int:
        return losses(simulate_network(after_moves(held, chosen), lot_rates, stock_rate, horizon)[0])

    baseline = lost_with([])
    if not baseline:
        return []
    demands = _place_demands(held, lot_rates, stock_rate, horizon, waiting=False)
    waiting = _place_demands(held, lot_rates, stock_rate, horizon, waiting=True)
    best: tuple[int, int, list[list[Move]]] = (baseline, 0, [])
    for cycles, prune in ((_flow_transfers(held, demands, horizon, sealed), True),
                          (_flow_transfers(held, waiting, horizon, sealed), True),
                          (_swap_transfers(held, demands, horizon, sealed), False)):
        value = lost_with(cycles)
        for cycle in sorted(cycles, key=len, reverse=True) if prune else []:
            trial = [other for other in cycles if other is not cycle]
            trial_value = lost_with(trial)
            if trial_value <= value:
                cycles, value = trial, trial_value
        candidate = (value, sum(len(cycle) for cycle in cycles), cycles)
        if candidate[:2] < best[:2]:
            best = candidate
    return best[2]


def _flow_transfers(held: dict[str, list[float]], demands: dict[str, list[float]], horizon: int, sealed: set[str]
                    ) -> list[list[Move]]:
    """Optimum global du modele par lieu, par un flot max a cout min.

    Chaque item va dans un lieu (autant d'items qu'avant dans chaque lieu) ; il est sauve s'il sert une utilisation
    de ce lieu avant sa date, chaque lieu servant ses utilisations du plus ancien au plus recent. Le flot sauve le
    plus d'items possible, puis deplace le moins d'items possible. Un lieu scelle ne recoit un item qu'en remplacement
    de ce qu'on en sort, jamais pour qu'il y serve.

    Graphe : source -> classe (items d'un lieu et d'une meme limite) -> place dans un lieu -> puits (autant de places
    que d'items dans le lieu). Une classe reste sur place (cout 0) ou sort (cout 1 en sortant, 1 en entrant) ; un item
    a risque qui sert une utilisation rapporte `reward`. Les utilisations d'un lieu sont une chaine (l'entree « k »
    sert l'une des k premieres) et les items deplaces aussi (un item plus frais sert tout ce que sert un plus ancien) :
    le graphe reste petit.
    """
    places = sorted(demands)
    classes: defaultdict[tuple[str, float], list[int]] = defaultdict(list)  # (lieu, limite) -> indices des items
    for place, limits in held.items():
        for index, limit in enumerate(limits):
            classes[(place, limit)].append(index)
    reward = 2 * sum(len(limits) for limits in held.values()) + 1  # un item sauve vaut plus que tous les deplacements

    def risky(limit: float) -> bool:
        return 0 < limit <= horizon

    flow = MinCostFlow()
    source, sink, out = flow.node(), flow.node(), flow.node()
    seats: dict[str, int] = {}
    fill: dict[str, int] = {}
    for place in places:
        seats[place], fill[place] = flow.node(), flow.node()
        flow.edge(seats[place], sink, len(held.get(place, [])), 0)
        flow.edge(fill[place], seats[place], INFINITE, 0)
        flow.edge(out, fill[place], INFINITE, 1)
    open_places = [place for place in places if place not in sealed]
    limits = sorted({limit for _, limit in classes if risky(limit)})
    counts: defaultdict[str, set[int]] = defaultdict(set)
    for place, limit in classes:
        if risky(limit):
            counts[place].add(bisect_left(demands[place], limit))
    for place in open_places:
        counts[place].update(bisect_left(demands[place], limit) for limit in limits)
    chains: dict[str, dict[int, int]] = {}
    for place, place_counts in counts.items():
        chains[place] = {}
        previous, previous_count = None, 0
        for count in sorted(place_counts - {0}):
            node = flow.node()
            flow.edge(node, seats[place], count - previous_count, 0)
            if previous is not None:
                flow.edge(node, previous, INFINITE, 0)
            chains[place][count] = node
            previous, previous_count = node, count
    moving: dict[float, int] = {}
    linked: dict[str, int] = {}
    previous = None
    for limit in limits:
        node = moving[limit] = flow.node()
        if previous is not None:
            flow.edge(node, previous, INFINITE, 0)
        for place in open_places:
            count = bisect_left(demands[place], limit)
            if count > linked.get(place, 0):
                flow.edge(node, chains[place][count], INFINITE, 1 - reward)
                linked[place] = count
        previous = node
    class_nodes: list[tuple[str, list[int], int]] = []
    for (origin, limit), indices in classes.items():
        node = flow.node()
        flow.edge(source, node, len(indices), 0)
        flow.edge(node, fill[origin], INFINITE, 0)
        if risky(limit):
            if count := bisect_left(demands[origin], limit):
                flow.edge(node, chains[origin][count], INFINITE, -reward)
            flow.edge(node, moving[limit], INFINITE, 1)
        if limit > 0:
            flow.edge(node, out, INFINITE, 1)
        class_nodes.append((origin, indices, node))
    flow.run(source, sink)

    # chaque item suit un chemin du flot jusqu'a sa place : deplace s'il passe par la sortie
    place_of = {node: place for place, node in seats.items()}
    leaving = {out, *moving.values()}
    remaining = flow.flows()
    pending: defaultdict[str, list[tuple[int, str]]] = defaultdict(list)
    for origin, indices, node in class_nodes:
        for index in indices:
            current, moved = node, False
            while current not in place_of:
                edge = next(edge for edge in flow.forward(current) if remaining[edge] > 0)
                remaining[edge] -= 1
                current = flow.target[edge]
                moved = moved or current in leaving
            if moved and place_of[current] != origin:
                pending[origin].append((index, place_of[current]))

    # deplacements en cycles simples, les plus courts possible
    cycles: list[list[Move]] = []
    for start in places:
        while pending[start]:
            path: list[Move] = []
            position: dict[str, int] = {}
            place = start
            while True:
                position[place] = len(path)
                moves = pending[place]
                pick = max(range(len(moves)), key=lambda pick: position.get(moves[pick][1], -1))
                index, target = moves.pop(pick)
                path.append((place, (place, index), target))
                if target not in position:
                    place = target
                    continue
                cut = position[target]
                cycles.append(path[cut:])
                path = path[:cut]
                position = {other: at for other, at in position.items() if at < cut}
                if not path:
                    break
                place = target
    return cycles


def _swap_transfers(held: dict[str, list[float]], demands: dict[str, list[float]], horizon: int, sealed: set[str]
                    ) -> list[list[Move]]:
    """Ancien calcul, echange par echange : l'item a risque le plus ancien part la ou l'echange avec le plus frais
    du lieu d'arrivee evite le plus de pertes (puis la ou l'on consomme le plus)."""
    places = {place: [(limit, (place, index)) for index, limit in enumerate(limits)] for place, limits in held.items()}
    destinations = [place for place in demands if demands[place] and place not in sealed]

    def lost(place: str, units: list[tuple[float, Unit]]) -> int:
        return lost_count([limit for limit, _ in units], demands.get(place, []), horizon)

    def at_risk() -> list[tuple[float, str, Unit]]:
        risky = []
        for place, units in places.items():
            fates, _ = simulate([limit for limit, _ in units], demands.get(place, []), horizon)
            risky += [(limit, place, unit) for (limit, unit), (fate, when) in zip(units, fates)
                      if fate == 'lost' and when > 0]
        return sorted(risky)

    swaps: list[list[Move]] = []
    done: set[Unit] = set()
    while True:
        best = None
        for limit, source, unit in at_risk():
            if unit in done:
                continue
            for target in destinations:
                if target == source or not places.get(target):
                    continue
                back_limit, back = places[target][-1]  # le plus frais du lieu d'arrivee
                if back_limit <= limit:
                    continue
                source_after = sorted([entry for entry in places[source] if entry[1] != unit] + [(back_limit, back)])
                target_after = sorted([entry for entry in places[target] if entry[1] != back] + [(limit, unit)])
                gain = (lost(source, places[source]) + lost(target, places[target])
                        - lost(source, source_after) - lost(target, target_after))
                if gain > 0 and (best is None or (gain, len(demands[target])) > best[0]):
                    best = ((gain, len(demands[target])), source, target, unit, back, source_after, target_after)
            if best is not None:
                break
            done.add(unit)
        if best is None:
            return swaps
        _, source, target, unit, back, source_after, target_after = best
        places[source], places[target] = source_after, target_after
        done.update({unit, back})
        swaps.append([(source, unit, target), (target, back, source)])


def after_moves(held: dict[str, list[float]], cycles: list[list[Move]]) -> dict[str, list[float]]:
    """Limites triees de chaque lieu une fois les cycles faits, dans l'ordre."""
    moved = {unit: target for cycle in cycles for _, unit, target in cycle}
    result: defaultdict[str, list[float]] = defaultdict(list)
    for place, limits in held.items():
        result.setdefault(place, [])  # un lieu vide reste dans le resultat
        for index, limit in enumerate(limits):
            result[moved.get((place, index), place)].append(limit)
    for limits in result.values():
        limits.sort()
    return dict(result)


def _transfers(item_type: ItemType, by_place: dict[str, list[tuple[float, Items]]],
               rates: dict[tuple[str, str], float], places: Places, today: date, horizon: int) -> list[dict[str, Any]]:
    """Echanges qui evitent des pertes (plan_transfers), en gestes : chaque cycle devient des echanges deux a deux
    autour du lieu de son item le plus ancien (A -> B -> C -> A : A <-> B puis A <-> C). Un type a unites n'en a pas :
    ses sous-types (les flacons) ont les leurs."""
    if item_type.is_unit_group:
        return []
    type_id = item_type.type
    lot_rates = _lot_rates(rates, type_id, places)
    stock_rate = rates.get(('stock', type_id), 0.0)
    held = {place: [limit for limit, _ in units] for place, units in by_place.items()}
    sealed = {place for place in set(held) | set(lot_rates) if places.sealed(place)}
    cycles = plan_transfers(held, lot_rates, stock_rate, horizon, sealed)
    if not cycles:
        return []
    final = after_moves(held, cycles)
    # items que ces echanges evitent de jeter (meme simulation que plan_transfers) : leur valeur decide s'ils valent
    # le deplacement (seuil des reglages du serveur, voir forecast)
    saved = (losses(simulate_network(held, lot_rates, stock_rate, horizon)[0])
             - losses(simulate_network(final, lot_rates, stock_rate, horizon)[0]))
    # rangement du stock ou ranger ce qui part au stock : le dernier ou ce type a ete range (comme une reception)
    storage = None
    if any(target == 'stock' for cycle in cycles for _, _, target in cycle):
        from .services import last_storage
        storage = last_storage(item_type)
    demands = _place_demands(held, lot_rates, stock_rate, horizon, waiting=False)

    def limit_of(unit: Unit) -> float:
        return held[unit[0]][unit[1]]

    def deadline(place: str, limit: float) -> int | None:
        """Dernier jour ou l'item peut arriver dans `place` et y servir avant sa date (14 jours de marge si possible)."""
        if not 0 < limit <= horizon:
            return None
        remaining = list(final.get(place, []))
        remaining.remove(limit)
        day = latest_arrival(remaining, demands.get(place, []), limit - TRANSFER_MARGIN_DAYS)
        return day if day is not None else latest_arrival(remaining, demands.get(place, []), limit)

    suggestions: list[dict[str, Any]] = []
    for cycle in cycles:
        first = min(range(len(cycle)), key=lambda step: limit_of(cycle[step][1]))
        cycle = cycle[first:] + cycle[:first]  # on commence par sortir le plus ancien, la ou il perimerait
        days = [day for _, unit, target in cycle if (day := deadline(target, limit_of(unit))) is not None]
        before = today + timedelta(days=min(days, default=0))
        pivot = cycle[0][0]
        for step in range(1, len(cycle)):
            (_, take_unit, _), (target, back_unit, _) = cycle[step - 1], cycle[step]
            take, back = by_place[take_unit[0]][take_unit[1]][1], by_place[back_unit[0]][back_unit[1]][1]
            suggestions.append({
                'source': pivot, 'target': target, 'type': type_id, 'type_name': item_type.name,
                'take': take.iid, 'take_peremption': take.pack.peremption, 'take_lot': take.location_id,
                'back': back.iid, 'back_peremption': back.pack.peremption, 'back_lot': back.location_id,
                'saved': saved, 'storage': storage,
                'older': len(cycle) == 2 and limit_of(take_unit) < limit_of(back_unit),
                'before': before, 'order': len(suggestions), 'places': places,
            })
    return suggestions


def _place_words(place: dict[str, Any]) -> tuple[str, str]:
    """(« dans le stock », « du stock ») ou (« dans « Sac de soin » », « de « Sac de soin » »)."""
    if place['id'] is None:
        return 'dans le stock', 'du stock'
    return f"dans « {place['name']} »", f"de « {place['name']} »"


def _transfer_wording(source: dict[str, Any], move: dict[str, Any]) -> dict[str, Any]:
    """Un echange en clair, dans l'ordre des gestes, avec sa raison : l'item qui perimerait sans servir dans son lieu
    part la ou il sera utilise avant (le stock sert toujours les dates les plus proches d'abord), et le plus frais de
    ce lieu prend sa place pour que le lot reste complet."""
    count = len(move['take'])
    name = move['type_name']
    in_source, from_source = _place_words(source)
    in_target, from_target = _place_words(move['target'])

    def day(value: date | None) -> str:
        return value.strftime('%d/%m/%Y') if value else 'sans date'

    many = count > 1
    return {
        'steps': [
            f"Sortir {from_source} {count} {name} (périme le {day(move['take_peremption'])}), "
            f"à ranger {in_target}.",
            f"Prendre {from_target} {count} {name} (périme le {day(move['back_peremption'])}), "
            f"à mettre {in_source} à la place.",
        ],
        'reason': (f"Pourquoi : {in_source}, {'ces items périmeraient' if many else 'cet item périmerait'} sans servir ; "
                   f"{in_target}, {'ils seront utilisés avant leur date' if many else 'il sera utilisé avant sa date'}. "
                   f"Le plus récent prend sa place, le contenu reste complet.") if move['older'] else
                  ("Pourquoi : cet échange fait partie d'une rotation entre plusieurs lieux pour qu'aucun item ne "
                   "périme sans servir ; faire les échanges de ce lieu dans l'ordre. Le contenu reste complet."),
    }


def _group_transfers(suggestions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Echanges regroupes par lieu a ouvrir, puis par (type, lieu d'arrivee, dates)."""
    groups: dict[str, dict[str, Any]] = {}
    for suggestion in suggestions:
        places = suggestion['places']
        group = groups.setdefault(suggestion['source'], {'source': places.describe(suggestion['source']),
                                                         'before': suggestion['before'], 'moves': {}})
        group['before'] = min(group['before'], suggestion['before'])
        key = (suggestion['type'], suggestion['target'], suggestion['take_peremption'], suggestion['back_peremption'])
        move = group['moves'].setdefault(key, {
            'type': suggestion['type'], 'type_name': suggestion['type_name'],
            'target': places.describe(suggestion['target']),
            'take': [], 'take_peremption': suggestion['take_peremption'],
            'back': [], 'back_peremption': suggestion['back_peremption'],
            'before': suggestion['before'], 'older': suggestion['older'], 'order': suggestion['order'],
            # ou est chaque item aujourd'hui (le rangement pour le stock) : la tournee des echanges du web va le
            # chercher la ou il est ; storage : rangement ou ranger ce qui part au stock ; value : ce que les
            # echanges de ce type evitent de jeter (euros, None sans prix connu)
            'where': {}, 'storage': places.lot_place(suggestion['storage']) if suggestion['storage'] else None,
            'value': suggestion.get('value'),
        })
        move['take'].append(suggestion['take'])
        move['back'].append(suggestion['back'])
        move['where'][suggestion['take']] = places.lot_place(suggestion['take_lot'])
        move['where'][suggestion['back']] = places.lot_place(suggestion['back_lot'])
        move['before'] = min(move['before'], suggestion['before'])
    result = []
    for group in sorted(groups.values(), key=lambda group: (group['before'], group['source']['path'])):
        group['moves'] = sorted(group['moves'].values(),
                                key=lambda move: (move['before'], move['type_name'], move['order']))
        for move in group['moves']:
            move.update(_transfer_wording(group['source'], move))
            del move['older'], move['order']
        group['count'] = sum(len(move['take']) for move in group['moves'])
        result.append(group)
    return result
