"""Etat du serveur pour la vue « Serveur » de la Gestion de la TECH (admins) : temps de reponse de l'API, cache des
calculs lourds (datacache), machine.

Temps de reponse : ServerStatsMiddleware (premier de MIDDLEWARE) chronometre chaque requete /api/ et la garde en
memoire (les MAX_REQUESTS dernieres, sur MAX_AGE au plus), avec sa route Django (« api/lots/<int:lot_id>/ ») pour
regrouper les appels d'un meme point d'entree, le cote qui l'a faite (web : API publique ; poste : API locale ou
distante ; fond : prechargement en arriere-plan, BACKGROUND_ROUTES, hors des chiffres d'ensemble) et son code HTTP. Rien n'est ecrit en base : les chiffres repartent de zero au redemarrage du serveur, et
ne coutent qu'un append par requete.

Les statistiques donnent la moyenne, mais surtout la mediane (la requete « typique ») et le 95e centile (p95 : 95 %
des requetes repondent plus vite, les 5 % les plus lentes au-dela), plus le 99e et le pire cas : une moyenne cache
les quelques requetes tres lentes qui font attendre un secouriste.
"""

from __future__ import annotations

import os
import platform
import shutil
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import TYPE_CHECKING, Any, NamedTuple

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from django.http import HttpRequest
    from django.http.response import HttpResponseBase

MAX_REQUESTS = 50_000   # requetes gardees en memoire (une vingtaine de Mo au plus)
MAX_AGE = 7 * 86400     # ... et pas plus vieilles qu'une semaine
PERIODS = {'1h': 3600, '24h': 86400, '7j': 7 * 86400}
ENDPOINTS_MAX = 15      # points d'entree montres (les plus lents d'abord, au p95)
SLOWEST_MAX = 10        # requetes les plus lentes montrees
HOURS = 24              # barres heure par heure
P95_MIN = 20            # requetes qu'il faut pour qu'un p95 dise autre chose que « la plus lente »
P99_MIN = 100           # ... et pour un p99
PARAMS_MAX = 10         # valeurs des parametres montrees par point d'entree (les plus lentes)
PARAM_KEYS = ('lot_id', 'iid', 'pack_id', 'type_code', 'depart_id', 'verif_id')  # parametres d'URL detailles

# Requetes faites en arriere-plan, sans personne qui attend la reponse (prechargement du cache de verif hors
# connexion, web et poste) : comptees a part (cote 'fond'), hors des chiffres d'ensemble, pour qu'une grosse
# requete de fond ne fasse pas croire que les pages sont lentes.
BACKGROUND_ROUTES = frozenset({'api/verifs/cache/'})

# noms des calculs du cache (datacache.cached, premier element de la cle)
CACHE_LABELS: dict[str, str] = {
    'todo': 'Tâches (À faire)',
    'events': 'À venir',
    'lots_summary': 'État des lots (web)',
    'lots': 'Liste des lots (poste)',
    'lot_detail': "Fiche d'un lot",
    'lot_global': "Lot global d'une fiche (arbre des sous-lots)",
    'stock_forecast': 'Prévisions',
    'min_advice': 'Minimums recommandés',
    'dashboard': 'Tableau de bord',
    'verifs_cache': 'Préchargement hors connexion',
}

STARTED = time.time()
_lock = threading.Lock()


class Req(NamedTuple):
    """Une requete de l'API : ce qu'elle a coute et pourquoi (parametres, SQL, cache)."""
    at: float          # instant (time.time())
    ms: float          # duree
    route: str         # route Django, « api/lots/<str:lot_id>/ »
    side: str          # 'web', 'poste' ou 'fond'
    status: int        # code HTTP
    param: str = ''    # parametre d'URL detaille, « lot_id=VPS1 » (PARAM_KEYS), '' sinon
    queries: int = 0   # requetes SQL
    sql_ms: float = 0.0
    hits: int = 0      # calculs lourds trouves dans le cache (datacache.track)
    computed: int = 0  # ... calcules pendant la requete (absents ou perimes, ou attendus d'un autre thread)


_requests: deque[Req] = deque(maxlen=MAX_REQUESTS)


def record(route: str, side: str, status: int, duration_ms: float, at: float | None = None, param: str = '',
           queries: int = 0, sql_ms: float = 0.0, hits: int = 0, computed: int = 0) -> None:
    """Note une requete de l'API (ServerStatsMiddleware)."""
    with _lock:
        _requests.append(Req(time.time() if at is None else at, duration_ms, route, side, status, param, queries,
                             sql_ms, hits, computed))


def clear() -> None:
    with _lock:
        _requests.clear()


def percentile(values: list[float], fraction: float) -> float:
    """Centile par rang le plus proche sur des valeurs triees (fraction 0.95 : p95)."""
    if not values:
        return 0.0
    rank = max(0, min(len(values) - 1, int(fraction * len(values) + 0.999999) - 1))
    return values[rank]


def summary(durations: Iterable[float]) -> dict[str, Any]:
    """Nombre, moyenne, mediane, p95, p99 et pire, en ms."""
    values = sorted(durations)
    if not values:
        return {'count': 0, 'mean': 0.0, 'median': 0.0, 'p95': 0.0, 'p99': 0.0, 'max': 0.0}
    return {
        'count': len(values),
        'mean': sum(values) / len(values),
        'median': percentile(values, 0.5),
        'p95': percentile(values, 0.95),
        'p99': percentile(values, 0.99),
        'max': values[-1],
    }


def _group(reqs: list[Req]) -> dict[str, Any]:
    """Chiffres d'un groupe de requetes : temps, erreurs, SQL et cache par requete en moyenne."""
    durations = [row.ms for row in reqs]
    count = len(reqs)
    return {
        **summary(durations),
        'total': sum(durations),
        'errors': sum(1 for row in reqs if row.status >= 500),
        'queries': sum(row.queries for row in reqs) / count,  # requetes SQL en moyenne
        'queries_max': max(row.queries for row in reqs),
        'sql_ms': sum(row.sql_ms for row in reqs) / count,
        'hits': sum(row.hits for row in reqs),          # calculs du cache trouves tout prets
        'computed': sum(row.computed for row in reqs),  # ... calcules pendant ces requetes
    }


def _labels(params: Iterable[str]) -> dict[str, str]:
    """Noms lisibles des parametres : lot (nom, nombre de sous-lots et d'items), item (type), autre tel quel."""
    from .models import ItemStatus, Items, Lots
    by_key: defaultdict[str, set[str]] = defaultdict(set)
    for param in params:
        if '=' in param:
            key, value = param.split('=', 1)
            by_key[key].add(value)
    labels: dict[str, str] = {}
    lot_ids = by_key.get('lot_id', set())
    if lot_ids:
        lots = {lot.id: lot for lot in Lots.objects.filter(id__in=lot_ids)}
        tree = list(Lots.objects.filter(active=True).values_list('id', 'parent_id'))
        children: defaultdict[str | None, list[str]] = defaultdict(list)
        for lot_id, parent_id in tree:
            children[parent_id].append(lot_id)
        counts: defaultdict[str | None, int] = defaultdict(int)
        for lot_id in Items.objects.filter(status=ItemStatus.ACTIVE).values_list('location_id', flat=True):
            counts[lot_id] += 1
        for lot_id, lot in lots.items():
            todo, seen, items = [lot_id], set(), 0
            while todo:
                current = todo.pop()
                if current in seen:
                    continue
                seen.add(current)
                items += counts[current]
                todo.extend(children[current])
            subs = len(seen) - 1
            labels[f'lot_id={lot_id}'] = (f'{lot.name} · {subs} sous-lot{"s" if subs > 1 else ""}'
                                          f' · {items} item{"s" if items > 1 else ""}' if subs
                                          else f'{lot.name} · {items} item{"s" if items > 1 else ""}')
    iids = by_key.get('iid', set())
    if iids:
        for item in Items.objects.select_related('pack__item_type').filter(iid__in=iids):
            labels[f'iid={item.iid}'] = item.pack.item_type.name
    return labels


def _add_params(endpoints: list[dict[str, Any]], by_route: dict[str, list[Req]]) -> None:
    """Detail par valeur de parametre (lot, item...) des points d'entree qui en ont : les plus lentes d'abord."""
    groups: dict[str, list[dict[str, Any]]] = {}
    for endpoint in endpoints:
        by_param: defaultdict[str, list[Req]] = defaultdict(list)
        for row in by_route[endpoint['route']]:
            if row.param:
                by_param[row.param].append(row)
        rows = [{'param': param, **_group(reqs)} for param, reqs in by_param.items()]
        rows.sort(key=lambda row: (-row['max'], -row['total']))
        endpoint['params_count'] = len(rows)
        groups[endpoint['route']] = endpoint['params'] = rows[:PARAMS_MAX]
    labels = _labels(row['param'] for rows in groups.values() for row in rows)
    for rows in groups.values():
        for row in rows:
            row['label'] = labels.get(row['param'], '')


def requests_report(period: str = '24h', now: float | None = None) -> dict[str, Any]:
    """Temps de reponse de l'API sur la periode ('1h', '24h', '7j') : ensemble, web / poste, points d'entree les plus
    lents, requetes les plus lentes, heure par heure sur 24 h."""
    now = time.time() if now is None else now
    since = now - PERIODS.get(period, PERIODS['24h'])
    with _lock:
        while _requests and _requests[0].at < now - MAX_AGE:
            _requests.popleft()
        rows = [row for row in _requests if row.at >= since]
        day = [row for row in _requests if row.at >= now - HOURS * 3600]
    foreground = [row for row in rows if row.side != 'fond']
    by_side: defaultdict[str, list[float]] = defaultdict(list)
    by_route: defaultdict[str, list[Req]] = defaultdict(list)
    errors = client_errors = 0
    for row in rows:
        by_side[row.side].append(row.ms)
        by_route[row.route].append(row)
        if row.status >= 500:
            errors += 1
        elif row.status >= 400:
            client_errors += 1
    endpoints = []
    for route, reqs in by_route.items():
        endpoints.append({'route': route, 'background': route in BACKGROUND_ROUTES, **_group(reqs)})
    # le plus lent d'abord : p95 s'il y a assez d'appels, sinon le pire (meme valeur que montre le front) ; les
    # requetes de fond apres les autres
    endpoints.sort(key=lambda row: (row['background'], -(row['p95'] if row['count'] >= P95_MIN else row['max']),
                                    -row['total']))
    endpoints = endpoints[:ENDPOINTS_MAX]
    _add_params(endpoints, by_route)
    slowest = sorted(foreground, key=lambda row: -row.ms)[:SLOWEST_MAX]
    hours: list[list[float]] = [[] for _ in range(HOURS)]
    for row in day:
        if row.side == 'fond':
            continue
        index = HOURS - 1 - int((now - row.at) // 3600)
        if 0 <= index < HOURS:
            hours[index].append(row.ms)
    return {
        'period': period if period in PERIODS else '24h',
        'started': STARTED,
        'total': summary(row.ms for row in foreground),  # sans les requetes de fond (BACKGROUND_ROUTES)
        'p95_min': P95_MIN, 'p99_min': P99_MIN,
        'sides': {side: summary(durations) for side, durations in by_side.items()},
        'errors': errors,
        'client_errors': client_errors,
        'endpoints': endpoints,
        'endpoints_count': len(by_route),
        'slowest': [{'at': row.at, 'ms': row.ms, 'route': row.route, 'side': row.side, 'status': row.status,
                     'param': row.param, 'label': _labels([row.param]).get(row.param, ''), 'queries': row.queries,
                     'sql_ms': row.sql_ms, 'hits': row.hits, 'computed': row.computed} for row in slowest],
        'hours': [{'count': len(values), 'median': percentile(sorted(values), 0.5),
                   'p95': percentile(sorted(values), 0.95)} for values in hours],
    }


def _rss_bytes() -> int | None:
    try:
        for line in Path('/proc/self/status').read_text(encoding='ascii').splitlines():
            if line.startswith('VmRSS:'):
                return int(line.split()[1]) * 1024
    except (OSError, ValueError, IndexError):
        pass
    return None


def _size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


def machine_report() -> dict[str, Any]:
    """Processus du serveur et machine : depuis quand, memoire, processeur, base de donnees, disque."""
    from django.conf import settings

    from .version import release_version
    uptime = max(1.0, time.time() - STARTED)
    database: dict[str, Any] = {}
    name = str(settings.DATABASES['default'].get('NAME') or '')
    if settings.DATABASES['default']['ENGINE'] == 'django.db.backends.sqlite3' and name and 'memory' not in name:
        path = Path(name)
        database = {'size': _size(path), 'wal': _size(Path(name + '-wal'))}
        try:
            usage = shutil.disk_usage(path.parent)
            database.update(disk_free=usage.free, disk_total=usage.total)
        except OSError:
            pass
    try:
        load: list[float] | None = list(os.getloadavg())
    except OSError:
        load = None
    return {
        'version': release_version(),
        'python': platform.python_version(),
        'started': STARTED,
        'uptime': uptime,
        'rss': _rss_bytes(),
        # temps processeur du serveur rapporte a sa duree de vie : 100 % = un coeur occupe en continu
        'cpu_percent': 100 * time.process_time() / uptime,
        'cpus': os.cpu_count(),
        'load': load,
        'threads': threading.active_count(),
        'database': database,
    }


def report(period: str = '24h') -> dict[str, Any]:
    """Tout ce que montre la vue « Serveur » (sauf l'ergonomie, voir ux_monitor)."""
    from . import datacache
    cache = datacache.stats()
    for row in cache['computations']:
        row['label'] = CACHE_LABELS.get(row['name'], row['name'])
    return {'requests': requests_report(period), 'cache': cache, 'machine': machine_report()}


class ServerStatsMiddleware:
    """Chronometre les requetes de l'API (/api/...) pour la vue « Serveur ». Premier de MIDDLEWARE : le temps compte
    tout le traitement Django, controle de la cle du front et de la connexion compris."""

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponseBase]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponseBase:
        if not request.path_info.startswith('/api/'):
            return self.get_response(request)
        from django.db import connection

        from . import datacache
        sql = _SqlCounter()
        datacache.track_start()
        start = time.perf_counter()
        status = 500
        try:
            with connection.execute_wrapper(sql):
                response = self.get_response(request)
            status = response.status_code
            return response
        finally:
            elapsed = (time.perf_counter() - start) * 1000
            hits, computed = datacache.track_end()
            from django.conf import settings

            from .middleware import ROLE_ENVIRON_KEY
            match = request.resolver_match
            route = match.route if match is not None and match.route else '(adresse inconnue)'
            side = ('fond' if route in BACKGROUND_ROUTES
                    else 'web' if request.META.get(ROLE_ENVIRON_KEY, settings.QRPROTEC['DEFAULT_API_ROLE']) == 'public'
                    else 'poste')
            kwargs = match.kwargs if match is not None else {}
            param = next((f'{key}={kwargs[key]}' for key in PARAM_KEYS if key in kwargs), '')
            record(route, side, status, elapsed, param=param[:80], queries=sql.count, sql_ms=sql.ms, hits=hits,
                   computed=computed)


class _SqlCounter:
    """connection.execute_wrapper : compte les requetes SQL d'une requete HTTP et leur duree."""

    def __init__(self) -> None:
        self.count = 0
        self.ms = 0.0

    def __call__(self, execute: Callable[..., Any], sql: str, params: Any, many: bool, context: dict[str, Any]) -> Any:
        start = time.perf_counter()
        try:
            return execute(sql, params, many, context)
        finally:
            self.count += 1
            self.ms += (time.perf_counter() - start) * 1000
