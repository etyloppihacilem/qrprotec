"""Processus de prechauffage du cache (datacache) : les calculs lourds refaits sur un autre coeur.

Python n'execute qu'un thread a la fois (GIL) : un prechauffage fait dans un thread du serveur prend le processeur
aux requetes, et une page demandee pendant un calcul attend. Le serveur (manage.py serve) lance donc un processus a
part (manage.py cache_worker) qui fait les calculs enregistres (datacache.register) et lui renvoie chaque resultat :
le serveur n'a plus qu'a le recevoir (quelques millisecondes) au lieu de le calculer.

Protocole, des objets pickle sur les tuyaux du processus (stdin, et une copie de stdout ; la sortie normale du
processus va sur stderr, dans le journal) :
- serveur -> processus : 'warm' (un passage de prechauffage) ;
- processus -> serveur : ('start', cle) au debut d'un calcul (une requete qui en a besoin attend son resultat au
  lieu de le refaire), ('done', cle, version, valeur, ms, echeance) a la fin (echeance : datacache.until, ou None),
  ('pass', ms, nombre de calculs refaits) a la fin du passage.

Le processus lit la meme base et garde ses propres entrees : il sait ce qui est a refaire (donnees changees, entree
qui expire bientot) comme le prechauffage d'avant. S'il ne demarre pas ou s'arrete, le serveur prechauffe lui-meme
dans son thread (datacache.warm_once), et relance le processus au plus toutes les RESTART_EVERY secondes.
Plusieurs processus (count(), QRPROTEC_CACHE_WORKERS) se partagent les familles de calculs (datacache.family) :
un passage dure alors le temps de la plus longue famille. QRPROTEC_CACHE_WORKERS=0 : pas de processus
(prechauffage dans le serveur, comme avant).
"""

from __future__ import annotations

import logging
import os
import pickle
import subprocess
import sys
import threading
import time
from typing import IO, Any

from django.conf import settings

from . import datacache

RESTART_EVERY = 60.0  # secondes entre deux essais de relance d'un processus
logger = logging.getLogger(__name__)


def count() -> int:
    """Nombre de processus de prechauffage : QRPROTEC_CACHE_WORKERS, sinon 2 s'il y a plus de 2 processeurs
    logiques (un coeur reste aux requetes), 1 sinon ; 0 : prechauffage dans le serveur, comme avant."""
    raw = os.environ.get('QRPROTEC_CACHE_WORKERS', '')
    if raw.strip().isdigit():
        return min(int(raw), 8)
    return 2 if (os.cpu_count() or 1) > 2 else 1


class _Part:
    """Un processus de prechauffage, qui fait sa part des familles de calculs (datacache.warmers_of)."""

    def __init__(self, part: int, parts: int) -> None:
        self.part, self.parts = part, parts
        self.process: subprocess.Popen[bytes] | None = None
        self.busy = False            # passage en cours dans le processus
        self.tried_at: float | None = None
        self._send_lock = threading.Lock()

    def alive(self) -> bool:
        return self.process is not None and self.process.poll() is None

    def ensure(self) -> bool:
        """Processus en marche (lance ou relance au besoin, au plus toutes les RESTART_EVERY secondes)."""
        if self.alive():
            return True
        if self.tried_at is not None and time.monotonic() - self.tried_at < RESTART_EVERY:
            return False
        self.tried_at = time.monotonic()
        try:
            self.process = subprocess.Popen(
                # memes options que le serveur (-s de qrprotec-manage : pas de paquets de l'utilisateur)
                [sys.executable, *(['-s'] if sys.flags.no_user_site else []), str(settings.BASE_DIR / 'manage.py'),
                 'cache_worker', '--part', str(self.part), '--parts', str(self.parts)],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=os.environ.copy())
        except OSError:
            logger.exception('Préchauffage du cache : le processus ne démarre pas')
            self.process = None
            return False
        self.busy = False
        threading.Thread(target=self._read, args=(self.process,), daemon=True, name='cache-worker-read').start()
        return True

    def warm(self) -> bool:
        """Demande un passage (rien si un passage est deja en cours). False : processus indisponible."""
        if not self.ensure():
            return False
        if self.busy:
            return True
        process = self.process
        assert process is not None and process.stdin is not None
        self.busy = True
        try:
            with self._send_lock:
                pickle.dump('warm', process.stdin)
                process.stdin.flush()
        except (OSError, ValueError):
            self.busy = False
            return False
        return True

    def stop(self) -> None:
        process, self.process = self.process, None
        if process is not None and process.poll() is None:
            if process.stdin is not None:
                process.stdin.close()
            try:
                process.wait(5)
            except subprocess.TimeoutExpired:
                process.kill()

    def _read(self, process: subprocess.Popen[bytes]) -> None:
        assert process.stdout is not None
        started: set[Any] = set()  # calculs commences et pas encore finis par ce processus
        try:
            while True:
                message = pickle.load(process.stdout)
                if message[0] == 'start':
                    started.add(message[1])
                    datacache.remote_started(message[1])
                elif message[0] == 'done':
                    started.discard(message[1])
                    datacache.remote_done(*message[1:])
                elif message[0] == 'pass':
                    datacache.remote_pass(message[1], message[2])
                    datacache.remote_lost(started)  # commence et pas fini (echec) : plus personne ne l'attend
                    started.clear()
                    self.busy = False
        except EOFError:
            pass
        except Exception:  # noqa: BLE001 (message illisible : on repart du prechauffage dans le serveur)
            logger.exception('Préchauffage du cache : message illisible du processus')
        self.busy = False
        datacache.remote_lost(started)
        if process.poll() is None:
            process.kill()
        logger.warning('Préchauffage du cache : processus %d arrêté, préchauffage dans le serveur en attendant',
                       self.part + 1)


class Client:
    """Cote serveur : les processus de prechauffage (count()), chacun sa part des familles de calculs."""

    def __init__(self, parts: int | None = None) -> None:
        total = count() if parts is None else parts
        self.parts = [_Part(index, total) for index in range(total)]

    def warm(self) -> bool:
        """Demande un passage a chaque processus. False si l'un d'eux est indisponible : le serveur fait alors
        tout le passage lui-meme (les calculs deja faits par les autres sont trouves dans le cache)."""
        return bool(self.parts) and all([part.warm() for part in self.parts])

    def stop(self) -> None:
        for part in self.parts:
            part.stop()


def run_worker(commands: IO[bytes], results: IO[bytes], part: int = 0, parts: int = 1) -> None:
    """Cote processus (manage.py cache_worker) : un passage de prechauffage de sa part des calculs
    (datacache.warmers_of) par commande 'warm', chaque calcul envoye au serveur ; s'arrete quand le serveur ferme le
    tuyau."""
    # precompute et verif_cache enregistrent leurs calculs (datacache.register)
    from . import precompute, verif_cache  # noqa: F401
    lock = threading.Lock()
    counted = [0]

    def send(message: tuple[Any, ...]) -> None:
        with lock:
            pickle.dump(message, results, protocol=pickle.HIGHEST_PROTOCOL)
            results.flush()

    def export(kind: str, key: tuple[Any, ...], *rest: Any) -> None:
        if kind == 'done':
            counted[0] += 1
            try:
                send(('done', key, *rest))
            except (pickle.PicklingError, TypeError, AttributeError):
                logger.exception('Préchauffage du cache : résultat de %s non transmissible', key[0] if key else key)
                send(('done', key, None, None, rest[2]))  # rest : version, valeur, ms, echeance
        else:
            send((kind, key))

    datacache._export = export
    while True:
        try:
            command = pickle.load(commands)
        except EOFError:
            return
        if command == 'warm':
            counted[0] = 0
            start = time.perf_counter()
            datacache.warm_once(warmers=datacache.warmers_of(part, parts))
            send(('pass', (time.perf_counter() - start) * 1000, counted[0]))
