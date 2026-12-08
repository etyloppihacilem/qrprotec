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
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from django.http import HttpRequest
    from django.http.response import HttpResponseBase

MAX_REQUESTS = 100_000  # requetes gardees en memoire (environ 10 Mo au plus)
MAX_AGE = 7 * 86400     # ... et pas plus vieilles qu'une semaine
PERIODS = {'1h': 3600, '24h': 86400, '7j': 7 * 86400}
ENDPOINTS_MAX = 15      # points d'entree montres (les plus lents d'abord, au p95)
SLOWEST_MAX = 10        # requetes les plus lentes montrees
HOURS = 24              # barres heure par heure
P95_MIN = 20            # requetes qu'il faut pour qu'un p95 dise autre chose que « la plus lente »
P99_MIN = 100           # ... et pour un p99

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
    'stock_forecast': 'Prévisions',
    'min_advice': 'Minimums recommandés',
    'dashboard': 'Tableau de bord',
}

STARTED = time.time()
_lock = threading.Lock()
# (instant, duree en ms, route, cote, code HTTP)
_requests: deque[tuple[float, float, str, str, int]] = deque(maxlen=MAX_REQUESTS)


def record(route: str, side: str, status: int, duration_ms: float, at: float | None = None) -> None:
    """Note une requete de l'API (ServerStatsMiddleware)."""
    with _lock:
        _requests.append((time.time() if at is None else at, duration_ms, route, side, status))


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
    """Nombre, moyenne, mediane, p95, p99, pire et moyenne des 5 % les plus lents, en ms."""
    values = sorted(durations)
    if not values:
        return {'count': 0, 'mean': 0.0, 'median': 0.0, 'p95': 0.0, 'p99': 0.0, 'max': 0.0, 'worst5_mean': 0.0}
    worst = values[int(len(values) * 0.95):] or values[-1:]
    return {
        'count': len(values),
        'mean': sum(values) / len(values),
        'median': percentile(values, 0.5),
        'p95': percentile(values, 0.95),
        'p99': percentile(values, 0.99),
        'max': values[-1],
        'worst5_mean': sum(worst) / len(worst),
    }


def requests_report(period: str = '24h', now: float | None = None) -> dict[str, Any]:
    """Temps de reponse de l'API sur la periode ('1h', '24h', '7j') : ensemble, web / poste, points d'entree les plus
    lents, requetes les plus lentes, heure par heure sur 24 h."""
    now = time.time() if now is None else now
    since = now - PERIODS.get(period, PERIODS['24h'])
    with _lock:
        while _requests and _requests[0][0] < now - MAX_AGE:
            _requests.popleft()
        rows = [row for row in _requests if row[0] >= since]
        day = [row for row in _requests if row[0] >= now - HOURS * 3600]
    foreground = [row for row in rows if row[3] != 'fond']
    by_side: defaultdict[str, list[float]] = defaultdict(list)
    by_route: defaultdict[str, list[float]] = defaultdict(list)
    route_errors: defaultdict[str, int] = defaultdict(int)
    errors = client_errors = 0
    for _at, duration, route, side, status in rows:
        by_side[side].append(duration)
        by_route[route].append(duration)
        if status >= 500:
            errors += 1
            route_errors[route] += 1
        elif status >= 400:
            client_errors += 1
    endpoints = []
    for route, durations in by_route.items():
        stats = summary(durations)
        endpoints.append({'route': route, 'total': sum(durations), 'errors': route_errors[route],
                          'background': route in BACKGROUND_ROUTES, **stats})
    # le plus lent d'abord : p95 s'il y a assez d'appels, sinon le pire (meme valeur que montre le front) ; les
    # requetes de fond apres les autres
    endpoints.sort(key=lambda row: (row['background'], -(row['p95'] if row['count'] >= P95_MIN else row['max']),
                                    -row['total']))
    slowest = sorted(foreground, key=lambda row: -row[1])[:SLOWEST_MAX]
    hours: list[list[float]] = [[] for _ in range(HOURS)]
    for at, duration, _route, side, _status in day:
        if side == 'fond':
            continue
        index = HOURS - 1 - int((now - at) // 3600)
        if 0 <= index < HOURS:
            hours[index].append(duration)
    return {
        'period': period if period in PERIODS else '24h',
        'started': STARTED,
        'total': summary(row[1] for row in foreground),  # sans les requetes de fond (BACKGROUND_ROUTES)
        'p95_min': P95_MIN, 'p99_min': P99_MIN,
        'sides': {side: summary(durations) for side, durations in by_side.items()},
        'errors': errors,
        'client_errors': client_errors,
        'endpoints': endpoints[:ENDPOINTS_MAX],
        'endpoints_count': len(endpoints),
        'slowest': [{'at': at, 'ms': duration, 'route': route, 'side': side, 'status': status}
                    for at, duration, route, side, status in slowest],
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
        start = time.perf_counter()
        status = 500
        try:
            response = self.get_response(request)
            status = response.status_code
            return response
        finally:
            from django.conf import settings

            from .middleware import ROLE_ENVIRON_KEY
            match = request.resolver_match
            route = match.route if match is not None and match.route else '(adresse inconnue)'
            side = ('fond' if route in BACKGROUND_ROUTES
                    else 'web' if request.META.get(ROLE_ENVIRON_KEY, settings.QRPROTEC['DEFAULT_API_ROLE']) == 'public'
                    else 'poste')
            record(route, side, status, (time.perf_counter() - start) * 1000)
