"""Cache des reponses lourdes en lecture (« État des lots », liste des lots du poste, taches et evenements a venir de
la Gestion de la TECH), tant qu'aucune donnee qui compte n'a change.

Ces calculs sont refaits pour chaque telephone qui ouvre l'accueil ou la Gestion de la TECH et pour chaque poste
toutes les deux minutes, alors que les donnees dont ils dependent changent bien plus rarement. Sur un processeur de
portable (Python sur un coeur), la liste des taches coute plusieurs centaines de millisecondes : on la garde tant que
rien n'a ete ecrit qui puisse la changer.

Ce qui compte comme un changement : la « generation » des donnees, un compteur d'une petite table
(GENERATION_TABLE) que des declencheurs SQLite (TRIGGER_PREFIX…) augmentent a chaque INSERT, UPDATE ou DELETE de
n'importe quelle table, quel que soit le processus qui ecrit (serve, commandes cron, sauvegarde restauree) et meme
par un QuerySet.update() ou du SQL brut. Aucune ecriture ne peut donc etre oubliee, sauf celles qu'on ignore
expres (IGNORED) : sessions des appareils (ecrites a chaque requete du web), suivi de l'ergonomie, abonnements aux
notifications, compteurs d'echecs de PIN, preferences d'affichage... Sans cette liste, la moindre page ouverte sur un
telephone connecte suffisait a tout faire recalculer.

Les declencheurs sont (re)poses apres chaque migrate (signal post_migrate) et verifies une fois par processus au
premier usage du cache : une table ajoutee ou reconstruite par une migration retrouve les siens. Tant qu'ils ne sont
pas en place (base en lecture seule, verrou), on se rabat sur `PRAGMA data_version`, qui change a chaque ecriture
validee par une autre connexion : moins de cache, jamais de donnee perimee.

En plus, une entree ne vit que MAX_AGE secondes : ce qui depend de l'heure (depart en retard, credit de confiance du
reassort, cle qui expire) reste a jour a quelques minutes pres, et le jour fait partie de la cle de chaque appelant.
Base en memoire (tests) ou autre moteur : pas de cache.
"""

from __future__ import annotations

import sqlite3
import threading
import time
from typing import Any
from collections.abc import Callable

from django.conf import settings
from django.db import connection

MAX_AGE = 600.0  # secondes

GENERATION_TABLE = 'qrprotec_cache_generation'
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
    'inventory_secouristes': frozenset({                             # connexions et reglages personnels
        'pin_failures', 'pin_failures_total', 'pin_locked_until', 'name_login_failures', 'name_login_locked_until',
        'web_prefs', 'scanner_volume', 'push_disabled',
    }),
}

_lock = threading.Lock()
_watcher: tuple[str, sqlite3.Connection] | None = None  # (chemin, connexion qui n'ecrit que les declencheurs)
_checked: str | None = None                             # chemin dont les declencheurs sont verifies par ce processus
_last: tuple[int, int] | None = None                    # (data_version, generation) lus en dernier
_entries: dict[tuple[Any, ...], tuple[Any, float, Any]] = {}  # cle -> (version, instant, valeur)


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


def expected_triggers(db: sqlite3.Connection) -> dict[str, str]:
    """Declencheurs voulus pour le schema actuel de la base : nom -> CREATE TRIGGER (tel que SQLite le garde)."""
    tables = [row[0] for row in db.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != ? "
        "ORDER BY name", (GENERATION_TABLE,))]
    bump = f'BEGIN UPDATE {GENERATION_TABLE} SET gen = gen + 1; END'
    result: dict[str, str] = {}
    for table in tables:
        ignored = IGNORED.get(table, frozenset())
        if ignored is None:
            continue
        quoted = _quote(table)
        result[f'{TRIGGER_PREFIX}{table}_i'] = f'AFTER INSERT ON {quoted} {bump}'
        result[f'{TRIGGER_PREFIX}{table}_d'] = f'AFTER DELETE ON {quoted} {bump}'
        columns = [row[1] for row in db.execute(f'PRAGMA table_info({quoted})')]
        watched = [column for column in columns if column not in ignored]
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
        db.execute(f'CREATE TABLE IF NOT EXISTS {GENERATION_TABLE} (id INTEGER PRIMARY KEY, gen INTEGER NOT NULL)')
        db.execute(f'INSERT OR IGNORE INTO {GENERATION_TABLE} (id, gen) VALUES (1, 0)')
        for name in present:
            db.execute(f'DROP TRIGGER IF EXISTS {_quote(name)}')
        for sql in expected.values():
            db.execute(sql)
        # tout ce qui a pu s'ecrire sans declencheur (migration, table reconstruite) : nouvelle generation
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


def data_version() -> int | None:
    """Numero qui change a chaque ecriture validee dans la base qui peut changer un calcul garde (hors IGNORED),
    None si on ne peut pas le savoir."""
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
                return -1 - version  # pas de declencheurs : toute ecriture compte (negatif, jamais une generation)
            if _last is not None and _last[0] == version:
                return _last[1]  # rien d'ecrit par une autre connexion depuis la derniere lecture
            generation = db.execute(f'SELECT gen FROM {GENERATION_TABLE} WHERE id = 1').fetchone()
            if generation is None:
                _checked = None
                return -1 - version
            _last = (version, generation[0])
            return generation[0]
        except sqlite3.Error:
            _watcher, _checked, _last = None, None, None
            return None


def cached(key: tuple[Any, ...], compute: Callable[[], Any], max_age: float = MAX_AGE) -> Any:
    """Valeur de compute() pour cette cle, recalculee seulement si une donnee qui compte a change (ou apres
    max_age secondes). La valeur rendue est partagee : l'appelant ne doit pas la modifier."""
    version = data_version()
    if version is None:
        return compute()
    now = time.monotonic()
    with _lock:
        entry = _entries.get(key)
    if entry is not None and entry[0] == version and now - entry[1] < max_age:
        return entry[2]
    value = compute()
    # la version lue AVANT le calcul : une ecriture pendant le calcul fera recalculer la prochaine fois
    with _lock:
        for old in [old for old, (_, at, _) in _entries.items() if now - at > 2 * MAX_AGE]:
            del _entries[old]  # cles des jours passes
        _entries[key] = (version, now, value)
    return value


def clear() -> None:
    with _lock:
        _entries.clear()

