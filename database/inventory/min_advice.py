# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          min_advice.py
#       -\-    _|__
#        |\___/  . \        Created on 03 Dec. 2026 at 01:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Minimum en stock recommande de chaque type d'item, tire de la consommation mesuree (Hippolyte, 2026-12-03) : ne
jamais tomber en rade, avec une marge de secours en cas de surcharge operationnelle. Chaque recommandation dit ses
raisons, chiffre par chiffre (« Pourquoi ce minimum ? », web et poste : les phrases sont faites ici).

Le minimum est ce qui reste en stock (hors lots) quand la commande arrive : les previsions font commander
ORDER_LEAD_DAYS jours avant de passer dessous (forecast._type_forecast). Il doit donc couvrir :

1. le retard de livraison : si le fournisseur livre en plus de jours que l'avance de commande, ce qui part pendant les
   jours en trop (consommation moyenne) ;
2. les aleas de consommation pendant la livraison : la consommation varie d'une semaine a l'autre (ecart type des
   semaines de l'historique), Z (1,65) ecarts types suffisent 95 fois sur 100 ;
3. la marge de secours : SURGE_MONTHS mois de consommation moyenne en plus (Hippolyte : au moins 3 mois), pour une
   surcharge operationnelle (grand evenement, plusieurs interventions lourdes de suite) ;

et jamais moins que de quoi refaire en entier le lot qui en contient le plus (4.), meme pour un type peu utilise.
Minimum = max(4., 1. + 2. + 3.), arrondi a l'unite superieure.
"""

from __future__ import annotations

import math
import statistics
from collections import defaultdict
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from django.db.models import Min, Q
from django.utils import timezone

from .journal import plural
from .models import CountKind, CountMovement, ItemMovement, ItemType, Lots, MovementKind, Verifs, qrprotec_setting

if TYPE_CHECKING:
    from datetime import date

Z = 1.65  # 95 % des semaines
SURGE_MONTHS = 3  # marge de secours : 3 mois de consommation en plus (Hippolyte, 2026-12-03)
MIN_WEEKS = 8  # historique plus court : recommandation a revoir
DAYS_PER_MONTH = 30.44
LOW_RATIO = 0.9  # minimum actuel sous 90 % du recommande : a relever
HIGH_RATIO = 1.5  # au-dessus de 150 % (et 3 items de plus) : immobilise du stock pour rien


def _number(value: float) -> str:
    """1 decimale au plus, virgule francaise (« 2,5 », « 12 »)."""
    rounded = round(value, 1)
    text = str(int(rounded)) if rounded == int(rounded) else str(rounded)
    return text.replace('.', ',')


def weekly_uses(type_ids: set[str], groups: dict[str, tuple[str, int]], weeks: int, today: date
                ) -> dict[str, list[int]]:
    """{type: [utilises par semaine]} des `weeks` dernieres semaines pleines (la plus ancienne d'abord), d'apres les
    utilisations non annulees du journal. Un sous-type compte aussi dans son type parent (groups : {sous-type: (parent,
    unites par item)})."""
    end = today - timedelta(days=today.weekday())  # lundi de cette semaine, exclue (pas finie)
    start = end - timedelta(days=7 * weeks)
    counts: defaultdict[str, list[int]] = defaultdict(lambda: [0] * weeks)
    moves = ItemMovement.objects.filter(kind=MovementKind.USED, cancelled__isnull=True, at__date__gte=start,
                                        at__date__lt=end)
    for type_id, at in moves.values_list('item_type_id', 'at'):
        index = (timezone.localtime(at).date() - start).days // 7
        if not 0 <= index < weeks:
            continue
        if type_id in type_ids:
            counts[type_id][index] += 1
        group = groups.get(type_id)
        if group and group[0] in type_ids:
            counts[group[0]][index] += group[1]
    # items comptes : la baisse du compte d'un lot d'une vérif a l'autre (counted.py)
    used = CountMovement.objects.filter(kind=CountKind.USED, lot__isnull=False, at__date__gte=start, at__date__lt=end,
                                        item_type_id__in=type_ids)
    for type_id, at, delta in used.values_list('item_type_id', 'at', 'delta'):
        index = (timezone.localtime(at).date() - start).days // 7
        if 0 <= index < weeks:
            counts[type_id][index] += -delta
    return {type_id: counts[type_id] for type_id in type_ids}


def biggest_lots() -> dict[str, tuple[int, str]]:
    """{type: (quantite, nom du lot)} : le lot actif qui en attend le plus (attendus non facultatifs, contenu propre
    compris ; un type a unites en unites, sous-types attendus compris)."""
    from . import services
    lots = list(Lots.objects.select_related('lot_type').filter(active=True, lot_type__storage=False))
    preload = services.LotPreload(lots)
    fills = {row.type: (row.group_id, max(1, row.fills)) for row in ItemType.objects.filter(group__isnull=False)
             .only('type', 'group_id', 'fills')}
    best: dict[str, tuple[int, str]] = {}
    for lot in lots:
        need: defaultdict[str, int] = defaultdict(int)
        for requirement in services.lot_requirements(lot, preload):
            if requirement.optional or not (requirement.item_type.physical or requirement.item_type.counted):
                continue
            need[requirement.item_type_id] += requirement.quantity
            group = fills.get(requirement.item_type_id)
            if group and group[0]:
                need[group[0]] += requirement.quantity * group[1]
        for type_id, quantity in need.items():
            if quantity > best.get(type_id, (0, ''))[0]:
                best[type_id] = (quantity, lot.name)
    return best


def delivery_days(today: date) -> tuple[dict[str, tuple[int, str]], tuple[int, str]]:
    """Delai de livraison de chaque type en jours calendaires : ({type: (jours, explication)}, valeur par defaut). Le
    fournisseur le moins cher de l'annee (celui des suggestions de commande) et son delai median en jours ouvres."""
    from . import purchases
    from .holidays_fr import add_business_days
    orders = purchases.load_orders()
    measured = purchases.delays(orders)
    by_type: dict[str, tuple[int, str]] = {}
    for type_id, prices in purchases.type_prices(orders).items():
        best = prices.best(today)
        delay = purchases.estimate_delay(best[3], measured)
        days = (add_business_days(today, delay.days) - today).days
        by_type[type_id] = (days, f"{best[4]} livre en {delay.text(best[4])}")
    default = purchases.estimate_delay(-1, measured)
    days = (add_business_days(today, default.days) - today).days
    text = ('aucun achat enregistré pour ce type, délai ' +
            (f'médian de tous les fournisseurs ({plural(default.days, "jour ouvré", "jours ouvrés")})'
             if default.basis == 'all' else f'par défaut ({plural(default.days, "jour ouvré", "jours ouvrés")})'))
    return by_type, (days, text)


def history_weeks(today: date) -> int:
    """Semaines pleines d'historique : celles des previsions (FORECAST_HISTORY_MONTHS), pas avant la premiere verif."""
    months = qrprotec_setting('FORECAST_HISTORY_MONTHS')
    weeks = int(months * DAYS_PER_MONTH // 7)
    first = Verifs.objects.aggregate(first=Min('datetime'))['first']
    if first is None:
        return 0
    monday = today - timedelta(days=today.weekday())
    since = (monday - timezone.localtime(first).date()).days // 7
    return max(0, min(weeks, since))


def advise(today: date | None = None) -> dict[str, Any]:
    """Minimum recommande de chaque type d'item physique non archive (sauf les sous-types, comptes dans leur parent),
    avec ses raisons. status : 'low' (minimum actuel trop bas : risque de rupture), 'high' (trop haut : du stock
    immobilise, qui peut perimer), 'ok', 'ignored' (hausse ou baisse ignoree par le TECH, `direction`
    dit laquelle), ou 'none' (rien a recommander, pas de minimum)."""
    today = today or timezone.localdate()
    lead_days = qrprotec_setting('ORDER_LEAD_DAYS')
    item_types = list(ItemType.objects.filter(Q(physical=True) | Q(counted=True), archived=False).order_by('name'))
    by_id = {item_type.type: item_type for item_type in item_types}
    unit_groups = {item_type.type for item_type in item_types if item_type.unit}
    parents = {item_type.type for item_type in item_types if item_type.is_unit_group}
    groups: dict[str, tuple[str, int]] = {}
    for item_type in item_types:
        if item_type.group_id:
            # sous-type d'un type a unites : ses unites ; d'un parent sans unite (Bandes) : 1
            groups[item_type.type] = (item_type.group_id,
                                      max(1, item_type.fills) if item_type.group_id in unit_groups else 1)
    # un sous-type est compte dans son parent, avec ou sans unite : le minimum se recommande sur le parent seul (sinon
    # « O2 médical » et sa bouteille d'une marque avaient chacun le leur, et deux commandes ; Hippolyte, 2026-12-09)
    shown = [item_type for item_type in item_types if item_type.group_id not in parents]
    weeks = history_weeks(today)
    uses = weekly_uses({item_type.type for item_type in shown}, groups, weeks, today) if weeks else {}
    biggest = biggest_lots()
    delays, default_delay = delivery_days(today)
    rows = []
    for item_type in shown:
        row = _advice(item_type, uses.get(item_type.type, []), weeks, biggest.get(item_type.type),
                      delays.get(item_type.type, default_delay), lead_days)
        if row['ignored']:
            row['status'] = 'ignored'  # recommandation ignoree : repliee avec les minimums adaptes, plus une tache
        rows.append(row)
    return {'weeks': weeks, 'lead_days': lead_days, 'z': Z, 'surge_months': SURGE_MONTHS, 'types': rows,
            'low': sum(1 for row in rows if row['status'] == 'low'),
            'high': sum(1 for row in rows if row['status'] == 'high')}


def _advice(item_type: ItemType, weekly: list[int], weeks: int, biggest: tuple[int, str] | None,
            delay: tuple[int, str], lead_days: int) -> dict[str, Any]:
    unit = f' {item_type.unit}' if item_type.unit else ''
    mean = sum(weekly) / weeks if weeks else 0.0
    spread = statistics.stdev(weekly) if len(weekly) >= 2 else 0.0
    delivery, delay_text = delay
    reasons = []

    gap_days = max(0, delivery - lead_days)
    gap = gap_days * mean / 7
    if mean > 0:
        if gap_days:
            text = (f"Livraison en {plural(delivery, 'jour')} ({delay_text}), alors qu'on commande "
                    f"{plural(lead_days, 'jour')} avant de passer sous le minimum : pendant les {gap_days} jours en "
                    f"trop, il part {_number(gap)}{unit} en moyenne.")
        else:
            text = (f"Livraison en {plural(delivery, 'jour')} ({delay_text}) : la commande part "
                    f"{plural(lead_days, 'jour')} avant de passer sous le minimum, elle arrive à temps en moyenne.")
        reasons.append({'key': 'delay', 'label': 'Retard de livraison', 'value': round(gap, 1), 'text': text})

        safety = Z * spread * math.sqrt(max(delivery, 1) / 7)
        low, high = min(weekly), max(weekly)
        text = (f"La consommation varie d'une semaine à l'autre : de {_number(low)} à {_number(high)}{unit} "
                f"(moyenne {_number(mean)}, écart type {_number(spread)}, sur {plural(weeks, 'semaine')}). Pour "
                f"tenir 95 fois sur 100 pendant les {plural(delivery, 'jour')} de livraison : "
                f"{_number(Z)} × {_number(spread)} × √({delivery}/7) = {_number(safety)}{unit}.")
        reasons.append({'key': 'spread', 'label': 'Aléas de consommation', 'value': round(safety, 1), 'text': text})

        per_month = mean / 7 * DAYS_PER_MONTH
        surge = SURGE_MONTHS * per_month
        text = (f"Marge de secours pour une surcharge opérationnelle (grand évènement, interventions lourdes à la "
                f"suite) : {SURGE_MONTHS} mois de consommation moyenne en plus, "
                f"{SURGE_MONTHS} × {_number(per_month)} par mois = {_number(surge)}{unit}.")
        reasons.append({'key': 'surge', 'label': 'Marge de secours', 'value': round(surge, 1), 'text': text})
        total = math.ceil(round(gap + safety + surge, 6))
    else:
        total = 0
        reasons.append({'key': 'unused', 'label': 'Consommation', 'value': 0,
                        'text': (f"Aucun utilisé sur {plural(weeks, 'semaine')} d'historique."
                                 if weeks else "Pas encore d'historique de consommation.")})

    floor = biggest[0] if biggest else 0
    if biggest:
        reasons.append({'key': 'refill', 'label': 'Refaire un lot', 'value': floor,
                        'text': (f"De quoi refaire en entier le lot qui en contient le plus : {biggest[1]} "
                                 f"({floor}{unit}).")})
    recommended = max(floor, total)
    decided = 'refill' if biggest and floor >= total else 'sum'
    for reason in reasons:
        reason['decides'] = (reason['key'] == 'refill') if decided == 'refill' else reason['key'] != 'refill'

    current = item_type.min_quantity
    if recommended == 0 and current == 0:
        status = 'none'
    elif current < recommended * LOW_RATIO or (current < recommended and recommended - current >= 2):
        status = 'low'
    elif current > recommended * HIGH_RATIO and current - recommended >= 3:
        status = 'high'
    else:
        status = 'ok'
    # « Ignorer la valeur recommandée » (Hippolyte, 2026-12-05) : une hausse ignoree revient des que la
    # recommandation depasse la valeur ignoree ; une baisse ignoree ne revient que changee en hausse
    ignored = ((status == 'low' and item_type.min_ignored_kind == 'low' and item_type.min_ignored_value is not None
                and recommended <= item_type.min_ignored_value)
               or (status == 'high' and item_type.min_ignored_kind == 'high'))
    direction = status if status in ('low', 'high') else ''

    if mean > 0 and decided == 'sum':
        summary = (f"{recommended}{unit} : retard de livraison, aléas et marge de secours"
                   + (f", plus que pour refaire {biggest[1]} ({floor})" if biggest else ''))
    elif biggest:
        summary = (f"{recommended}{unit} : de quoi refaire {biggest[1]}"
                   + (' (peu utilisé, la consommation demande moins)' if mean > 0 else ''))
    else:
        summary = 'pas de minimum nécessaire : ni utilisé, ni attendu dans un lot'
    advice = {
        'low': f"Minimum actuel ({current}{unit}) trop bas : risque de tomber en rade avant la livraison.",
        'high': (f"Minimum actuel ({current}{unit}) plus haut que nécessaire : du stock immobilisé"
                 + (', qui peut périmer.' if item_type.perissable else '.')),
        'ok': f"Minimum actuel ({current}{unit}) adapté.",
        'none': '',
    }[status]
    return {
        'type': item_type.type, 'name': item_type.name, 'unit': item_type.unit, 'current': current,
        'recommended': recommended, 'status': status, 'per_month': round(mean / 7 * DAYS_PER_MONTH, 1),
        'per_week': round(mean, 2), 'weeks': weeks, 'short_history': weeks < MIN_WEEKS, 'summary': summary,
        'advice': advice + (f" Historique court ({plural(weeks, 'semaine')}) : à revoir dans quelques mois."
                            if weeks < MIN_WEEKS and mean > 0 else ''),
        'reasons': reasons,
        # sens de la recommandation ('low' : relever, 'high' : baisser) meme ignoree, et phrase d'action
        'direction': direction, 'ignored': ignored,
        'action': (f"Relever le minimum de {current} à {recommended}{unit}" if direction == 'low' else
                   f"Baisser le minimum de {current} à {recommended}{unit}" if direction == 'high' else ''),
    }
