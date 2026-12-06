# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          counted.py
#       -\-    _|__
#        |\___/  . \        Created on 03 Dec. 2026 at 01:30
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Items comptes (ItemType.counted, Hippolyte, 2026-12-03) : sucres, gobelets, piles AA. Pas d'etiquette par item,
seulement des etiquettes de comptage « Combien de … ? » qui ouvrent un compteur.

- Dans un lot : le compte est fait a la vérif (`counts` de la vérif : {lot: {type: nombre}}) et garde dans
  Lots.counts. Moins qu'a la vérif d'avant : consommation (CountKind.USED) ; plus : pris dans le stock (REFILL, le stock
  estime baisse d'autant). Jamais compte : 0 (Hippolyte, 2026-12-03 : 5 gobelets mis dans la trousse ne comptent
  qu'a sa premiere vérif, pris alors dans le stock).
- Dans le stock : compte a la main de temps en temps (record_stock_count), estime entre deux comptes (dernier compte +
  receptions - reassorts des lots). La tache « Compter les … » revient tous les mois au debut, puis d'apres ce qui
  sort du stock (count_schedule, memes bornes que les rangements : de 1 a 6 mois).
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from django.db.models import Count, Sum
from django.utils import timezone

from . import storage_checks
from .journal import plural
from .models import CountKind, CountMovement, ItemType, qrprotec_setting

if TYPE_CHECKING:
    from datetime import date, datetime

    from .models import Lots, StockOrder, Verifs

FIRST_COUNTS = 2  # premiers comptes du stock : tous les mois, le temps de connaitre la consommation
MAX_COUNT = 100000
DAYS_PER_MONTH = 30.44


def stock_estimates(type_ids: list[str] | None = None) -> dict[str, int | None]:
    """{type: stock estime} des items comptes : dernier compte + receptions - reassorts des lots depuis. None : jamais
    compte et rien recu."""
    types = ItemType.objects.filter(counted=True)
    if type_ids is not None:
        types = types.filter(type__in=type_ids)
    result: dict[str, int | None] = {}
    for item_type in types:
        moves = CountMovement.objects.filter(item_type=item_type, lot__isnull=True).exclude(kind=CountKind.COUNT)
        if item_type.stock_counted_at is not None:
            moves = moves.filter(at__gt=item_type.stock_counted_at)
        delta = moves.aggregate(total=Sum('delta'))['total'] or 0
        if item_type.stock_count is None and not moves.exists():
            result[item_type.type] = None
        else:
            result[item_type.type] = max(0, (item_type.stock_count or 0) + delta)
    return result


def estimate(item_type: ItemType) -> int | None:
    return stock_estimates([item_type.type]).get(item_type.type)


def record_stock_count(item_type: ItemType, count: int, identity: str, now: datetime | None = None) -> int:
    """Compte du stock a la main : l'ecart avec le stock estime est journalise. Retourne l'ecart."""
    now = now or timezone.now()
    before = estimate(item_type)
    delta = count - (before or 0)
    CountMovement.objects.create(item_type=item_type, lot=None, kind=CountKind.COUNT, delta=delta, count=count, at=now,
                                 by=identity)
    item_type.stock_count = count
    item_type.stock_counted_at = now
    item_type.stock_counted_by = identity
    item_type.save(update_fields=['stock_count', 'stock_counted_at', 'stock_counted_by'])
    return delta


def record_reception(item_type: ItemType, quantity: int, identity: str, now: datetime | None = None,
                     order_line: StockOrder | None = None) -> int:
    """Reception d'items comptes dans le stock (pas d'etiquette) : le stock estime augmente. `order_line` : ligne de
    commande fournisseur d'ou ils viennent. Retourne le stock estime."""
    now = now or timezone.now()
    after = (estimate(item_type) or 0) + quantity
    CountMovement.objects.create(item_type=item_type, lot=None, kind=CountKind.RECEPTION, delta=quantity, count=after,
                                 at=now, by=identity, order_line=order_line)
    return after


def apply_verif_counts(lot: Lots, counts: dict[str, int], counted_types: set[str], identity: str, now: datetime,
                       verif: Verifs | None = None) -> None:
    """Comptes d'une vérif du lot (types comptes attendus dans ce lot seulement) : consommation ou reassort depuis la
    vérif d'avant, et le compte garde dans Lots.counts (a enregistrer ensuite)."""
    kept = dict(lot.counts or {})
    stock: dict[str, int] = {}
    for type_id, count in counts.items():
        if type_id not in counted_types:
            continue
        count = max(0, min(MAX_COUNT, int(count)))
        before = kept.get(type_id) or 0  # jamais compte : 0 (mis en place a la premiere vérif, pris dans le stock)
        kept[type_id] = count
        if count == before:
            continue
        delta = count - before
        kind = CountKind.USED if delta < 0 else CountKind.REFILL
        CountMovement.objects.create(item_type_id=type_id, lot=lot, kind=kind, delta=delta, count=count, at=now,
                                     by=identity, verif=verif)
        if delta > 0:
            stock[type_id] = delta
    for type_id, delta in stock.items():
        item_type = ItemType.objects.get(type=type_id)
        after = max(0, (estimate(item_type) or 0) - delta)
        CountMovement.objects.create(item_type=item_type, lot=None, kind=CountKind.REFILL, delta=-delta, count=after,
                                     at=now, by=identity, verif=verif)
    lot.counts = kept


def rates(since: datetime, days: float) -> tuple[dict[str, float], dict[str, float]]:
    """({type: utilises par jour dans les lots}, {type: sortis du stock par jour}) des items comptes."""
    used: defaultdict[str, float] = defaultdict(float)
    out: defaultdict[str, float] = defaultdict(float)
    rows = (CountMovement.objects.filter(at__gte=since, kind__in=(CountKind.USED, CountKind.REFILL))
            .values('item_type_id', 'kind', 'lot_id').annotate(total=Sum('delta')))
    for row in rows:
        if row['kind'] == CountKind.USED and row['lot_id'] is not None:
            used[row['item_type_id']] += -row['total'] / days
        elif row['kind'] == CountKind.REFILL and row['lot_id'] is None:
            out[row['item_type_id']] += -row['total'] / days
    return dict(used), dict(out)


def history() -> tuple[datetime, float]:
    """Debut et duree (jours, au moins 30) de l'historique des previsions."""
    now = timezone.now()
    days = qrprotec_setting('FORECAST_HISTORY_MONTHS') * DAYS_PER_MONTH
    since = now - timedelta(days=days)
    first = CountMovement.objects.order_by('at').values_list('at', flat=True).first()
    span = max(30.0, (now - max(since, first)).total_seconds() / 86400) if first else 30.0
    return since, span


@dataclass
class CountCheck:
    """Rythme du compte a la main du stock d'un type compte."""
    item_type: ItemType
    estimate: int | None
    per_month: float  # sortis du stock par mois (reassort des lots)
    interval: int
    due: date

    def why(self) -> str:
        name = self.item_type.name
        if self.item_type.stock_counted_at is None:
            return f'jamais compté : le stock de {name} n’est connu qu’après un premier compte'
        if self.interval <= storage_checks.MIN_DAYS:
            return 'tous les mois, le temps de connaître la consommation' if self.per_month <= 0 else \
                f'tous les mois : {round(self.per_month)} sortis du stock par mois'
        months = round(self.interval / DAYS_PER_MONTH)
        if self.per_month <= 0:
            return f'tous les {months} mois : rien ne sort du stock'
        rate = round(self.per_month, 1)
        return (f"tous les {months} mois : {str(rate).replace('.', ',')} sortis du stock par mois pour "
                f"{self.estimate or 0} en stock")


def count_schedule(today: date | None = None) -> list[CountCheck]:
    """Prochain compte du stock de chaque type compte non archive : tous les mois pour les FIRST_COUNTS premiers
    comptes, puis le temps qu'un quart du stock sorte (storage_checks.interval_days)."""
    today = today or timezone.localdate()
    types = list(ItemType.objects.filter(counted=True, archived=False).order_by('name'))
    if not types:
        return []
    since, days = history()
    _, out = rates(since, days)
    estimates = stock_estimates([item_type.type for item_type in types])
    counts = dict(CountMovement.objects.filter(kind=CountKind.COUNT).values('item_type_id')
                  .annotate(n=Count('id')).values_list('item_type_id', 'n'))
    checks = []
    for item_type in types:
        per_day = out.get(item_type.type, 0.0)
        if counts.get(item_type.type, 0) < FIRST_COUNTS:
            interval = storage_checks.MIN_DAYS
        else:
            interval = storage_checks.interval_days(estimates.get(item_type.type) or 0, per_day)
        start = item_type.stock_counted_at
        due = timezone.localtime(start).date() + timedelta(days=interval) if start else today
        checks.append(CountCheck(item_type, estimates.get(item_type.type), per_day * DAYS_PER_MONTH, interval, due))
    return checks

