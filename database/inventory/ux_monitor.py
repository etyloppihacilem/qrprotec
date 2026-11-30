# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          ux_monitor.py
#       -\-    _|__
#        |\___/  . \        Created on 30 Nov. 2026 at 23:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Suivi de l'ergonomie du front web : reperer les ecrans peu clairs a partir de ce que font les utilisateurs.

Desactive par defaut (ServerSettings.ux_monitoring) : le front ne charge alors pas web/ux-monitor.js (aucun
ecouteur, rien d'enregistre) et record() refuse tout. Active par un admin dans l'onglet « UX » de l'outil de debug.

Le front envoie des signaux (models.UxEventKind) plutot que tous les clics bruts :
- clic sans effet (dead) : clic sur ce qui ne reagit pas, signe qu'on croyait l'element cliquable ;
- clics repetes (rage) : plusieurs clics rapides au meme endroit, souvent quand rien ne semble se passer ;
- aller-retour (bounce) : ecran ouvert puis quitte en quelques secondes pour revenir au precedent ;
- tache abandonnee ou terminee (abandon, done) : vérif, reassort, liste, signalement, avec l'etape ou elle s'arrete ;
- recherche sans resultat (search) et erreur affichee (error) ;
- visite (view) : temps passe sur chaque ecran, pour reperer ceux ou l'on reste bien plus longtemps qu'ailleurs.

Nominatif (l'utilisateur connecte, nom court seulement comme partout sur le web), lu par les admins seulement, efface
au bout de ServerSettings.ux_retention_days jours. report() classe les ecrans par friction : somme ponderee des
signaux, avec pour chacun les elements qui posent probleme.
"""

from __future__ import annotations

import secrets
import statistics
from collections import Counter, defaultdict
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from django.db.models import Count
from django.utils import timezone

from .idendity import short_names
from .models import Secouristes, ServerSettings, UxEvent, UxEventKind

if TYPE_CHECKING:
    from datetime import datetime

MAX_EVENTS = 200          # evenements acceptes par envoi (le front envoie par paquets bien plus petits)
MAX_AGE_MS = 3600 * 1000  # un evenement date de plus d'une heure avant l'envoi est ramene a une heure
MAX_VALUE = 3600 * 1000   # duree ou compte plafonne (une page laissee ouverte la nuit ne fausse pas les temps)
RETENTION_MIN, RETENTION_MAX = 1, 365
PURGE_EVERY = timedelta(minutes=10)

# Poids de chaque signal dans le score de friction d'un ecran : une tache abandonnee pese plus qu'un clic perdu
WEIGHTS: dict[str, float] = {
    UxEventKind.DEAD: 1, UxEventKind.RAGE: 3, UxEventKind.BOUNCE: 2, UxEventKind.ABANDON: 4,
    UxEventKind.SEARCH: 1, UxEventKind.ERROR: 2,
}
SLOW_WEIGHT = 1.0      # visite anormalement longue
SLOW_FACTOR = 3        # au-dela de 3 fois la mediane de toutes les visites...
SLOW_MIN_MS = 30_000   # ... et d'au moins 30 s
TASK_VIEW = 'task'     # detail d'une visite faite pendant une tache (vérif...) : sa duree est normale, jamais lente
ELEMENTS_MAX = 10      # elements montres par ecran
SAMPLES_MAX = 5        # textes cherches, messages ou etapes montres par element
RECENT_MAX = 40

_last_purge: datetime | None = None


def enabled() -> bool:
    return ServerSettings.get().ux_monitoring


def _text(value: Any, length: int) -> str:
    return ' '.join(str(value or '').split())[:length]


def _int(value: Any) -> int:
    try:
        return max(0, min(MAX_VALUE, int(value)))
    except (TypeError, ValueError):
        return 0


def new_session() -> str:
    return secrets.token_hex(8)


def record(user: Secouristes | None, session: str, events: Any, now: datetime | None = None) -> int:
    """Enregistre les evenements envoyes par le front ({kind, screen, target?, detail?, value?, ago?: ms avant
    l'envoi}). Rien si le suivi est coupe. Repond le nombre d'evenements gardes ; les evenements mal formes sont
    ignores sans erreur (le front n'a rien a corriger)."""
    if not enabled() or not isinstance(events, list):
        return 0
    now = now or timezone.now()
    kinds = set(UxEventKind.values)
    session = _text(session, 16) or new_session()
    rows: list[UxEvent] = []
    for event in events[:MAX_EVENTS]:
        if not isinstance(event, dict) or event.get('kind') not in kinds:
            continue
        screen = _text(event.get('screen'), 64)
        if not screen:
            continue
        ago = min(_int(event.get('ago')), MAX_AGE_MS)
        rows.append(UxEvent(
            at=now - timedelta(milliseconds=ago), session=session, user=user, role=user.role if user else '',
            kind=event['kind'], screen=screen, target=_text(event.get('target'), 120),
            detail=_text(event.get('detail'), 160), value=_int(event.get('value'))))
    UxEvent.objects.bulk_create(rows)
    purge_if_due(now)
    return len(rows)


def purge(now: datetime | None = None) -> int:
    """Efface les evenements plus vieux que la duree de conservation. Repond le nombre d'evenements effaces."""
    days = ServerSettings.get().ux_retention_days or RETENTION_MIN
    cutoff = (now or timezone.now()) - timedelta(days=days)
    return UxEvent.objects.filter(at__lt=cutoff).delete()[0]


def purge_if_due(now: datetime | None = None) -> None:
    """Purge au plus toutes les 10 minutes (a chaque envoi du front ce serait une requete de trop)."""
    global _last_purge
    now = now or timezone.now()
    if _last_purge is None or now - _last_purge >= PURGE_EVERY:
        _last_purge = now
        purge(now)


def update_settings(enable: Any = None, retention_days: Any = None) -> dict[str, Any]:
    """Active ou coupe le suivi, change la duree de conservation (1 a 365 jours ; plus courte : la purge suit)."""
    row = ServerSettings.get()
    fields: list[str] = []
    if enable is not None:
        row.ux_monitoring = bool(enable)
        fields.append('ux_monitoring')
    if retention_days is not None:
        row.ux_retention_days = max(RETENTION_MIN, min(RETENTION_MAX, _int(retention_days) or RETENTION_MIN))
        fields.append('ux_retention_days')
    if fields:
        row.save(update_fields=fields)
        purge()
    return settings_dict(row)


def settings_dict(row: ServerSettings | None = None) -> dict[str, Any]:
    row = row or ServerSettings.get()
    oldest = UxEvent.objects.order_by('at').values_list('at', flat=True).first()
    return {'enabled': row.ux_monitoring, 'retention_days': row.ux_retention_days,
            'events': UxEvent.objects.count(), 'oldest': oldest.isoformat() if oldest else None}


def clear() -> int:
    return UxEvent.objects.all().delete()[0]


def _names(matricules: set[str]) -> dict[str, str]:
    people = Secouristes.objects.filter(matricule__in=matricules).values_list('matricule', 'prenom', 'nom')
    return short_names(list(people))


def _median(values: list[int]) -> int:
    return int(statistics.median(values)) if values else 0


def report(days: int = 30, who: str = '', now: datetime | None = None) -> dict[str, Any]:
    """Ecrans a revoir sur les `days` derniers jours (un seul utilisateur si `who`), classes par friction :
    - screens : par ecran, visites, temps median, signaux, score (somme ponderee, WEIGHTS) et score pour 100 visites,
      elements qui posent probleme (genre, element, nombre, qui, exemples de recherches, messages ou etapes) ;
    - tasks : taches terminees et abandonnees, duree mediane, etapes ou l'on abandonne ;
    - users : qui a des evenements (filtre), recent : derniers signaux."""
    now = now or timezone.now()
    purge(now)
    since = now - timedelta(days=days)
    events = UxEvent.objects.filter(at__gte=since)
    if who:
        events = events.filter(user_id=who)
    rows = list(events.order_by('at').values(
        'at', 'session', 'user_id', 'role', 'kind', 'screen', 'target', 'detail', 'value'))
    users = {row['user_id'] for row in rows if row['user_id']}
    per_user = list(UxEvent.objects.filter(at__gte=since).exclude(user=None).values('user_id')
                    .annotate(n=Count('id')).order_by('-n'))
    users |= {row['user_id'] for row in per_user}
    names = _names(users)

    def name(matricule: str | None) -> str:
        return names.get(matricule, matricule) if matricule else 'Non connecté'

    views = [row['value'] for row in rows if row['kind'] == UxEventKind.VIEW and row['value']]
    overall = _median(views)
    slow_limit = max(SLOW_MIN_MS, SLOW_FACTOR * overall)

    screens: dict[str, dict[str, Any]] = {}
    elements: dict[tuple[str, str, str], dict[str, Any]] = {}
    durations: defaultdict[str, list[int]] = defaultdict(list)
    tasks: dict[str, dict[str, Any]] = {}
    for row in rows:
        screen = screens.setdefault(row['screen'], {
            'screen': row['screen'], 'views': 0, 'counts': Counter(), 'slow': 0, 'score': 0.0, 'users': set()})
        screen['users'].add(row['user_id'] or '')
        kind = row['kind']
        if kind == UxEventKind.VIEW:
            screen['views'] += 1
            if row['value']:
                durations[row['screen']].append(row['value'])
                if row['value'] > slow_limit and row['detail'] != TASK_VIEW:
                    screen['slow'] += 1
                    screen['score'] += SLOW_WEIGHT
            continue
        if kind in (UxEventKind.DONE, UxEventKind.ABANDON):
            task = tasks.setdefault(row['target'], {'task': row['target'], 'done': 0, 'abandoned': 0,
                                                    'durations': [], 'steps': Counter()})
            if kind == UxEventKind.DONE:
                task['done'] += 1
                task['durations'].append(row['value'])
                continue
            task['abandoned'] += 1
            task['steps'][f"{row['screen']} : {row['detail']}" if row['detail'] else row['screen']] += 1
        screen['counts'][kind] += 1
        screen['score'] += WEIGHTS.get(kind, 0)
        element = elements.setdefault((row['screen'], kind, row['target']), {
            'kind': kind, 'target': row['target'], 'count': 0, 'weight': WEIGHTS.get(kind, 0), 'users': Counter(),
            'samples': Counter(), 'last': row['at']})
        element['count'] += 1
        element['users'][name(row['user_id'])] += 1
        if row['detail']:
            element['samples'][row['detail']] += 1
        element['last'] = row['at']

    by_screen: defaultdict[str, list[dict[str, Any]]] = defaultdict(list)
    for (screen_name, _, _), element in elements.items():
        by_screen[screen_name].append(element)
    screen_rows: list[dict[str, Any]] = []
    for screen in screens.values():
        found = sorted(by_screen[screen['screen']], key=lambda e: (-e['count'] * e['weight'], -e['count']))
        screen_rows.append({
            'screen': screen['screen'], 'views': screen['views'], 'median_ms': _median(durations[screen['screen']]),
            'slow': screen['slow'], 'counts': dict(screen['counts']), 'score': round(screen['score'], 1),
            'rate': round(100 * screen['score'] / screen['views'], 1) if screen['views'] else None,
            'people': len(screen['users']),
            'elements': [{
                'kind': e['kind'], 'target': e['target'], 'count': e['count'],
                'users': [f'{who_name} ({n})' if n > 1 else who_name for who_name, n in e['users'].most_common(5)],
                'more_users': max(0, len(e['users']) - 5),
                'samples': [text for text, _ in e['samples'].most_common(SAMPLES_MAX)],
                'last': e['last'].isoformat(),
            } for e in found[:ELEMENTS_MAX]],
        })
    screen_rows.sort(key=lambda s: (-s['score'], -(s['rate'] or 0), s['screen']))

    task_rows = [{
        'task': task['task'], 'done': task['done'], 'abandoned': task['abandoned'],
        'median_ms': _median(task['durations']),
        'steps': [{'step': step, 'count': n} for step, n in task['steps'].most_common(6)],
    } for task in tasks.values()]
    task_rows.sort(key=lambda t: (-t['abandoned'], -t['done'], t['task']))

    problems = [row for row in rows if row['kind'] not in (UxEventKind.VIEW, UxEventKind.DONE)]
    recent = [{
        'at': row['at'].isoformat(), 'kind': row['kind'], 'screen': row['screen'], 'target': row['target'],
        'detail': row['detail'], 'user': name(row['user_id']),
    } for row in reversed(problems[-RECENT_MAX:])]

    totals = Counter(row['kind'] for row in rows)
    return {
        'settings': settings_dict(),
        'days': days,
        'since': since.isoformat(),
        'who': who,
        'totals': {'events': len(rows), 'sessions': len({row['session'] for row in rows}),
                   'people': len({row['user_id'] for row in rows if row['user_id']}),
                   'median_view_ms': overall, 'kinds': dict(totals)},
        'screens': screen_rows,
        'tasks': task_rows,
        'users': sorted(({'matricule': row['user_id'], 'name': name(row['user_id']), 'events': row['n']}
                         for row in per_user), key=lambda u: u['name'].casefold()),
        'recent': recent,
    }
