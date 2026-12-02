# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          order_size.py
#       -\-    _|__
#        |\___/  . \        Created on 03 Dec. 2026 at 00:20
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Quantite a commander d'un type (Hippolyte, 2026-12-03) : le juste milieu entre peu de livraisons (frais de port) et
peu de perimes ou de stock qui dort, en gardant la reserve de secours (minimum en stock, min_advice).

La commande couvre N mois de consommation en plus du minimum (forecast._type_forecast). Pour chaque N possible
(CANDIDATE_MONTHS), cout sur un an :
- frais de port : commandes par an (12 / N) × frais habituels du fournisseur le moins cher (mediane de ses
  commandes) ;
- stock qui dort : la moitie de la commande en moyenne, plus la reserve, × prix × HOLDING_RATE par an ;
- perimes : un type perissable dure, une fois recu, ce que durent ses derniers arrivages (mediane de la date de
  peremption moins la date de reception) ; ce qui ne sera pas utilise avant (apres la reserve, consommee d'abord :
  premier perime, premier utilise) est perdu, au prix d'achat.
On garde le N le moins cher ; a cout egal, le plus court. Sans frais de port ni prix connus : DEFAULT_MONTHS (2 mois,
la regle d'avant), sauf si le type perime avant.
"""

from __future__ import annotations

import statistics
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from django.utils import timezone

from .journal import plural
from .models import Items

if TYPE_CHECKING:
    from datetime import date

CANDIDATE_MONTHS = (1, 2, 3, 4, 6, 9, 12)
DEFAULT_MONTHS = 2
HOLDING_RATE = 0.10  # cout d'un stock qui dort : 10 % de sa valeur par an (place, risque de perte, argent bloque)
DAYS_PER_MONTH = 30.44
SHELF_SAMPLES_DAYS = 365  # duree de vie : arrivages de l'annee ecoulee


@dataclass
class Costs:
    """Ce qu'on sait des achats d'un type."""
    shipping: float | None = None  # frais de port habituels du fournisseur le moins cher
    supplier: str = ''
    price: float | None = None  # prix unitaire (le moins cher de l'annee)
    shelf_days: int | None = None  # duree de vie a la reception (perissable)


def _euros(value: float) -> str:
    return f'{value:.0f} €' if value >= 10 else f'{value:.2f} €'.replace('.', ',')


def load(today: date | None = None) -> dict[str, Costs]:
    """{type: Costs} d'apres les commandes fournisseurs et les receptions."""
    from . import purchases  # purchases lit les previsions : import a l'appel
    today = today or timezone.localdate()
    orders = purchases.load_orders()
    shipping = purchases._shipping_by_supplier(orders)
    result: dict[str, Costs] = {}
    for type_id, prices in purchases.type_prices(orders).items():
        best = prices.best(today)
        fee = shipping.get(best[3])
        result[type_id] = Costs(shipping=float(fee) if fee is not None else None, supplier=best[4],
                                price=float(best[1]))
    lives: dict[str, list[int]] = {}
    since = timezone.now() - timedelta(days=SHELF_SAMPLES_DAYS)
    rows = (Items.objects.filter(added__gte=since, pack__peremption__isnull=False)
            .values_list('pack__item_type_id', 'pack_id', 'pack__peremption', 'added'))
    seen: set[tuple[str, str]] = set()
    for type_id, pack_id, peremption, added in rows:
        day = timezone.localtime(added).date()
        key = (pack_id, day.isoformat())
        if key in seen:
            continue
        seen.add(key)
        lives.setdefault(type_id, []).append((peremption - day).days)
    for type_id, days in lives.items():
        result.setdefault(type_id, Costs()).shelf_days = max(0, int(statistics.median(days)))
    return result


def choose(costs: Costs | None, per_month: float, reserve: int, perissable: bool) -> dict[str, Any]:
    """Mois de consommation a commander d'un coup, avec les raisons : {months, why, options}."""
    costs = costs or Costs()
    if per_month <= 0:
        return {'months': DEFAULT_MONTHS, 'why': [], 'options': []}
    per_day = per_month / DAYS_PER_MONTH
    shelf = costs.shelf_days if perissable else None
    reserve_days = reserve / per_day

    def lost(months: int) -> float:
        """Items d'une commande perimes avant d'etre utilises : la reserve passe d'abord."""
        if shelf is None:
            return 0.0
        usable = max(0.0, shelf - reserve_days) * per_day
        return max(0.0, months * per_month - usable)

    options = []
    known = costs.shipping is not None and costs.price is not None
    for months in CANDIDATE_MONTHS:
        orders = 12 / months
        option: dict[str, Any] = {'months': months, 'orders_per_year': round(orders, 1),
                                  'lost_per_order': round(lost(months), 1)}
        if known and costs.shipping is not None and costs.price is not None:
            ship = orders * costs.shipping
            hold = (months * per_month / 2 + reserve) * costs.price * HOLDING_RATE
            waste = orders * lost(months) * costs.price
            option.update(shipping=round(ship, 2), holding=round(hold, 2), waste=round(waste, 2),
                          total=round(ship + hold + waste, 2))
        options.append(option)

    if known:
        best = min(options, key=lambda option: (option['total'], option['months']))
        default = next(option for option in options if option['months'] == DEFAULT_MONTHS)
        why = [f"Commander {best['months']} mois de consommation d'un coup : "
               f"{plural(round(best['orders_per_year']), 'livraison')} par an à {_euros(costs.shipping or 0)} de port "
               f"({costs.supplier}), le moins cher sur un an en comptant le port, les périmés et le stock qui dort "
               f"({_euros(best['total'])} par an"
               + (f", contre {_euros(default['total'])} avec {DEFAULT_MONTHS} mois)." if best is not default else ').')]
        if best['lost_per_order'] > 0:
            why.append(f"Il en périmera environ {round(best['lost_per_order'])} par commande avant d'être utilisés : "
                       'compté dans le coût, et moins cher que de payer plus de livraisons.')
        elif shelf is not None:
            longer = next((option for option in options if option['months'] > best['months']
                           and option['lost_per_order'] > 0), None)
            if longer:
                why.append(f"Au-delà de {best['months']} mois, des items périmeraient avant d'être utilisés "
                           f"(durée de vie à la réception : environ {plural(shelf, 'jour')}).")
        return {'months': best['months'], 'why': why, 'options': options}

    # frais ou prix inconnus : 2 mois, ou moins si ca perime avant
    months = DEFAULT_MONTHS
    why = [f'{DEFAULT_MONTHS} mois de consommation : frais de port ou prix pas encore connus (aucune commande '
           'fournisseur saisie avec ses prix pour ce type).']
    if lost(months) > 0:
        safe = [option['months'] for option in options if option['lost_per_order'] == 0]
        months = max(safe) if safe else 1
        why = [f"{plural(months, 'mois', 'mois')} de consommation seulement : au-delà, des items périmeraient avant d'être "
               f"utilisés (durée de vie à la réception : environ {plural(shelf or 0, 'jour')})."]
    return {'months': months, 'why': why, 'options': options}
