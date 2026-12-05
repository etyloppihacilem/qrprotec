# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          storage_checks.py
#       -\-    _|__
#        |\___/  . \        Created on 03 Dec. 2026 at 00:30
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Rythme des verifs du stock : chaque rangement est a verifier au bout d'un delai qui
depend de ce qui en sort (Hippolyte, 2026-12-03) : plus il en sort, plus il peut y avoir de manques et d'erreurs, plus
on le verifie souvent.
Le stock sans rangement n'est verifie que s'il n'y a aucun rangement (stock en vrac) : le Stock n'a pas d'etiquette, ce
qui y est pose hors rangement est a ranger (tache « Ranger »), et un Stock vide avec des rangements est l'etat normal.

Delai : le temps qu'il faut pour que sorte environ un quart de son contenu (SHARE), au rythme des sorties mesure sur
l'historique des previsions, borne entre MIN_DAYS (1 mois : jamais plus souvent) et MAX_DAYS (6 mois : meme un
rangement dont rien ne sort est verifie deux fois par an). Une sortie : un item qui quitte le lieu (vers un lot ou un
autre rangement, sorti du stock, utilise ou jete). La verif du stock entier compte pour tous les rangements, comme pour
les taches au nombre de sorties (tasks._stock_verif_tasks), qui restent a cote.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING

from django.db.models import Count, Max, Min
from django.utils import timezone

from .journal import plural
from .models import ItemMovement, Items, ItemStatus, Lots, MovementKind, Verifs, qrprotec_setting

if TYPE_CHECKING:
    from datetime import date, datetime

MIN_DAYS = 30  # au plus une verif par mois
MAX_DAYS = 182  # au moins une verif tous les 6 mois
SHARE = 0.25  # verif quand environ un quart du contenu est sorti
DAYS_PER_MONTH = 30.44
OUT_KINDS = (MovementKind.MOVE, MovementKind.OUT, MovementKind.USED, MovementKind.DISCARDED)


@dataclass
class PlaceCheck:
    """Rythme de verif d'un lieu du stock : lot None = stock sans rangement."""
    lot: Lots | None
    content: int  # items actifs presents
    per_month: float  # sorties par mois (moyenne sur l'historique)
    interval: int  # jours entre deux verifs
    last: datetime | None  # derniere verif (du lieu ou du stock entier)
    due: date  # prochaine verif

    @property
    def name(self) -> str:
        return self.lot.name if self.lot else 'Stock sans rangement'

    def why(self) -> str:
        """« tous les 2 mois : 40 items sortis par mois pour 160 dedans » (raison du delai, texte des fronts)."""
        months = self.interval / DAYS_PER_MONTH
        every = ('tous les mois' if self.interval <= MIN_DAYS else
                 f'tous les {round(months)} mois' if abs(months - round(months)) < 0.15 else
                 f'toutes les {round(self.interval / 7)} semaines')
        rate = round(self.per_month, 1) if self.per_month < 10 else round(self.per_month)
        if self.per_month <= 0:
            return f'{every} : rien n’en sort, vérif de contrôle deux fois par an'
        rate_text = f"{str(rate).replace('.', ',')} {'item sorti' if rate < 2 else 'items sortis'} par mois"
        reason = f'{rate_text} pour {plural(self.content, "item")} dedans'
        if self.interval <= MIN_DAYS:
            return f'{every} (pas plus souvent) : {reason}'
        if self.interval >= MAX_DAYS:
            return f'{every} (au moins) : {reason}'
        return f'{every} : {reason}, un quart du contenu sort en {plural(self.interval, "jour")}'


    def every(self) -> str:
        months = self.interval / DAYS_PER_MONTH
        return ('tous les mois' if self.interval <= MIN_DAYS else
                f'tous les {round(months)} mois' if abs(months - round(months)) < 0.15 else
                f'toutes les {round(self.interval / 7)} semaines')

    def rhythm(self) -> str:
        """Pourquoi ce rythme, en une phrase (tache du TECH, Hippolyte 2026-12-05 : « ce n'est pas une phrase »)."""
        rate = round(self.per_month, 1) if self.per_month < 10 else round(self.per_month)
        rate_text = str(rate).replace('.', ',')
        if self.per_month <= 0:
            return 'Rien n’en sort : une vérif de contrôle deux fois par an suffit.'
        if self.interval <= MIN_DAYS:
            return (f'Il en sort environ {rate_text} items par mois : on le vérifie tous les mois, pas plus souvent.')
        if self.interval >= MAX_DAYS:
            return f'Il en sort peu (environ {rate_text} par mois) : une vérif tous les 6 mois suffit.'
        return (f'Il en sort environ {rate_text} items par mois pour {plural(self.content, "item")} dedans : on le '
                f'vérifie {self.every()}, le temps qu\'un quart de son contenu sorte.')


def interval_days(content: int, per_day: float) -> int:
    """Jours entre deux verifs d'un lieu de `content` items dont il sort `per_day` items par jour."""
    if per_day <= 0:
        return MAX_DAYS
    return int(min(MAX_DAYS, max(MIN_DAYS, round(max(1, content) * SHARE / per_day))))


def schedule(today: date | None = None) -> list[PlaceCheck]:
    """Rythme de verif de chaque rangement actif, et du stock sans rangement seulement quand il n'y a aucun rangement
    et qu'il contient des items. Lieux vides dont rien ne sort laisses de cote. Jamais verifie : delai compte depuis la creation du rangement (ou le premier item du stock)."""
    today = today or timezone.localdate()
    now = timezone.now()
    history_days = qrprotec_setting('FORECAST_HISTORY_MONTHS') * DAYS_PER_MONTH
    since = now - timedelta(days=history_days)
    first = Verifs.objects.aggregate(first=Min('datetime'))['first']
    days = max(30.0, (now - max(since, first)).total_seconds() / 86400) if first else 30.0

    storages = {lot.id: lot for lot in Lots.objects.select_related('lot_type').filter(active=True,
                                                                                      lot_type__storage=True)}
    content: defaultdict[str | None, int] = defaultdict(int)
    for row in Items.objects.filter(status=ItemStatus.ACTIVE).values('location_id').annotate(count=Count('pk')):
        content[row['location_id']] += row['count']
    outs: defaultdict[str | None, int] = defaultdict(int)
    moves = ItemMovement.objects.filter(kind__in=OUT_KINDS, cancelled__isnull=True, at__gte=since)
    for from_lot, to_lot, kind in moves.values_list('from_lot_id', 'to_lot_id', 'kind'):
        if kind == MovementKind.MOVE and from_lot == to_lot:
            continue
        if from_lot is None or from_lot in storages:
            outs[from_lot] += 1
    last_stock = Verifs.objects.filter(lot__isnull=True).aggregate(last=Max('datetime'))['last']
    first_item = Items.objects.filter(location__isnull=True).aggregate(first=Min('added'))['first']

    # Le Stock n'a pas d'etiquette et n'est pas un lieu : avec des rangements, ce qui est pose en stock hors rangement
    # est a ranger (tache « Ranger », tasks._unsorted_tasks), pas a verifier, et un Stock sans item mais avec des
    # rangements est l'etat normal (Hippolyte, 2026-12-05). Sans aucun rangement (stock en vrac), le stock reste a
    # verifier tant qu'il contient des items (« Vérif du stock » du poste).
    places: list[str | None] = sorted(storages, key=lambda key: storages[key].name.lower())
    if content[None] and not any(not lot.is_stock for lot in storages.values()):
        places.insert(0, None)
    checks = []
    for place in places:
        if not content[place] and not outs[place]:
            continue
        lot = storages.get(place) if place else None
        per_day = outs[place] / days
        interval = interval_days(content[place], per_day)
        last = last_stock
        if lot is not None and lot.last_verif and (last is None or lot.last_verif > last):
            last = lot.last_verif
        start = last or (lot.created if lot is not None else first_item) or now
        due = timezone.localtime(start).date() + timedelta(days=interval)
        checks.append(PlaceCheck(lot, content[place], per_day * DAYS_PER_MONTH, interval, last, due))
    return checks



def optional_interval(lot: Lots) -> tuple[int, str]:
    """Jours jusqu'a la prochaine ouverture d'un sous-lot facultatif a vérif periodique (Lots.optional_periodic, ex :
    la boite de piles), et pourquoi. Le plus court de deux delais, bornes comme les rangements (1 a 6 mois) :
    - consommation : le temps qu'un quart de son contenu soit utilise ;
    - utilisations : le temps de 2 utilisations (jours ou quelque chose en a ete utilise ou sorti).
    Rien n'en sort : 6 mois."""
    from .models import CountKind, CountMovement
    now = timezone.now()
    history_days = qrprotec_setting('FORECAST_HISTORY_MONTHS') * DAYS_PER_MONTH
    since = now - timedelta(days=history_days)
    start = max(since, lot.created) if lot.created else since
    days = max(30.0, (now - start).total_seconds() / 86400)
    content = Items.objects.filter(location=lot, status=ItemStatus.ACTIVE).count() + sum(
        int(value) for value in (lot.counts or {}).values())
    used_days: set[date] = set()
    used = 0
    moves = ItemMovement.objects.filter(from_lot=lot, kind__in=OUT_KINDS, cancelled__isnull=True, at__gte=since)
    for kind, to_lot, at in moves.values_list('kind', 'to_lot_id', 'at'):
        if kind == MovementKind.MOVE and to_lot == lot.id:
            continue
        used += 1
        used_days.add(timezone.localtime(at).date())
    for delta, at in CountMovement.objects.filter(lot=lot, kind=CountKind.USED, at__gte=since).values_list('delta', 'at'):
        used += -delta
        used_days.add(timezone.localtime(at).date())
    by_use = interval_days(content, used / days)
    uses_per_day = len(used_days) / days
    by_uses = (MAX_DAYS if uses_per_day <= 0 else
               int(min(MAX_DAYS, max(MIN_DAYS, round(2 / uses_per_day)))))
    interval = min(by_use, by_uses)
    if not used:
        return interval, 'rien n’en a été utilisé : ouverture deux fois par an'
    reason = (f"{plural(used, 'item utilisé', 'items utilisés')} en {plural(len(used_days), 'utilisation')} sur "
              f"{round(days / DAYS_PER_MONTH)} mois, pour {plural(content, 'item')} dedans")
    return interval, f'à ouvrir tous les {plural(round(interval / DAYS_PER_MONTH) or 1, "mois", "mois")} : {reason}'
