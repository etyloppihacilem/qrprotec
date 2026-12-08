"""Calculs lourds en lecture gardes en cache (voir datacache) et prechauffes pendant les temps morts du serveur.

Chaque fonction ici rend le resultat d'un calcul lourd pour le jour, garde tant qu'aucune donnee qui compte n'a
change : « État des lots » (web et poste), fiche d'un lot (lots/<id>/), previsions de stock avec les minimums
recommandes, minimums seuls, tableau de bord de la TECH. Les taches et l'À venir de la Gestion de la TECH sont gardes dans tasks.py. Toutes
sont enregistrees aupres de datacache.register : le thread de prechauffage (manage.py serve) les refait en
arriere-plan quand les donnees ont change, pour qu'une page ouverte trouve son calcul deja fait.

Les resultats sont partages entre les requetes : ne jamais les modifier (les vues les renvoient tels quels).
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from django.utils import timezone

from . import datacache

if TYPE_CHECKING:
    from datetime import date

    from .models import Lots


def with_out(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """État des lots (web et poste) : `out_with` = nom du depart avec lequel le lot est en poste (parti, pas encore
    clos ; sous-lots compris, avec leur lot), '' sinon."""
    from . import departs
    out = departs.lots_out()
    parents = {row['id']: row['parent'] for row in rows}
    for row in rows:
        lot_id, hops = row['id'], 0
        while lot_id is not None and lot_id not in out and hops < 20:
            lot_id, hops = parents.get(lot_id), hops + 1
        row['out_with'] = out.get(lot_id, '') if lot_id is not None else ''
    return rows


def lots_summary(today: date | None = None) -> list[dict[str, Any]]:
    """« État des lots » du web (POST /api/lots/summary/) : lots actifs, lots a traiter en haut."""
    from . import serializers as ser
    from .models import Lots
    day = today or timezone.localdate()

    def compute() -> list[dict[str, Any]]:
        queryset = Lots.objects.select_related('lot_type').filter(active=True).order_by('lot_type__name', 'name')
        return with_out(ser.lot_list(queryset, today=day, attention=True))
    return datacache.cached(('lots_summary', day), compute)


def lots_list(everything: bool = False, local: bool = True) -> list[dict[str, Any]]:
    """Liste des lots du poste (GET /api/lots/) : actifs (ou tous), cles des lots seulement si local (gestion et
    admin)."""
    from . import serializers as ser
    from .models import Lots
    day = timezone.localdate()

    def compute() -> list[dict[str, Any]]:
        queryset = Lots.objects.select_related('lot_type').order_by('lot_type__name', 'name')
        if not everything:
            queryset = queryset.filter(active=True)
        return with_out(ser.lot_list(queryset, local=local, today=day))
    return datacache.cached(('lots', everything, local, day), compute)


def lot_detail(lot: Lots) -> dict[str, Any]:
    """Fiche d'un lot (GET lots/<id>/, web et poste) sans ce qui depend de la requete : detail du lot avec ses items,
    ses sous-lots et son lot global (serializers.lot_dict), depart qui le tient. Les noms des secouristes sont courts
    sur l'API publique : une entree par API. La vue ajoute la vérif en cours (en memoire, jamais gardee), les champs
    du poste et des roles gestion et admin (serializers.lot_local_fields) et le controle du scelle ou de la cle."""
    from . import departs
    from . import serializers as ser
    from .idendity import is_anonymized
    from .models import Lots
    day = timezone.localdate()

    def compute() -> dict[str, Any]:
        datacache.depends(Lots._meta.db_table)  # le lot lui-meme, lu par la vue avant le calcul
        data = ser.lot_dict(lot, with_items=True, today=day)
        # bouton « Créer un départ avec ce lot » de la fiche, ou le depart qui le tient
        data['departure'] = departs.lot_departure(lot)
        return data
    return datacache.cached(('lot_detail', lot.id, is_anonymized(), day), compute)


def min_advice() -> dict[str, Any]:
    """Minimums recommandes de chaque type d'item (min_advice.advise), pour le jour."""
    from . import min_advice as advice
    day = timezone.localdate()
    return datacache.cached(('min_advice', day), lambda: advice.advise(day))


def stock_forecast(months: int = 6, lead_days: int | None = None, history_months: int | None = None
                   ) -> dict[str, Any]:
    """Previsions de stock et minimums recommandes (web : POST stock/forecast/summary/, poste : GET stock/forecast/).
    lead_days et history_months absents : ceux des reglages, la meme entree que s'ils sont donnes egaux aux
    reglages (le poste envoie le delai de livraison, le web non)."""
    from . import forecast
    from .models import qrprotec_setting
    day = timezone.localdate()
    lead = qrprotec_setting('ORDER_LEAD_DAYS') if lead_days is None else lead_days
    history = qrprotec_setting('FORECAST_HISTORY_MONTHS') if history_months is None else history_months

    def compute() -> dict[str, Any]:
        return {**forecast.forecast(months=months, lead_days=lead, history_months=history),
                'min_advice': min_advice()}
    return datacache.cached(('stock_forecast', day, months, lead, history), compute)


def dashboard() -> dict[str, Any]:
    """Tableau de bord de la TECH (web et poste), pour le jour."""
    from . import dashboard as board
    day = timezone.localdate()
    return datacache.cached(('dashboard', day), lambda: board.compute(day))


@datacache.register
@datacache.family('lots')
def _warm_lots() -> None:
    lots_summary()
    lots_list(everything=False, local=True)   # poste, roles gestion et admin (cles des lots)
    lots_list(everything=False, local=False)  # poste au lancement, personne de connecte (ou secouriste)


@datacache.register
@datacache.family('lots')
def _warm_parent_lots() -> None:
    """Fiches des lots qui ont des sous-lots (VPS, armoires, B+), les plus longues a calculer, pour le web (noms
    courts) et pour le poste. Celle d'un sous-lot reprend ensuite le lot global deja calcule (serializers.lot_global)."""
    from .idendity import anonymized
    from .models import Lots
    parents = set(Lots.objects.filter(active=True, parent__isnull=False).values_list('parent_id', flat=True))
    for lot in Lots.objects.select_related('lot_type').filter(active=True, id__in=parents).order_by('id'):
        with anonymized():
            lot_detail(lot)  # web (API publique)
        lot_detail(lot)      # poste


@datacache.register
def _warm_tasks() -> None:
    from . import tasks
    tasks.todo()                        # web
    tasks.todo(consumables_tasks=True)  # poste
    tasks.events()


@datacache.register
def _warm_forecast() -> None:
    stock_forecast()


@datacache.register
def _warm_dashboard() -> None:
    dashboard()
