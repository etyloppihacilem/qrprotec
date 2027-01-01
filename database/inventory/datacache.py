"""Cache des reponses lourdes en lecture (« État des lots », liste des lots du poste, taches et evenements a venir de
la Gestion de la TECH), tant qu'aucune donnee qui compte n'a change.

Ces calculs sont refaits pour chaque telephone qui ouvre l'accueil ou la Gestion de la TECH et pour chaque poste
toutes les deux minutes, alors que les donnees dont ils dependent changent bien plus rarement. Sur un processeur de
portable (Python sur un coeur), la liste des taches coute plusieurs centaines de millisecondes : on la garde tant que
rien n'a ete ecrit qui puisse la changer.

Ce qui compte comme un changement : la « generation » de chaque table, un compteur d'une petite table
(GENERATION_TABLE, une ligne par table et '' pour toute la base) que des declencheurs SQLite (TRIGGER_PREFIX…)
augmentent a chaque INSERT, UPDATE ou DELETE de la table, quel que soit le processus qui ecrit (serve, commandes
cron, sauvegarde restauree) et meme par un QuerySet.update() ou du SQL brut. Aucune ecriture ne peut donc etre
oubliee, sauf celles qu'on ignore expres (IGNORED) : sessions des appareils (ecrites a chaque requete du web), suivi
de l'ergonomie, abonnements aux notifications, compteurs d'echecs de PIN, preferences d'affichage... Sans cette
liste, la moindre page ouverte sur un telephone connecte suffisait a tout faire recalculer. Certaines lignes ont leur
propre generation (ROW_GROUPS) : les connexions notees au journal ne refont que ce qui les compte (tableau de bord).

Chaque calcul ne depend que des tables qu'il lit : pendant le calcul, un execute_wrapper note les tables nommees
par ses requetes SQL (et celles des entrees du cache qu'il reprend) ; l'entree garde leurs generations du debut du
calcul. Une ecriture n'invalide donc que les calculs qui lisent sa table : une ligne du journal refait le tableau de
bord (qui compte les operations), pas l'etat des lots. Une donnee lue hors du calcul (objet passe en argument) se
declare par depends().

Les declencheurs sont (re)poses apres chaque migrate (signal post_migrate) et verifies une fois par processus au
premier usage du cache : une table ajoutee ou reconstruite par une migration retrouve les siens. Tant qu'ils ne sont
pas en place (base en lecture seule, verrou), on se rabat sur `PRAGMA data_version`, qui change a chaque ecriture
validee par une autre connexion : moins de cache, jamais de donnee perimee.

Le temps : le jour fait partie de la cle de chaque appelant (une entree sert jusqu'a minuit). Ce qui change a une
heure precise sans que rien ne soit ecrit (depart pas clos 24 h apres etre parti, credit de confiance du reassort,
demande d'impression qui expire, « depuis 3h ») se declare pendant le calcul par until(moment) : l'entree expire a
ce moment-la, et le prechauffage la refait un peu avant (WARM_MARGIN). Rien d'autre ne la fait expirer.
Base en memoire (tests) ou autre moteur : pas de cache.

Prechauffage (warm_loop, lance par manage.py serve) : les calculs enregistres par register() (voir precompute.py :
etat des lots, fiches des lots parents, taches, À venir, previsions, minimums recommandes, tableau de bord ; et
verif_cache.py : prechargement des verifs hors connexion) sont refaits en arriere-plan
des que les donnees ont change, au changement de jour ou quand une entree arrive a son echeance (until), pour qu'une page ouverte trouve
son calcul deja fait. Une requete qui arrive pendant un calcul attend celui-ci au lieu de le refaire.
"""

from __future__ import annotations

import logging
import re
import sqlite3
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from datetime import time as datetime_time
from typing import Any
from collections.abc import Callable, Iterable

from django.conf import settings
from django.db import connection
from django.utils import timezone

WARM_MARGIN = 120.0  # le prechauffage refait une entree qui arrive a son echeance (until) dans moins de WARM_MARGIN s
WARM_EVERY = 5.0     # le prechauffage regarde toutes les WARM_EVERY secondes s'il y a quelque chose a refaire
SETTLE = 30.0        # ... une fois que rien n'a ete ecrit depuis SETTLE secondes (une verif en suit souvent une autre)
QUIET = 1.0          # ... et qu'aucune requete n'est en cours ni depuis QUIET secondes
COMPUTE_WAIT = 120.0  # attente au plus d'un calcul deja lance par un autre thread

GENERATION_TABLE = 'qrprotec_cache_generations'  # (name, gen) : une ligne par table, '' pour toute la base
OLD_GENERATION_TABLE = 'qrprotec_cache_generation'  # une seule generation pour toute la base (avant 2026-12-08)
ALL = ''  # generation de toute la base (warm_loop, data_version)
TRIGGER_PREFIX = 'qrprotec_cache_'

# Ecritures qui ne changent rien aux calculs gardes : None, toute la table ; sinon les colonnes dont la mise a jour
# seule ne compte pas (UPDATE qui ne touche qu'elles, comme save(update_fields=[...]) ; un save() complet compte).
IGNORED: dict[str, frozenset[str] | None] = {
    'django_session': None,
    'django_admin_log': None,
    'inventory_websession': None,           # chaque requete du web connecte (preuve, derniere utilisation)
    'inventory_uxevent': None,              # suivi de l'ergonomie
    'inventory_pushsubscription': None,     # abonnements aux notifications web
    'inventory_pushkeys': None,
    'inventory_frontconfigdownload': None,  # telechargements du fichier .qrprotec
    'inventory_smsrecipient': None,
    'inventory_frontkey': frozenset({'last_used'}),                  # chaque requete d'un poste
    'inventory_passkey': frozenset({'last_used', 'sign_count'}),     # chaque connexion par passkey
    # presence et etat de chaque imprimante, envoyes chaque minute par la machine qui la pilote (printers.py)
    'inventory_printer': frozenset({'last_seen', 'last_address', 'version', 'state', 'state_at'}),
    'inventory_secouristes': frozenset({                             # connexions et reglages personnels
        'pin_failures', 'pin_failures_total', 'pin_locked_until', 'name_login_failures', 'name_login_locked_until',
        'web_prefs', 'scanner_volume', 'push_disabled',
    }),
}

# Lignes a part : leur ajout ou leur suppression n'augmente pas la generation de leur table (ni celle de toute la
# base) mais une generation a elle (nom du groupe), dont un calcul depend par depends(). Condition SQL sur la ligne
# (NEW, OLD). Les connexions sont notees au journal (Operation, kind login) : sans ce groupe, chaque connexion (poste
# ou telephone) faisait refaire tout ce qui lit le journal ; seul le tableau de bord les compte (« connexions en 30
# jours », secouristes actifs).
LOGINS = 'inventory_operation:login'
ROW_GROUPS: dict[str, tuple[str, str]] = {
    'inventory_operation': ("{row}.\"kind\" = 'login'", LOGINS),
}

_lock = threading.Lock()
_watcher: tuple[str, sqlite3.Connection] | None = None  # (chemin, connexion qui n'ecrit que les declencheurs)
_checked: str | None = None                             # chemin dont les declencheurs sont verifies par ce processus
_last: tuple[int, dict[str, int]] | None = None         # (data_version, generations par table) lus en dernier


@dataclass
class _Entry:
    version: dict[str, int]  # {table lue par le calcul: sa generation au debut du calcul}
    expires: float | None    # time.time() ou la valeur cesse d'etre juste (until), None : seulement sur ecriture
    value: Any
    day: date                # jour du calcul : les entrees des jours passes sont oubliees


@dataclass
class _Reading:
    """Ce dont depend un calcul en cours : tables lues, et premier instant ou son resultat change tout seul."""
    tables: set[str] = field(default_factory=set)
    expires: float | None = None


_entries: dict[tuple[Any, ...], _Entry] = {}
# cle -> [fait par le prechauffage, deja servi a une requete, duree du calcul en ms] : calculs inutiles (vue Serveur)
_usage: dict[tuple[Any, ...], list[Any]] = {}
_computing: dict[tuple[Any, ...], threading.Event] = {}       # cles en cours de calcul -> fin du calcul
# cles en cours de calcul dans le processus de prechauffage (cache_worker) -> arrivee du resultat
_remote: dict[tuple[Any, ...], threading.Event] = {}
# processus de prechauffage : appele au debut ('start', cle) et a la fin ('done', cle, version, valeur, ms) de chaque
# calcul du prechauffage, pour envoyer le resultat au serveur
_export: Callable[..., None] | None = None
_warmers: list[Callable[[], Any]] = []
_warming = threading.local()  # .active : ce thread prechauffe
_in_flight = 0                # requetes HTTP en cours
_last_request = 0.0           # fin (ou debut) de la derniere requete, time.monotonic()
_stats: dict[str, dict[str, Any]] = {}  # nom du calcul (cle[0]) -> compteurs pour la vue « Serveur »
_warm_stats: dict[str, Any] = {'passes': 0, 'last_at': None, 'last_ms': 0.0, 'total_ms': 0.0}
COMPUTE_SAMPLES = 200         # durees de calcul gardees par calcul
_track = threading.local()    # .counts [hits, computed] : calculs de la requete HTTP en cours (vue Serveur)
_reads = threading.local()    # .stack : _Reading de chaque calcul en cours dans ce thread (le plus interne a la fin)
_IDENTIFIER = re.compile(r'"([^"]+)"')
logger = logging.getLogger(__name__)


def _database_path() -> str | None:
    database = settings.DATABASES['default']
    if database['ENGINE'] != 'django.db.backends.sqlite3' or connection.settings_dict['NAME'] != database['NAME']:
        return None  # base de test (renommee par le lanceur de tests)
    name = str(database['NAME'])
    if not name or name == ':memory:' or 'mode=memory' in name:
        return None
    return name


def _quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def watched_tables(db: sqlite3.Connection) -> list[str]:
    """Tables dont les ecritures comptent : toutes sauf celles ignorees en entier (IGNORED) et celles du cache."""
    return [row[0] for row in db.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN (?, ?) "
        "ORDER BY name", (GENERATION_TABLE, OLD_GENERATION_TABLE)) if IGNORED.get(row[0], frozenset()) is not None]


def expected_triggers(db: sqlite3.Connection) -> dict[str, str]:
    """Declencheurs voulus pour le schema actuel de la base : nom -> CREATE TRIGGER (tel que SQLite le garde)."""
    result: dict[str, str] = {}
    for table in watched_tables(db):
        ignored = IGNORED.get(table, frozenset())
        quoted = _quote(table)
        # generation de la table et de toute la base
        name = table.replace("'", "''")
        bump = f"BEGIN UPDATE {GENERATION_TABLE} SET gen = gen + 1 WHERE name IN ('{ALL}', '{name}'); END"
        group = ROW_GROUPS.get(table)
        when_new = f' WHEN NOT ({group[0].format(row="NEW")})' if group else ''
        when_old = f' WHEN NOT ({group[0].format(row="OLD")})' if group else ''
        result[f'{TRIGGER_PREFIX}{table}_i'] = f'AFTER INSERT ON {quoted}{when_new} {bump}'
        result[f'{TRIGGER_PREFIX}{table}_d'] = f'AFTER DELETE ON {quoted}{when_old} {bump}'
        if group:  # lignes du groupe : sa generation seule
            own = f"BEGIN UPDATE {GENERATION_TABLE} SET gen = gen + 1 WHERE name = '{group[1]}'; END"
            result[f'{TRIGGER_PREFIX}{table}_gi'] = f'AFTER INSERT ON {quoted} WHEN {group[0].format(row="NEW")} {own}'
            result[f'{TRIGGER_PREFIX}{table}_gd'] = f'AFTER DELETE ON {quoted} WHEN {group[0].format(row="OLD")} {own}'
        columns = [row[1] for row in db.execute(f'PRAGMA table_info({quoted})')]
        watched = [column for column in columns if column not in (ignored or ())]
        if not watched:
            continue
        of = f" OF {', '.join(_quote(column) for column in watched)}" if ignored else ''
        result[f'{TRIGGER_PREFIX}{table}_u'] = f'AFTER UPDATE{of} ON {quoted} {bump}'
    return {name: f'CREATE TRIGGER {_quote(name)} {body}' for name, body in result.items()}


def install_triggers(db: sqlite3.Connection) -> bool:
    """Pose la table de generation et les declencheurs s'ils ne sont pas exactement ceux du schema actuel (colonne ou
    table ajoutee, table reconstruite par une migration). True si quelque chose a change. db : connexion en
    autocommit (isolation_level=None)."""
    expected = expected_triggers(db)
    present = {name: sql for name, sql in db.execute("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'")
               if name.startswith(TRIGGER_PREFIX)}
    has_table = db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
                           (GENERATION_TABLE,)).fetchone() is not None
    if has_table and present == expected:
        return False
    db.execute('BEGIN IMMEDIATE')
    try:
        db.execute(f'CREATE TABLE IF NOT EXISTS {GENERATION_TABLE} (name TEXT PRIMARY KEY, gen INTEGER NOT NULL)')
        db.executemany(f'INSERT OR IGNORE INTO {GENERATION_TABLE} (name, gen) VALUES (?, 0)',
                       [(ALL,)] + [(table,) for table in watched_tables(db)]
                       + [(group,) for _, group in ROW_GROUPS.values()])
        for name in present:
            db.execute(f'DROP TRIGGER IF EXISTS {_quote(name)}')
        db.execute(f'DROP TABLE IF EXISTS {OLD_GENERATION_TABLE}')
        for sql in expected.values():
            db.execute(sql)
        # tout ce qui a pu s'ecrire sans declencheur (migration, table reconstruite) : nouvelle generation partout
        db.execute(f'UPDATE {GENERATION_TABLE} SET gen = gen + 1')
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    return True


def _connection(path: str) -> sqlite3.Connection:
    """Connexion de surveillance (appeler sous _lock)."""
    global _watcher, _checked, _last
    if _watcher is None or _watcher[0] != path:
        if _watcher is not None:
            _watcher[1].close()
        _watcher = (path, sqlite3.connect(path, check_same_thread=False, isolation_level=None, timeout=5))
        _checked, _last = None, None
    return _watcher[1]


def ensure_triggers() -> None:
    """Verifie (et pose au besoin) les declencheurs de la base du serveur, meme deja verifies par ce processus :
    apres un migrate. Rien pour une base en memoire ou un autre moteur."""
    global _checked, _watcher
    path = _database_path()
    if path is None:
        return
    with _lock:
        try:
            install_triggers(_connection(path))
            _checked = path
        except sqlite3.Error:
            _watcher, _checked = None, None


def generations() -> dict[str, int] | None:
    """Generation de chaque table surveillee ('' : toute la base), qui change a chaque ecriture validee qui compte
    (hors IGNORED) ; None si on ne peut pas le savoir. Sans declencheurs, {'': nombre negatif} qui change a chaque
    ecriture : tout calcul en depend (voir cached)."""
    global _watcher, _checked, _last
    path = _database_path()
    if path is None:
        return None
    with _lock:
        try:
            db = _connection(path)
            version = db.execute('PRAGMA data_version').fetchone()[0]
            if _checked != path:
                try:
                    install_triggers(db)
                    _checked = path
                except sqlite3.Error:
                    pass  # base verrouillee ou en lecture seule : on reessaiera, data_version seul en attendant
                version = db.execute('PRAGMA data_version').fetchone()[0]
            if _checked != path:
                return {ALL: -1 - version}  # pas de declencheurs : toute ecriture compte (negatif)
            if _last is not None and _last[0] == version:
                return _last[1]  # rien d'ecrit par une autre connexion depuis la derniere lecture
            gens = dict(db.execute(f'SELECT name, gen FROM {GENERATION_TABLE}').fetchall())
            if ALL not in gens:
                _checked = None
                return {ALL: -1 - version}
            _last = (version, gens)
            return gens
        except sqlite3.Error:
            _watcher, _checked, _last = None, None, None
            return None


def data_version() -> int | None:
    """Numero qui change a chaque ecriture validee dans la base qui peut changer un calcul garde (hors IGNORED),
    None si on ne peut pas le savoir."""
    gens = generations()
    return None if gens is None else gens[ALL]


def _is_current(version: dict[str, int], gens: dict[str, int]) -> bool:
    """Aucune des tables dont depend une entree n'a ete ecrite depuis son calcul."""
    return all(gens.get(table) == generation for table, generation in version.items())


def depends(*tables: str) -> None:
    """Le calcul en cours (et ceux qui l'appellent) depend aussi de ces tables, lues hors du calcul (objet passe en
    argument, deja lu par la vue)."""
    for reading in getattr(_reads, 'stack', None) or []:
        reading.tables.update(tables)


def until(moment: datetime | float | None) -> None:
    """Le resultat du calcul en cours (et de ceux qui l'appellent) change tout seul a ce moment-la (datetime, ou
    time.time()), sans que rien ne soit ecrit : un depart devient « pas clos depuis 24 h », un credit de confiance
    se termine... L'entree expire alors. Un moment passe ne compte pas (le calcul l'a deja vu passer). Hors d'un
    calcul garde, rien."""
    if moment is None:
        return
    at = moment.timestamp() if isinstance(moment, datetime) else float(moment)
    if at <= time.time():
        return
    for reading in getattr(_reads, 'stack', None) or []:
        if reading.expires is None or at < reading.expires:
            reading.expires = at


def days_ago(days: int) -> datetime:
    """Debut (minuit) de la fenetre des `days` derniers jours, aujourd'hui compris : un calcul qui compte « en 30
    jours » ne change alors qu'a minuit ou sur une ecriture (une fenetre glissante a l'heure pres changerait sans
    rien qui l'invalide)."""
    start = timezone.localdate() - timedelta(days=days - 1)
    return datetime.combine(start, datetime_time(), tzinfo=timezone.get_current_timezone())


def _note_reads(execute: Callable[..., Any], sql: str, params: Any, many: bool, context: dict[str, Any]) -> Any:
    """execute_wrapper : tables nommees par chaque requete SQL du calcul (Django met tous les noms de tables entre
    guillemets ; une colonne ou un alias qui ne sont pas une table ne gene pas, ils ne sont jamais ecrits)."""
    names = set(_IDENTIFIER.findall(sql))
    for reading in getattr(_reads, 'stack', None) or []:
        reading.tables.update(names)
    return execute(sql, params, many, context)


def _compute_reading(compute: Callable[[], Any]) -> tuple[Any, _Reading]:
    """compute() et ce dont il depend : tables qu'il lit (requetes SQL, et tables des entrees du cache qu'il
    reprend), moment ou il change tout seul (until)."""
    stack = getattr(_reads, 'stack', None)
    if stack is None:
        stack = _reads.stack = []
    reads = _Reading()
    stack.append(reads)
    try:
        if len(stack) == 1:
            with connection.execute_wrapper(_note_reads):
                return compute(), reads
        return compute(), reads
    finally:
        stack.pop()


def _stat(key: tuple[Any, ...]) -> dict[str, Any]:
    """Compteurs d'un calcul (appeler sous _lock)."""
    name = str(key[0]) if key else ''
    stat = _stats.get(name)
    if stat is None:
        stat = _stats[name] = {'hits': 0, 'misses': 0, 'waits': 0, 'uncached': 0, 'warm': 0,
                               'durations': deque(maxlen=COMPUTE_SAMPLES), 'last_ms': 0.0, 'last_at': None,
                               'warm_ms': 0.0, 'wasted': 0, 'wasted_ms': 0.0}
    return stat


def track_start() -> None:
    """Debut d'une requete HTTP (server_stats.ServerStatsMiddleware) : compte ses calculs trouves dans le cache et
    ceux faits pendant la requete."""
    _track.counts = [0, 0]


def track_end() -> tuple[int, int]:
    """(trouves dans le cache, calcules) depuis track_start() dans ce thread."""
    counts = getattr(_track, 'counts', None) or [0, 0]
    _track.counts = None
    return counts[0], counts[1]


def _tracked(hit: bool) -> None:
    counts = getattr(_track, 'counts', None)
    if counts is not None:
        counts[0 if hit else 1] += 1


def note(name: str, hit: bool, ms: float | None = None) -> None:
    """Un cache tenu ailleurs (verif_cache, garde quelques secondes) compte dans la vue Serveur comme les autres :
    `hit` resultat repris tel quel, sinon calcule en `ms` millisecondes."""
    _tracked(hit)
    with _lock:
        stat = _stat((name,))
        if hit:
            stat['hits'] += 1
        else:
            stat['misses'] += 1
            if ms is not None:
                stat['durations'].append(ms)
                stat['last_ms'], stat['last_at'] = ms, time.time()


def _timed(key: tuple[Any, ...], compute: Callable[[], Any], what: str) -> tuple[Any, float]:
    """compute() chronometre : 'misses' (calcul pour une requete), 'warm' (prechauffage) ou 'uncached'. Rend
    (valeur, duree en ms)."""
    start = time.perf_counter()
    value = compute()
    elapsed = (time.perf_counter() - start) * 1000
    if what != 'warm':
        _tracked(False)
    with _lock:
        stat = _stat(key)
        stat[what] += 1
        stat['durations'].append(elapsed)
        stat['last_ms'], stat['last_at'] = elapsed, time.time()
        if what == 'warm':
            stat['warm_ms'] += elapsed  # temps de calcul en arriere-plan, sans personne qui attend
    return value, elapsed


def _drop_usage(key: tuple[Any, ...]) -> None:
    """L'entree de cette cle est remplacee ou oubliee (appeler sous _lock) : faite par le prechauffage et jamais
    servie, son calcul n'a servi a rien (refait avant qu'une requete en ait eu besoin)."""
    usage = _usage.pop(key, None)
    if usage is not None and usage[0] and not usage[1]:
        stat = _stat(key)
        stat['wasted'] += 1
        stat['wasted_ms'] += usage[2]


def _fresh(entry: _Entry, gens: dict[str, int], margin: float = 0.0) -> bool:
    """Entree toujours juste : rien d'ecrit dans ses tables, pas encore a son echeance (moins `margin` secondes)."""
    return _is_current(entry.version, gens) and (entry.expires is None or time.time() < entry.expires - margin)


def cached(key: tuple[Any, ...], compute: Callable[[], Any]) -> Any:
    """Valeur de compute() pour cette cle, recalculee seulement si une donnee qui compte a change (ou a l'echeance
    declaree par le calcul, until). La valeur rendue est partagee : l'appelant ne doit pas la modifier.
    Deux appels en meme temps pour la meme cle (une requete pendant que le prechauffage la calcule) ne la
    calculent qu'une fois : le second attend le premier. Pendant le prechauffage (warm_loop), une entree est
    refaite un peu avant son echeance (WARM_MARGIN), pour que les requetes ne tombent jamais sur une entree
    perimee."""
    if connection.in_atomic_block:
        # dans une transaction : ce qu'elle a ecrit n'est pas encore valide, la generation lue par la connexion de
        # surveillance ne le voit pas (on rendrait une entree d'avant l'ecriture, ou on garderait un calcul fait sur
        # des donnees qui peuvent encore etre annulees)
        return _timed(key, compute, 'uncached')[0]
    gens = generations()
    warming = bool(getattr(_warming, 'active', False))
    if gens is None:
        return _timed(key, compute, 'uncached')[0]
    margin = WARM_MARGIN if warming else 0.0
    waited = False
    while True:
        with _lock:
            entry = _entries.get(key)
            if entry is not None and _fresh(entry, gens, margin):
                depends(*entry.version)  # un calcul qui reprend celui-ci depend des memes tables
                until(entry.expires)     # ... et change en meme temps
                if not warming:
                    _stat(key)['waits' if waited else 'hits'] += 1
                    _tracked(not waited)  # attendu d'un autre thread : la requete a attendu le calcul
                    if key in _usage:
                        _usage[key][1] = True
                return entry.value
            # calcul deja en cours ici, ou dans le processus de prechauffage : on attend son resultat
            running = _computing.get(key) or (None if warming else _remote.get(key))
            if running is None:
                mine = _computing[key] = threading.Event()
                break
        # calcul deja en cours dans un autre thread : on attend son resultat au lieu de le refaire
        if not running.wait(COMPUTE_WAIT):
            return _timed(key, compute, 'uncached')[0]
        waited = True
        margin = 0.0  # tout juste calcule : bon pour ce qui attendait, meme pendant le prechauffage
        gens = generations() or gens
    try:
        if warming and _export is not None:
            _export('start', key)
        (value, reads), elapsed = _timed(key, lambda: _compute_reading(compute), 'warm' if warming else 'misses')
        # generations lues AVANT le calcul, des seules tables qu'il a lues : une ecriture pendant le calcul fera
        # recalculer la prochaine fois, une ecriture dans une autre table ne change rien. Sans declencheurs, toute
        # ecriture compte.
        version = ({ALL: gens[ALL]} if gens[ALL] < 0
                   else {table: gens[table] for table in reads.tables if table in gens})
        _store(key, _Entry(version, reads.expires, value, timezone.localdate()), warming, elapsed)
        if warming and _export is not None:
            _export('done', key, version, value, elapsed, reads.expires)
        return value
    finally:
        with _lock:
            _computing.pop(key, None)
        mine.set()


def _store(key: tuple[Any, ...], entry: _Entry, warming: bool, elapsed: float) -> None:
    """Garde une entree tout juste calculee, et oublie celles des jours passes."""
    with _lock:
        for old in [old for old, kept in _entries.items() if kept.day < entry.day]:
            del _entries[old]  # cles des jours passes
            _drop_usage(old)
        _drop_usage(key)
        _entries[key] = entry
        # calcule pour une requete : servi tout de suite ; par le prechauffage : pas encore
        _usage[key] = [warming, not warming, elapsed]


# ---- Resultats du processus de prechauffage (cache_worker), recus par le serveur ----

def remote_started(key: tuple[Any, ...]) -> None:
    """Le processus de prechauffage commence ce calcul : une requete qui en a besoin attend son resultat."""
    with _lock:
        if key not in _remote:
            _remote[key] = threading.Event()


def remote_done(key: tuple[Any, ...], version: dict[str, int] | None, value: Any, elapsed: float,
                expires: float | None = None) -> None:
    """Resultat d'un calcul du processus de prechauffage (version None : echec, rien a garder) : garde comme un
    calcul du prechauffage fait ici s'il est toujours a jour (rien d'ecrit depuis dans les tables qu'il lit), et
    reveille les requetes qui l'attendaient."""
    gens = generations() if version is not None else None
    with _lock:
        if version is not None:
            stat = _stat(key)
            stat['warm'] += 1
            stat['warm_ms'] += elapsed
            stat['durations'].append(elapsed)
            stat['last_ms'], stat['last_at'] = elapsed, time.time()
    if version is not None and gens is not None and _is_current(version, gens):
        _store(key, _Entry(version, expires, value, timezone.localdate()), True, elapsed)
    with _lock:
        event = _remote.pop(key, None)
    if event is not None:
        event.set()


def remote_pass(elapsed: float, recomputed: int) -> None:
    """Fin d'un passage du processus de prechauffage."""
    if recomputed:
        with _lock:
            _warm_stats['passes'] += 1
            _warm_stats['last_at'], _warm_stats['last_ms'] = time.time(), elapsed
            _warm_stats['total_ms'] += elapsed


def remote_lost(keys: Iterable[tuple[Any, ...]]) -> None:
    """Calculs commences par un processus de prechauffage qui n'arriveront pas (echec, processus arrete) : les
    requetes qui les attendaient les font elles-memes."""
    with _lock:
        events = [event for event in (_remote.pop(key, None) for key in keys) if event is not None]
    for event in events:
        event.set()


# ---- Prechauffage : calculs refaits en arriere-plan pendant les temps morts du serveur ----

def request_started() -> None:
    """Debut d'une requete HTTP (RoleWSGIHandler) : le prechauffage attend qu'il n'y en ait plus."""
    global _in_flight, _last_request
    with _lock:
        _in_flight += 1
        _last_request = time.monotonic()


def request_finished() -> None:
    global _in_flight, _last_request
    with _lock:
        _in_flight = max(0, _in_flight - 1)
        _last_request = time.monotonic()


def idle(quiet: float = QUIET) -> bool:
    """Aucune requete en cours ni depuis `quiet` secondes."""
    with _lock:
        return _in_flight == 0 and time.monotonic() - _last_request >= quiet


def register(warmer: Callable[[], Any]) -> Callable[[], Any]:
    """Ajoute un calcul a prechauffer : une fonction sans argument qui passe par cached() (ses cles du jour)."""
    _warmers.append(warmer)
    return warmer


def family(name: str) -> Callable[[Callable[[], Any]], Callable[[], Any]]:
    """Famille d'un calcul a prechauffer (a poser sous @register) : avec plusieurs processus de prechauffage
    (cache_worker), une famille reste dans le meme processus, pour les calculs qui reprennent ceux d'un autre (le
    prechargement hors connexion reprend les fiches des lots, qui reprennent l'etat de leur lot global)."""
    def mark(warmer: Callable[[], Any]) -> Callable[[], Any]:
        warmer.cache_family = name
        return warmer
    return mark


def warmers_of(part: int, parts: int) -> list[Callable[[], Any]]:
    """Calculs a prechauffer du processus `part` sur `parts` : les familles reparties a tour de role, dans l'ordre
    d'enregistrement."""
    families: list[str] = []
    for warmer in _warmers:
        name = getattr(warmer, 'cache_family', warmer.__qualname__)
        if name not in families:
            families.append(name)
    return [warmer for warmer in _warmers
            if families.index(getattr(warmer, 'cache_family', warmer.__qualname__)) % parts == part]


def warm_once(wait_idle: Callable[[], bool] | None = None, warmers: list[Callable[[], Any]] | None = None) -> int:
    """Refait les calculs enregistres dont l'entree manque, est perimee ou expire bientot ; entre deux, attend que
    wait_idle() dise que le serveur est au repos (False : on arrete la pour cette fois). Rend le nombre de calculs
    passes en revue."""
    from django.db import close_old_connections
    done = 0
    start = time.perf_counter()
    with _lock:
        before = sum(stat['warm'] for stat in _stats.values())
    _warming.active = True
    try:
        for warmer in list(_warmers if warmers is None else warmers):
            if wait_idle is not None and not wait_idle():
                break
            try:
                warmer()
            except Exception:  # noqa: BLE001 (un calcul qui echoue ne doit pas arreter les autres)
                logger.exception('Préchauffage du cache : échec de %s', getattr(warmer, '__name__', warmer))
            finally:
                close_old_connections()
            done += 1
    finally:
        _warming.active = False
        elapsed = (time.perf_counter() - start) * 1000
        with _lock:
            recomputed = sum(stat['warm'] for stat in _stats.values()) - before
        if recomputed:  # passage qui a refait au moins un calcul (les autres ne font que verifier)
            with _lock:
                _warm_stats['passes'] += 1
                _warm_stats['last_at'], _warm_stats['last_ms'] = time.time(), elapsed
                _warm_stats['total_ms'] += elapsed
    return done


def warm_loop(stop: threading.Event | None = None, worker: Any = None) -> None:
    """Thread du serveur (manage.py serve) : une fois au demarrage (des le premier tour), puis toutes les WARM_EVERY
    secondes, si des donnees ont change (et plus rien ne s'ecrit depuis SETTLE secondes : fin d'une rafale
    d'ecritures) ou qu'une entree expire bientot, refait les calculs enregistres.
    `worker` (cache_worker.Client) : les calculs sont faits par le processus de prechauffage, sur un autre coeur,
    sans attendre que le serveur soit au repos ; s'il est indisponible, ici, un par un, seulement quand aucune
    requete n'est en cours."""
    stop = stop or threading.Event()
    # au demarrage : un premier prechauffage des le premier tour (WARM_EVERY), sans attendre SETTLE, pour que les
    # premieres pages ouvertes apres un redemarrage trouvent leurs calculs deja faits
    try:
        seen: int | None = data_version()
    except Exception:  # noqa: BLE001
        logger.exception('Préchauffage du cache : lecture de la version')
        seen = None
    changed_at = time.monotonic() - SETTLE

    def wait_idle() -> bool:
        while not idle():
            if stop.wait(0.5):
                return False
        return True

    while not stop.wait(WARM_EVERY):
        try:
            version = data_version()
        except Exception:  # noqa: BLE001
            logger.exception('Préchauffage du cache : lecture de la version')
            continue
        if version is None:
            continue  # pas de cache possible (autre moteur)
        now = time.monotonic()
        if version != seen:
            seen, changed_at = version, now
        if now - changed_at < SETTLE:
            continue
        if worker is not None and worker.warm():
            continue
        warm_once(wait_idle)


def start_warm_loop() -> None:
    from . import cache_worker
    worker = cache_worker.Client() if cache_worker.count() else None
    threading.Thread(target=warm_loop, args=(None, worker), daemon=True, name='cache-warm').start()


def clear() -> None:
    with _lock:
        _entries.clear()
        _usage.clear()


def stats() -> dict[str, Any]:
    """Compteurs du cache pour la vue « Serveur » (depuis le demarrage du processus) : par calcul, appels servis
    par le cache (hits), calculs faits pour une requete (misses : la page a attendu le calcul), requetes qui ont
    attendu un calcul deja lance (waits), calculs du prechauffage (warm) ; durees de calcul ; prechauffage : temps de
    calcul en arriere-plan (warm_ms) et temps inutile (wasted_ms : calcul du prechauffage refait ou oublie avant
    qu'une requete s'en serve)."""
    with _lock:
        # tables lues par chaque calcul (entrees en cache), sans le prefixe des tables de l'application
        tables: dict[str, set[str]] = {}
        expires: dict[str, float] = {}  # prochaine echeance (until) de chaque calcul
        for key, entry in _entries.items():
            name = str(key[0]) if key else ''
            tables.setdefault(name, set()).update(table.removeprefix('inventory_') for table in entry.version
                                                  if table != ALL)
            if entry.expires is not None:
                expires[name] = min(expires.get(name, entry.expires), entry.expires)
        rows = []
        for name, stat in sorted(_stats.items()):
            durations = sorted(stat['durations'])
            served = stat['hits'] + stat['misses'] + stat['waits'] + stat['uncached']
            rows.append({
                'name': name, 'hits': stat['hits'], 'misses': stat['misses'], 'waits': stat['waits'],
                'uncached': stat['uncached'], 'warm': stat['warm'], 'requests': served,
                'hit_rate': stat['hits'] / served if served else None,
                'compute_mean': sum(durations) / len(durations) if durations else 0.0,
                'compute_median': durations[len(durations) // 2] if durations else 0.0,
                'compute_max': durations[-1] if durations else 0.0,
                'last_ms': stat['last_ms'], 'last_at': stat['last_at'],
                # arriere-plan : temps de calcul du prechauffage, dont celui de calculs refaits (ou oublies) avant
                # d'avoir servi a une seule requete
                'warm_ms': stat['warm_ms'], 'wasted': stat['wasted'], 'wasted_ms': stat['wasted_ms'],
                'tables': sorted(tables.get(name, ())),  # une ecriture dans l'une d'elles le fait refaire
                'expires': expires.get(name),  # refait a cette heure-la sans ecriture (until), None : a minuit
            })
        hits = sum(row['hits'] for row in rows)
        served = sum(row['requests'] for row in rows)
        return {
            'computations': rows,
            'hits': hits, 'requests': served, 'hit_rate': hits / served if served else None,
            'triggers': _checked is not None,  # declencheurs en place (sinon repli sur PRAGMA data_version)
            'entries': len(_entries),
            'settle': SETTLE,
            'warm': dict(_warm_stats),
            'warm_ms': sum(row['warm_ms'] for row in rows),
            'wasted': sum(row['wasted'] for row in rows),
            'wasted_ms': sum(row['wasted_ms'] for row in rows),
        }

